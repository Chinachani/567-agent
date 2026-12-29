package org.agent567.android.domain.conversation

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.agent567.android.core.model.ChatMessage
import org.agent567.android.core.model.ChatStreamEvent
import org.agent567.android.domain.device.DesktopDevice
import org.agent567.android.domain.followup.TaskResultSnapshot
import org.agent567.android.domain.remote.PairedDesktopTarget
import org.agent567.android.domain.remote.PairingRoute
import org.agent567.android.domain.remote.connection.RemotePairingIdentityChanged
import org.agent567.android.domain.session.ContextWorkspaceSnapshot
import org.agent567.android.domain.session.ProjectCollaborationControl
import org.agent567.android.domain.session.ProjectCollaborationPatch
import org.agent567.android.domain.session.RemoteSessionFile
import org.agent567.android.domain.session.SessionStore
import org.agent567.android.ui.i18n.Str
import kotlin.uuid.Uuid

class MultiDesktopGateway(
    private val sessionStore: SessionStore,
    private val savedDeviceId: (String) -> String? = { null },
    private val reservedDeviceIds: () -> Set<String> = { emptySet() },
    private val isLegacyPairing: (String) -> Boolean = { false },
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Default),
    private val gatewayFactory: () -> RemoteConversationGateway = { RelayRemoteConversationGateway() },
) : RemoteConversationGateway {
    private class Attempt(
        val mobileId: String?,
        val preferredId: String?,
        val gateway: RemoteConversationGateway,
    )

    private class Connection(
        val mobileId: String?,
        val deviceId: String,
        val peerId: String,
        val gateway: RemoteConversationGateway,
        val observer: Job,
    ) {
        fun device(): DesktopDevice? =
            gateway.devices.value.singleOrNull()?.takeIf { it.id == peerId }?.copy(id = deviceId)

        suspend fun close() {
            observer.cancel()
            withContext(NonCancellable) { gateway.disconnect(peerId) }
        }
    }

    private val lock = Any()
    private val pending = mutableSetOf<Attempt>()
    private val connections = linkedMapOf<String, Connection>()
    private val desktops = MutableStateFlow<List<DesktopDevice>>(emptyList())
    override val devices: StateFlow<List<DesktopDevice>> = desktops.asStateFlow()

    override fun deviceIdForPairing(mobileDeviceId: String): String? = synchronized(lock) {
        connections.values.firstOrNull { it.mobileId == mobileDeviceId }?.deviceId
    }

    override suspend fun connect(target: String): Boolean = connect(listOf(target))

    override suspend fun connect(targets: List<String>): Boolean =
        open { gateway, _ -> gateway.connect(targets) }

    override suspend fun connectPaired(
        targets: List<PairedDesktopTarget>,
        mobileDeviceId: String,
        resumeFirst: Boolean,
        onAuthenticated: suspend (PairingRoute) -> Unit,
    ): Boolean = open(mobileDeviceId, onAuthenticated) { gateway, authenticated ->
        gateway.connectPaired(targets, mobileDeviceId, resumeFirst, authenticated)
    }

    private suspend fun open(
        mobileId: String? = null,
        onAuthenticated: suspend (PairingRoute) -> Unit = {},
        connect: suspend (RemoteConversationGateway, suspend (PairingRoute) -> Unit) -> Boolean,
    ): Boolean {
        val saved = mobileId?.let(savedDeviceId)?.takeIf { it.isNotBlank() }
        val attempt = synchronized(lock) {
            if (mobileId != null && pending.any { it.mobileId == mobileId }) return false
            val existingId = mobileId?.let(::deviceIdForPairing)
            Attempt(mobileId, existingId ?: saved, gatewayFactory()).also { pending.add(it) }
        }
        val gateway = attempt.gateway
        val authLock = Mutex()
        val earlyRoutes = mutableListOf<PairingRoute>()
        var registered: Connection? = null
        var accepted = false
        try {
            val connected = try {
                connect(gateway) { route ->
                    authLock.withLock {
                        val current = registered
                        if (current == null) earlyRoutes.add(route)
                        else if (isCurrent(current)) onAuthenticated(route)
                    }
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (changed: RemotePairingIdentityChanged) {
                throw changed
            } catch (_: Exception) {
                false
            }
            currentCoroutineContext().ensureActive()
            if (!connected) return false
            authLock.withLock {
                val (connection, previous) = register(attempt) ?: return false
                registered = connection
                connection.observer.start()
                previous?.close()
                for (route in earlyRoutes) {
                    if (!isCurrent(connection)) return false
                    onAuthenticated(route)
                }
                earlyRoutes.clear()
                currentCoroutineContext().ensureActive()
                accepted = isCurrent(connection)
            }
            return accepted
        } finally {
            val connection = registered
            synchronized(lock) { pending.remove(attempt) }
            if (connection == null) {
                withContext(NonCancellable) {
                    gateway.disconnect(gateway.devices.value.singleOrNull()?.id.orEmpty())
                }
            } else if (!accepted) {
                removeConnection(connection.deviceId, connection)?.close()
            }
        }
    }

    private fun register(attempt: Attempt): Pair<Connection, Connection?>? {
        val gateway = attempt.gateway
        val peerId = gateway.devices.value.singleOrNull()?.id ?: return null
        val reserved = reservedDeviceIds().toMutableSet()
        // A new machine can advertise the same hostname as a forgotten one. Only a
        // verified legacy pairing may reclaim that name for existing phone sessions.
        if (attempt.preferredId == null && attempt.mobileId?.let(isLegacyPairing) != true) {
            sessionStore.sessions.value.mapNotNullTo(reserved) { it.remoteDeviceId }
        }
        return synchronized(lock) {
            if (attempt !in pending) return null
            val deviceId = chooseId(attempt, peerId, reserved) ?: return null
            val observer = scope.launch(start = CoroutineStart.LAZY) {
                gateway.devices.collect {
                    synchronized(lock) {
                        if (connections[deviceId]?.gateway === gateway) publishDevices()
                    }
                }
            }
            val connection = Connection(attempt.mobileId, deviceId, peerId, gateway, observer)
            val previous = connections.put(deviceId, connection)
            publishDevices()
            connection to previous
        }
    }

    private fun chooseId(attempt: Attempt, peerId: String, reserved: Set<String>): String? {
        attempt.preferredId?.let { id ->
            val owner = connections[id]
            return id.takeIf { owner == null || owner.mobileId == attempt.mobileId }
        }
        fun available(id: String) = id.isNotBlank() && id !in connections && id !in reserved &&
            pending.none { it.preferredId == id }
        if (available(peerId)) return peerId
        return generateSequence { "desktop-${Uuid.random()}" }.first(::available)
    }

    private fun publishDevices() {
        desktops.value = connections.values.mapNotNull { it.device() }
    }

    private fun isCurrent(connection: Connection) = synchronized(lock) {
        connections[connection.deviceId] === connection
    }

    override fun retryConnection(): Boolean {
        val active = synchronized(lock) { connections.toMap() }
        var handled = active.isNotEmpty()
        for (connection in active.values) {
            if (!connection.gateway.retryConnection()) handled = false
        }
        return handled && active.keys.containsAll(reservedDeviceIds())
    }

    override suspend fun disconnect(deviceId: String) {
        removeConnection(deviceId)?.close()
    }

    private fun removeConnection(deviceId: String, expected: Connection? = null): Connection? = synchronized(lock) {
        if (expected == null) pending.removeAll { it.preferredId == deviceId }
        else if (connections[deviceId] !== expected) return null
        connections.remove(deviceId).also { publishDevices() }
    }

    private fun connection(deviceId: String): Connection? = synchronized(lock) {
        connections[deviceId]?.takeIf { it.gateway.devices.value.singleOrNull()?.id == it.peerId }
    }

    private fun forSession(localSessionId: String): RemoteConversationGateway? {
        val deviceId = sessionStore.sessions.value.singleOrNull { it.id == localSessionId }?.remoteDeviceId
            ?: return null
        return connection(deviceId)?.gateway
    }

    private fun requireConnection(deviceId: String): Connection =
        connection(deviceId) ?: throw RemoteConversationException("桌面连接已断开，请重新连接后再试")

    override suspend fun listDesktopSessions(deviceId: String) =
        connection(deviceId)?.let { it.gateway.listDesktopSessions(it.peerId) }

    override suspend fun readDesktopSessionCatalog(deviceId: String) =
        connection(deviceId)?.let { it.gateway.readDesktopSessionCatalog(it.peerId) }

    override suspend fun readTaskResults(deviceId: String): TaskResultSnapshot? {
        val connection = connection(deviceId) ?: return null
        val snapshot = connection.gateway.readTaskResults(connection.peerId) ?: return null
        if (!isCurrent(connection)) return null
        return snapshot.copy(tasks = snapshot.tasks.map { it.copy(deviceId = deviceId) })
    }

    override suspend fun deleteDesktopSession(deviceId: String, remoteSessionId: String) =
        connection(deviceId)?.let { it.gateway.deleteDesktopSession(it.peerId, remoteSessionId) }

    override suspend fun deleteEmptyDesktopSession(deviceId: String, remoteSessionId: String) =
        connection(deviceId)?.let { it.gateway.deleteEmptyDesktopSession(it.peerId, remoteSessionId) }

    override suspend fun createDesktopSession(localSessionId: String, deviceId: String) =
        connection(deviceId)?.let { it.gateway.createDesktopSession(localSessionId, it.peerId) }

    override suspend fun readDesktopToolbox(deviceId: String) =
        connection(deviceId)?.let { it.gateway.readDesktopToolbox(it.peerId) }

    override suspend fun installDesktopToolboxAbility(deviceId: String, type: String, slug: String) =
        connection(deviceId)?.let { it.gateway.installDesktopToolboxAbility(it.peerId, type, slug) }

    override suspend fun supportsDesktopDraftAppend(deviceId: String) =
        connection(deviceId)?.let { it.gateway.supportsDesktopDraftAppend(it.peerId) }

    override suspend fun appendDesktopDraft(
        deviceId: String,
        idempotencyKey: String,
        targetType: RemoteDraftTargetType,
        remoteSessionId: String?,
        text: String,
    ) = requireConnection(deviceId).let {
        it.gateway.appendDesktopDraft(it.peerId, idempotencyKey, targetType, remoteSessionId, text)
    }

    override suspend fun uploadDesktopFile(
        deviceId: String,
        remoteSessionId: String,
        file: RemoteUploadSource,
        onProgress: (Int, Int) -> Unit,
    ) = requireConnection(deviceId).let {
        it.gateway.uploadDesktopFile(it.peerId, remoteSessionId, file, onProgress)
    }

    override suspend fun sendEncryptedSessionMigrationArchive(
        deviceId: String,
        archive: ByteArray,
        passphrase: String,
        onAwaitingApproval: () -> Unit,
        onProgress: (Int, Int) -> Unit,
    ) = connection(deviceId)?.let {
        it.gateway.sendEncryptedSessionMigrationArchive(it.peerId, archive, passphrase, onAwaitingApproval, onProgress)
    }

    override fun resolvedRemoteSessionId(localSessionId: String) =
        forSession(localSessionId)?.resolvedRemoteSessionId(localSessionId)

    override fun observeDesktopQuestions(localSessionId: String, remoteSessionId: String) =
        forSession(localSessionId)?.observeDesktopQuestions(localSessionId, remoteSessionId) ?: kotlinx.coroutines.flow.emptyFlow()

    override suspend fun readDesktopSessionHistory(localSessionId: String, remoteSessionId: String) =
        forSession(localSessionId)?.readDesktopSessionHistory(localSessionId, remoteSessionId)

    override suspend fun readDesktopSessionModels(localSessionId: String, remoteSessionId: String) =
        forSession(localSessionId)?.readDesktopSessionModels(localSessionId, remoteSessionId)

    override suspend fun selectDesktopSessionModel(localSessionId: String, remoteSessionId: String, modelId: String) =
        forSession(localSessionId)?.selectDesktopSessionModel(localSessionId, remoteSessionId, modelId)

    override suspend fun selectDesktopReasoning(
        localSessionId: String,
        remoteSessionId: String,
        modelKey: String,
        reasoningLevel: String?,
    ) = forSession(localSessionId)?.selectDesktopReasoning(localSessionId, remoteSessionId, modelKey, reasoningLevel)

    override suspend fun readDesktopPromptSuggestions(localSessionId: String, remoteSessionId: String) =
        forSession(localSessionId)?.readDesktopPromptSuggestions(localSessionId, remoteSessionId)

    override suspend fun listDesktopFiles(localSessionId: String, remoteSessionId: String, path: String, offset: Int) =
        forSession(localSessionId)?.listDesktopFiles(localSessionId, remoteSessionId, path, offset)

    override suspend fun readDesktopFileChunk(
        localSessionId: String, remoteSessionId: String, path: String, offset: Int, length: Int, modifiedAt: Double?,
    ) = forSession(localSessionId)?.readDesktopFileChunk(localSessionId, remoteSessionId, path, offset, length, modifiedAt)

    override suspend fun saveDesktopOriginal(
        localSessionId: String,
        remoteSessionId: String,
        file: RemoteSessionFile,
        write: suspend (ByteArray) -> Unit,
    ) {
        val gateway = forSession(localSessionId) ?: throw RemoteConversationException(Str.uploadDisconnected)
        gateway.saveDesktopOriginal(localSessionId, remoteSessionId, file) { bytes ->
            if (forSession(localSessionId) !== gateway) throw RemoteConversationException(Str.uploadDisconnected)
            write(bytes)
        }
    }

    override suspend fun readDesktopAttachmentChunk(
        localSessionId: String, remoteSessionId: String, id: String, offset: Int, length: Int,
    ) = forSession(localSessionId)?.readDesktopAttachmentChunk(localSessionId, remoteSessionId, id, offset, length)

    override suspend fun readDesktopGeneratedImageChunk(
        localSessionId: String, remoteSessionId: String, imageId: String, offset: Int, length: Int,
    ) = forSession(localSessionId)?.readDesktopGeneratedImageChunk(localSessionId, remoteSessionId, imageId, offset, length)

    override suspend fun readDesktopWorkbench(localSessionId: String, remoteSessionId: String) =
        forSession(localSessionId)?.readDesktopWorkbench(localSessionId, remoteSessionId)

    override suspend fun readDesktopWorkbenchDetail(localSessionId: String, remoteSessionId: String, kind: String, id: String) =
        forSession(localSessionId)?.readDesktopWorkbenchDetail(localSessionId, remoteSessionId, kind, id)

    override suspend fun readDesktopProjectCollaboration(localSessionId: String, remoteSessionId: String) =
        forSession(localSessionId)?.readDesktopProjectCollaboration(localSessionId, remoteSessionId)

    override suspend fun updateDesktopProjectCollaboration(
        localSessionId: String, remoteSessionId: String, patch: ProjectCollaborationPatch,
    ) = forSession(localSessionId)?.updateDesktopProjectCollaboration(localSessionId, remoteSessionId, patch)

    override suspend fun controlDesktopProjectCollaboration(
        localSessionId: String, remoteSessionId: String, control: ProjectCollaborationControl,
    ) = forSession(localSessionId)?.controlDesktopProjectCollaboration(localSessionId, remoteSessionId, control)

    override suspend fun readDesktopContext(localSessionId: String, remoteSessionId: String) =
        forSession(localSessionId)?.readDesktopContext(localSessionId, remoteSessionId)

    override suspend fun updateDesktopContextSelection(
        localSessionId: String, remoteSessionId: String, selection: ContextWorkspaceSnapshot,
    ) = forSession(localSessionId)?.updateDesktopContextSelection(localSessionId, remoteSessionId, selection)

    override suspend fun compactDesktopContext(localSessionId: String, remoteSessionId: String) =
        forSession(localSessionId)?.compactDesktopContext(localSessionId, remoteSessionId)

    override suspend fun setDesktopAutoCompaction(localSessionId: String, remoteSessionId: String, enabled: Boolean) =
        forSession(localSessionId)?.setDesktopAutoCompaction(localSessionId, remoteSessionId, enabled)

    override fun stream(
        localSessionId: String, deviceId: String, remoteSessionId: String?, messages: List<ChatMessage>,
        retryPreviousTurn: Boolean,
    ) = routeStream(deviceId) {
        it.gateway.stream(localSessionId, it.peerId, remoteSessionId, messages, retryPreviousTurn)
    }

    override fun streamWithAttachments(
        localSessionId: String,
        deviceId: String,
        remoteSessionId: String?,
        messages: List<ChatMessage>,
        retryPreviousTurn: Boolean,
        promptText: String,
        files: List<RemotePromptFileAttachment>,
        remoteTurnId: String?,
    ) = routeStream(deviceId) {
        it.gateway.streamWithAttachments(
            localSessionId, it.peerId, remoteSessionId, messages, retryPreviousTurn, promptText, files, remoteTurnId,
        )
    }

    override fun recoverRemoteTurn(localSessionId: String, deviceId: String, remoteSessionId: String?, turnId: String) =
        routeStream(deviceId) { it.gateway.recoverRemoteTurn(localSessionId, it.peerId, remoteSessionId, turnId) }

    private fun routeStream(deviceId: String, stream: (Connection) -> Flow<ChatStreamEvent>): Flow<ChatStreamEvent> {
        val original = connection(deviceId)
        return flow {
            val current = requireConnection(deviceId)
            if (current !== original) throw RemoteConversationException("连接的电脑已变化，请重新打开会话")
            emitAll(stream(current))
        }
    }

    override suspend fun abort(localSessionId: String, deviceId: String, remoteSessionId: String?) {
        connection(deviceId)?.let { it.gateway.abort(localSessionId, it.peerId, remoteSessionId) }
    }

    override suspend fun respond(
        localSessionId: String,
        deviceId: String,
        remoteSessionId: String?,
        requestId: String,
        answers: List<Pair<String, List<String>>>,
        cancelled: Boolean,
    ) {
        val current = requireConnection(deviceId)
        if (forSession(localSessionId) !== current.gateway) {
            throw RemoteConversationException("连接的电脑已变化，请重新打开会话")
        }
        current.gateway.respond(localSessionId, current.peerId, remoteSessionId, requestId, answers, cancelled)
    }
}
