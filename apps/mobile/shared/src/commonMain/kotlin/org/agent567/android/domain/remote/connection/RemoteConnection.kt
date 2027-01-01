package org.agent567.android.domain.remote.connection

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withContext
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.JsonElement
import org.agent567.android.domain.remote.protocol.REMOTE_PROTOCOL_VERSION
import org.agent567.android.domain.remote.protocol.RemoteAck
import org.agent567.android.domain.remote.protocol.RemoteCapabilities
import org.agent567.android.domain.remote.protocol.RemoteError
import org.agent567.android.domain.remote.protocol.RemoteErrorCode
import org.agent567.android.domain.remote.protocol.RemoteEvent
import org.agent567.android.domain.remote.protocol.RemoteFrame
import org.agent567.android.domain.remote.protocol.RemoteHello
import org.agent567.android.domain.remote.protocol.RemoteHelloAck
import org.agent567.android.domain.remote.protocol.RemoteRequest
import org.agent567.android.domain.remote.protocol.RemoteRequestMethod
import org.agent567.android.domain.remote.protocol.RemoteResponse
import org.agent567.android.domain.remote.protocol.RemoteResume
import org.agent567.android.domain.remote.protocol.RemoteRole

enum class RemoteConnectionState {
    Idle,
    Connecting,
    Online,
    Recovering,
    Reconnecting,
    Closed,
    Failed,
}

sealed interface RemoteConnectionEvent {
    data class RequestReceived(val request: RemoteRequest) : RemoteConnectionEvent

    data class EventReceived(val event: RemoteEvent) : RemoteConnectionEvent

    data class ErrorReceived(val error: RemoteError) : RemoteConnectionEvent
}

data class RemoteConnectionSnapshot(
    val state: RemoteConnectionState,
    val deviceId: String,
    val connectionId: String,
    val peerDeviceId: String?,
    val lastEventSequence: Long,
    val lastAckSequence: Long,
    val pendingRequestCount: Int,
    val reconnectCount: Int,
    val lastRttMs: Long?,
    val lastErrorCode: RemoteErrorCode?,
    val eventPublisherId: String? = null,
)

data class RemoteEventCursor(val publisherId: String, val sequence: Long)

data class RemoteConnectionOptions(
    val role: RemoteRole,
    val deviceId: String,
    val deviceName: String,
    val capabilities: RemoteCapabilities,
    val connectionId: String,
    val requestTimeoutMs: Long = 30_000,
    val eventCursor: RemoteEventCursor? = null,
)

class RemoteRequestException(val remoteError: RemoteError) : IllegalStateException(remoteError.message)

class RemoteConnection(
    private val transport: RemoteTransport,
    private val options: RemoteConnectionOptions,
    private val scope: CoroutineScope,
    private val logger: RemoteLogger = NoopRemoteLogger,
    private val now: () -> Long,
) {
    private data class PendingRequest(
        val startedAt: Long,
        val result: CompletableDeferred<JsonElement?>,
    )

    private val mutex = Mutex()
    private val pending = mutableMapOf<String, PendingRequest>()
    private val _state = MutableStateFlow(RemoteConnectionState.Idle)
    private val _events = MutableSharedFlow<RemoteConnectionEvent>(extraBufferCapacity = 32)
    private var incomingJob: Job? = null
    private var requestCounter = 0L
    private var peerDeviceId: String? = null
    private val peerSupportedMethods = MutableStateFlow<Set<String>>(emptySet())
    private var lastEventSequence = options.eventCursor?.sequence ?: 0L
    private var eventPublisherId: String? = options.eventCursor?.publisherId
    private var lastAckSequence = 0L
    private var reconnectCount = 0
    private var lastRttMs: Long? = null
    private var lastErrorCode: RemoteErrorCode? = null

    val state: StateFlow<RemoteConnectionState> = _state.asStateFlow()
    val events: SharedFlow<RemoteConnectionEvent> = _events.asSharedFlow()

    fun setPeerSupportedMethods(methods: Set<String>) {
        peerSupportedMethods.value = methods
    }

    fun supportsPeerMethod(method: String): Boolean = method in peerSupportedMethods.value

    fun restoreEventCursor(cursor: RemoteEventCursor) {
        if (cursor.sequence < 0 || cursor.publisherId.isBlank()) return
        lastEventSequence = if (eventPublisherId == cursor.publisherId) maxOf(lastEventSequence, cursor.sequence) else cursor.sequence
        eventPublisherId = cursor.publisherId
        if (_state.value == RemoteConnectionState.Recovering) _state.value = RemoteConnectionState.Online
    }

    suspend fun connect() {
        if (_state.value == RemoteConnectionState.Online || _state.value == RemoteConnectionState.Connecting) return
        _state.value =
            if (_state.value == RemoteConnectionState.Idle) {
                RemoteConnectionState.Connecting
            } else {
                RemoteConnectionState.Reconnecting
            }
        peerSupportedMethods.value = emptySet()
        try {
            incomingJob?.cancelAndJoin()
            incomingJob = scope.launch {
                try {
                    transport.incoming.collect(::handleFrame)
                    handleTransportClosed("incoming stream completed")
                } catch (error: Throwable) {
                    handleTransportClosed(error.message)
                }
            }
            transport.connect()
            // The socket may finish opening after the caller has disconnected or switched devices.
            check(_state.value != RemoteConnectionState.Closed) { "Remote connection closed while opening" }
            transport.send(
                RemoteHello(
                    protocolVersion = REMOTE_PROTOCOL_VERSION,
                    role = options.role,
                    deviceId = options.deviceId,
                    deviceName = options.deviceName,
                    capabilities = options.capabilities,
                    connectionId = options.connectionId,
                ),
            )
            logger.info(
                "remote connection handshake sent",
                mapOf("deviceId" to options.deviceId, "connectionId" to options.connectionId),
            )
        } catch (error: Throwable) {
            _state.update { if (it == RemoteConnectionState.Closed) it else RemoteConnectionState.Failed }
            withContext(NonCancellable) {
                runCatching { incomingJob?.cancelAndJoin() }
                incomingJob = null
                runCatching { transport.close() }
            }
            throw error
        }
    }

    suspend fun close() {
        if (_state.value == RemoteConnectionState.Closed) return
        _state.value = RemoteConnectionState.Closed
        rejectPending(RemoteErrorCode.TransportClosed, "Remote connection closed")
        val reader = incomingJob
        incomingJob = null
        try {
            reader?.cancelAndJoin()
        } finally {
            try {
                transport.close()
            } catch (error: kotlinx.coroutines.CancellationException) {
                throw error
            } catch (error: Throwable) {
                logger.warn("remote transport close failed", mapOf("message" to error.message))
            }
        }
    }

    suspend fun request(
        method: RemoteRequestMethod,
        payload: JsonElement? = null,
        sessionId: String? = null,
        timeoutMs: Long = options.requestTimeoutMs,
    ): JsonElement? {
        val result = CompletableDeferred<JsonElement?>()
        val requestId = mutex.withLock {
            val state = _state.value
            check(state == RemoteConnectionState.Online ||
                (state == RemoteConnectionState.Recovering && method in setOf(RemoteRequestMethod.SessionTurnRead, RemoteRequestMethod.SessionList))) {
                "Remote connection is ${state.name.lowercase()}"
            }
            // Diagnostics and interactive commands can start on different dispatchers in the same millisecond.
            val id = "${options.connectionId}-${now()}-${requestCounter++}"
            pending[id] = PendingRequest(startedAt = now(), result = result)
            id
        }
        try {
            transport.send(
                RemoteRequest(
                    requestId = requestId,
                    method = method,
                    sessionId = sessionId,
                    payload = payload,
                ),
            )
            return withTimeout(timeoutMs) { result.await() }
        } catch (error: kotlinx.coroutines.TimeoutCancellationException) {
            withContext(NonCancellable) { mutex.withLock { pending.remove(requestId) } }
            cancelAuxiliaryRequest(method, requestId, sessionId)
            lastErrorCode = RemoteErrorCode.RequestTimeout
            val remoteError =
                RemoteError(
                    code = RemoteErrorCode.RequestTimeout,
                    message = "Remote request timed out",
                    retryable = true,
                )
            _events.emit(RemoteConnectionEvent.ErrorReceived(remoteError))
            throw RemoteRequestException(remoteError)
        } catch (error: Throwable) {
            withContext(NonCancellable) { mutex.withLock { pending.remove(requestId) } }
            if (error is kotlinx.coroutines.CancellationException) {
                cancelAuxiliaryRequest(method, requestId, sessionId)
            }
            throw error
        }
    }

    private suspend fun cancelAuxiliaryRequest(method: RemoteRequestMethod, requestId: String, sessionId: String?) {
        val cancellation = when (method) {
            RemoteRequestMethod.SessionSuggestions -> RemoteRequestMethod.SessionSuggestionsCancel to "session.suggestions.cancel"
            RemoteRequestMethod.SessionContextCompact -> RemoteRequestMethod.SessionContextCancel to "session.context.cancel"
            else -> return
        }
        if (_state.value != RemoteConnectionState.Online || !supportsPeerMethod(cancellation.second)) return
        withContext(NonCancellable) {
            withTimeoutOrNull(1_000) {
                runCatching {
                    request(
                        method = cancellation.first,
                        payload = buildJsonObject { put("requestId", requestId) },
                        sessionId = sessionId,
                        timeoutMs = 1_000,
                    )
                }
            }
        }
    }

    suspend fun respond(requestId: String, payload: JsonElement?) {
        requireOnline()
        transport.send(RemoteResponse(requestId = requestId, success = true, payload = payload))
    }

    suspend fun respond(requestId: String, error: RemoteError) {
        requireOnline()
        transport.send(RemoteResponse(requestId = requestId, success = false, error = error))
    }

    suspend fun snapshot(): RemoteConnectionSnapshot =
        mutex.withLock {
            RemoteConnectionSnapshot(
                state = _state.value,
                deviceId = options.deviceId,
                connectionId = options.connectionId,
                peerDeviceId = peerDeviceId,
                lastEventSequence = lastEventSequence,
                lastAckSequence = lastAckSequence,
                pendingRequestCount = pending.size,
                reconnectCount = reconnectCount,
                lastRttMs = lastRttMs,
            lastErrorCode = lastErrorCode,
            eventPublisherId = eventPublisherId,
            )
        }

    private suspend fun handleFrame(frame: RemoteFrame) {
        if (_state.value == RemoteConnectionState.Closed || _state.value == RemoteConnectionState.Failed) return
        when (frame) {
            is RemoteHelloAck -> {
                if (frame.connectionId != options.connectionId) return
                peerDeviceId = frame.peerDeviceId
                _state.update {
                    if (it == RemoteConnectionState.Connecting || it == RemoteConnectionState.Reconnecting) RemoteConnectionState.Online else it
                }
                logger.info(
                    "remote connection online",
                    mapOf("peerDeviceId" to frame.peerDeviceId, "connectionId" to options.connectionId),
                )
            }
            is RemoteRequest -> _events.emit(RemoteConnectionEvent.RequestReceived(frame))
            is RemoteResponse -> handleResponse(frame)
            is RemoteEvent -> handleEvent(frame)
            is RemoteAck -> lastAckSequence = maxOf(lastAckSequence, frame.sequence)
            is RemoteHello, is RemoteResume ->
                logger.debug("remote frame ignored by client connection", mapOf("type" to frame::class.simpleName))
        }
    }

    private suspend fun handleResponse(frame: RemoteResponse) {
        val request = mutex.withLock { pending.remove(frame.requestId) }
        if (request == null) {
            logger.warn("remote response has no pending request", mapOf("requestId" to frame.requestId))
            return
        }
        lastRttMs = maxOf(0, now() - request.startedAt)
        if (frame.success) {
            request.result.complete(frame.payload)
        } else {
            val error =
                frame.error ?: RemoteError(RemoteErrorCode.InternalError, "Remote request failed", false)
            lastErrorCode = error.code
            _events.emit(RemoteConnectionEvent.ErrorReceived(error))
            request.result.completeExceptionally(RemoteRequestException(error))
        }
    }

    private suspend fun handleEvent(event: RemoteEvent) {
        val suffix = "-event-${event.sequence}"
        val publisher = event.eventId.takeIf { it.endsWith(suffix) }?.removeSuffix(suffix)
        if (publisher != null && publisher != eventPublisherId) {
            // A fresh connection or restarted desktop starts a different stream.
            // The visible conversation history, not old ACKs, owns prior content.
            lastEventSequence = event.sequence - 1
            eventPublisherId = publisher
        }
        if (event.sequence <= lastEventSequence) {
            logger.debug(
                "duplicate remote event ignored",
                mapOf("sequence" to event.sequence, "eventId" to event.eventId),
            )
            return
        }
        if (event.sequence != lastEventSequence + 1) {
            lastErrorCode = RemoteErrorCode.TransportClosed
            _state.value = RemoteConnectionState.Recovering
            logger.warn(
                "remote event sequence gap",
                mapOf("expected" to lastEventSequence + 1, "received" to event.sequence),
            )
            transport.send(RemoteResume(lastEventSequence = lastEventSequence))
            return
        }
        lastEventSequence = event.sequence
        if (_state.value == RemoteConnectionState.Recovering) _state.value = RemoteConnectionState.Online
        _events.emit(RemoteConnectionEvent.EventReceived(event))
        transport.send(RemoteAck(sequence = event.sequence))
    }

    private suspend fun handleTransportClosed(reason: String?) {
        if (_state.value == RemoteConnectionState.Closed || _state.value == RemoteConnectionState.Failed) return
        reconnectCount += 1
        peerSupportedMethods.value = emptySet()
        _state.update {
            if (it == RemoteConnectionState.Closed || it == RemoteConnectionState.Failed) it else RemoteConnectionState.Reconnecting
        }
        rejectPending(RemoteErrorCode.TransportClosed, "Remote transport closed")
        logger.warn(
            "remote transport closed",
            mapOf(
                "deviceId" to options.deviceId,
                "connectionId" to options.connectionId,
                "reason" to reason,
                "reconnectCount" to reconnectCount,
            ),
        )
    }

    private suspend fun rejectPending(code: RemoteErrorCode, message: String) {
        lastErrorCode = code
        val requests = mutex.withLock { pending.values.toList().also { pending.clear() } }
        val error = RemoteRequestException(RemoteError(code, message, retryable = true))
        requests.forEach { it.result.completeExceptionally(error) }
    }

    private fun requireOnline() {
        check(_state.value == RemoteConnectionState.Online) {
            "Remote connection is ${_state.value.name.lowercase()}"
        }
    }
}
