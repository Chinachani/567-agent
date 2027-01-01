package org.agent567.android.domain.conversation

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.launch
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.buildJsonArray
import org.agent567.android.core.model.ChatMessage
import org.agent567.android.core.model.ChatRole
import org.agent567.android.core.model.ChatStreamEvent
import org.agent567.android.domain.device.DeviceStatus
import org.agent567.android.domain.remote.connection.RemoteTransport
import org.agent567.android.domain.remote.PairingInvite
import org.agent567.android.domain.remote.PairedDesktopCredentials
import org.agent567.android.domain.remote.PairingRoute
import org.agent567.android.domain.remote.protocol.RemoteHello
import org.agent567.android.domain.remote.protocol.RemoteEvent
import org.agent567.android.domain.remote.protocol.RemoteEventName
import org.agent567.android.domain.remote.protocol.RemoteFrame
import org.agent567.android.domain.remote.protocol.RemoteHelloAck
import org.agent567.android.domain.remote.protocol.RemoteRequest
import org.agent567.android.domain.remote.protocol.RemoteResponse
import kotlin.test.Test
import kotlin.test.assertTrue
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertNull

@OptIn(ExperimentalCoroutinesApi::class)
class RelayRemoteConversationGatewayTest {
    @Test
    fun modelCatalogHonorsDesktopUnavailableAndLegacyMissingModelChecks() = runTest {
        val transport = FakeGatewayTransport()
        val gateway = RelayRemoteConversationGateway(scope = backgroundScope, transportFactory = { transport })
        assertTrue(gateway.connect("fake-relay"))
        suspend fun read(current: String?, unavailable: Boolean? = null): RemoteSessionModelCatalog {
            transport.modelCatalog = buildJsonObject {
                current?.let { put("currentModelId", it) }
                unavailable?.let { put("currentModelUnavailable", it) }
                put("models", buildJsonArray { add(buildJsonObject { put("id", "desktop/chat") }) })
                put("lastUserMessageId", "message")
            }
            return assertNotNull(gateway.readDesktopSessionModels("local", "chat"))
        }

        assertFalse(read(null).currentModelUnavailable)
        val available = read("desktop/chat")
        assertEquals("desktop/chat", available.currentModelId)
        assertFalse(available.currentModelUnavailable)
        for (flag in listOf(null, false)) {
            val missing = read("desktop/removed", flag)
            assertNull(missing.currentModelId)
            assertTrue(missing.currentModelUnavailable)
        }
        assertTrue(read("desktop/chat", true).currentModelUnavailable)
        val unavailable = read(null, true)
        assertTrue(unavailable.currentModelUnavailable)
        assertEquals(listOf("desktop/chat"), unavailable.models.map { it.id })
        assertFailsWith<RemoteConversationException> {
            gateway.stream("local", "desktop-1", "chat", listOf(ChatMessage(ChatRole.User, "retry")), retryPreviousTurn = true)
                .collect {}
        }
        assertEquals(0, transport.promptCount)
        gateway.disconnect("desktop-1")
    }

    @Test
    fun nestedQuestionsOnlyAcceptKnownInteractionTypesAtBothLevels() {
        val request = buildJsonObject {
            put("requestId", "request")
            put("questions", buildJsonArray {
                add(buildJsonObject {
                    put("question", "Continue?")
                    put("options", buildJsonArray {
                        add(buildJsonObject { put("label", "deny") })
                        add(buildJsonObject { put("label", "allow_once") })
                    })
                })
            })
        }
        fun nested(inner: JsonObject, outerType: String? = null) = buildJsonObject {
            put("kind", "question")
            outerType?.let { put("interactionType", it) }
            put("request", inner)
        }
        val sandbox = JsonObject(request + ("interactionType" to JsonPrimitive("sandbox")))
        assertFalse(assertNotNull(decodeDesktopQuestion(nested(request))).isSandboxApproval)
        assertTrue(assertNotNull(decodeDesktopQuestion(nested(sandbox))).isSandboxApproval)
        assertTrue(assertNotNull(decodeDesktopQuestion(nested(request, "sandbox"))).isSandboxApproval)
        assertNull(decodeDesktopQuestion(nested(request, "unknown")))
        assertNull(decodeDesktopQuestion(nested(sandbox, "unknown")))
        for (unknown in listOf(JsonPrimitive("unknown"), JsonPrimitive(""), JsonPrimitive(false), JsonNull, buildJsonObject {})) {
            val invalid = JsonObject(request + ("interactionType" to unknown))
            assertNull(decodeDesktopQuestion(invalid))
            assertNull(decodeDesktopQuestion(nested(invalid)))
            assertNull(decodeDesktopQuestion(nested(invalid, "sandbox")))
        }
    }

    @Test fun deviceStatusFramesUpdateCurrentConversationAndDisconnectClearsIt() = runTest {
        val transport = FakeGatewayTransport()
        val gateway = RelayRemoteConversationGateway(scope = backgroundScope, transportFactory = { transport }, now = { 1_000L })
        gateway.connect("fake-relay")
        assertEquals(null, gateway.devices.value.single().activeConversation)
        transport.push(RemoteEvent("active", 1, RemoteEventName.DeviceStatus, payload = buildJsonObject { put("activeConversation", buildJsonObject { put("id", "session-1"); put("title", "Current work"); put("status", "running") }) }))
        runCurrent()
        assertEquals("session-1", gateway.devices.value.single().activeConversation?.id)
        transport.push(RemoteEvent("waiting", 2, RemoteEventName.DeviceStatus, payload = buildJsonObject { put("activeConversation", buildJsonObject { put("id", "session-1"); put("title", "Current work"); put("status", "waiting") }) }))
        runCurrent()
        assertEquals("waiting", gateway.devices.value.single().activeConversation?.status)
        gateway.disconnect("desktop-1")
        assertTrue(gateway.devices.value.isEmpty())
    }

    @Test fun slowDiagnosticsDoNotDelayControlOrOverwriteLiveStatusAfterReconnect() = runTest {
        val transports = mutableListOf<FakeGatewayTransport>()
        val gateway = RelayRemoteConversationGateway(
            scope = backgroundScope,
            transportFactory = { FakeGatewayTransport(holdDiagnostics = true).also(transports::add) },
            now = { testScheduler.currentTime },
        )
        val opening = async { gateway.connect("fake-relay") }
        runCurrent()
        assertTrue(opening.isCompleted)
        assertTrue(opening.await())
        val first = transports.single()
        assertNotNull(gateway.listDesktopSessions("desktop-1"))
        first.push(RemoteEvent("active", 1, RemoteEventName.DeviceStatus, payload = buildJsonObject {
            put("activeConversation", buildJsonObject { put("id", "s"); put("title", "Live"); put("status", "waiting") })
        }))
        runCurrent()
        first.push(RemoteResponse(assertNotNull(first.diagnosticsId), true, buildJsonObject {
            put("activeConversation", JsonNull)
            put("osLabel", "Linux")
        }))
        runCurrent()
        assertEquals("Linux", gateway.devices.value.single().osLabel)
        assertEquals("s", gateway.devices.value.single().activeConversation?.id)
        first.drop()
        runCurrent()
        assertNull(gateway.devices.value.single().activeConversation)
        advanceTimeBy(1000)
        runCurrent()
        assertEquals(2, transports.size)
        assertEquals(DeviceStatus.Online, gateway.devices.value.single().status)
        assertNull(gateway.devices.value.single().activeConversation)
        gateway.disconnect("desktop-1")
    }

    @Test fun parsesOptionalCurrentConversationWithoutAcceptingMalformedIdentity() {
        assertEquals(null, (null as kotlinx.serialization.json.JsonElement?).toActiveConversation())
        val value = buildJsonObject { put("id", "catalog-session"); put("title", "Current work"); put("status", "waiting") }.toActiveConversation()
        assertEquals("catalog-session", value?.id)
        assertEquals("waiting", value?.status)
        assertEquals(null, buildJsonObject { put("id", ""); put("title", "Spoofed"); put("status", "running") }.toActiveConversation())
    }

    @Test
    fun pairedReconnectUsesStableIdentityAndOnlyRegistersTheAlternateRouteOnce() = runTest {
        val invite = PairingInvite(
            "https://relay.example", "pairing_0123456789abcdefghijklmno", "bootstrap_0123456789abcdefghijklmno",
            "https://192.0.2.10:9443", "a".repeat(64),
        )
        val credentials = PairedDesktopCredentials.enroll(invite)
        val (lan, cloud) = credentials.targets()
        val targets = mutableListOf<String>()
        val connected = mutableMapOf<PairingRoute, FakeGatewayTransport>()
        val authenticated = mutableListOf<PairingRoute>()
        var lanAvailable = true
        var cloudRegistered = false
        val stalledLan = CompletableDeferred<Unit>()
        var stallNextLanAttempt = true
        val gateway = RelayRemoteConversationGateway(scope = backgroundScope, transportFactory = { target ->
            targets += target
            when (target) {
                lan.bootstrap, lan.resume -> when {
                    lanAvailable -> FakeGatewayTransport().also { connected[PairingRoute.Lan] = it }
                    stallNextLanAttempt -> FakeGatewayTransport(connectGate = stalledLan).also { stallNextLanAttempt = false }
                    else -> FakeGatewayTransport(connectError = IllegalStateException("LAN unavailable"))
                }
                cloud.resume -> if (cloudRegistered) FakeGatewayTransport().also { connected[PairingRoute.Relay] = it } else FakeGatewayTransport(connectError = IllegalStateException("Relay resume not enrolled"))
                cloud.bootstrap -> {
                    check(!cloudRegistered)
                    cloudRegistered = true
                    FakeGatewayTransport().also { connected[PairingRoute.Relay] = it }
                }
                else -> error("Unexpected target")
            }
        })
        assertTrue(gateway.connectPaired(credentials.targets(), credentials.mobileDeviceId, resumeFirst = false) { authenticated += it })
        assertEquals(listOf(lan.bootstrap), targets)
        assertEquals(lan.resume, gateway.devices.value.single().host)
        assertEquals(credentials.mobileDeviceId, connected.getValue(PairingRoute.Lan).mobileDeviceId)

        lanAvailable = false
        connected.getValue(PairingRoute.Lan).drop()
        runCurrent()
        advanceTimeBy(1_000)
        runCurrent()
        assertEquals(listOf(lan.bootstrap, lan.resume), targets)
        advanceTimeBy(12_000)
        runCurrent()
        assertEquals(listOf(lan.bootstrap, lan.resume, cloud.resume, cloud.bootstrap), targets)
        assertEquals(listOf(PairingRoute.Lan, PairingRoute.Relay), authenticated)
        assertEquals(cloud.resume, gateway.devices.value.single().host)
        assertEquals(credentials.mobileDeviceId, connected.getValue(PairingRoute.Relay).mobileDeviceId)

        connected.getValue(PairingRoute.Relay).drop()
        runCurrent()
        advanceTimeBy(1_000)
        runCurrent()
        assertEquals(listOf(lan.resume, cloud.resume), targets.takeLast(2))
        assertEquals(1, targets.count { it == cloud.bootstrap })
        assertEquals(DeviceStatus.Online, gateway.devices.value.single().status)
    }

    @Test
    fun eventGapWaitsForReplayThenReopensOnlyIfTheGapPersists() = runTest {
        val transports = mutableListOf<FakeGatewayTransport>()
        val gateway = RelayRemoteConversationGateway(
            scope = backgroundScope,
            transportFactory = { FakeGatewayTransport().also(transports::add) },
        )
        gateway.connect("fake-relay")
        val transport = transports.single()
        fun status(sequence: Long) = RemoteEvent("status-$sequence", sequence, RemoteEventName.DeviceStatus, payload = buildJsonObject {})
        transport.push(status(2))
        runCurrent()
        assertEquals(DeviceStatus.Connecting, gateway.devices.value.single().status)
        transport.push(status(1))
        transport.push(status(2))
        advanceTimeBy(10_000)
        runCurrent()
        assertEquals(1, transports.size)
        assertEquals(DeviceStatus.Online, gateway.devices.value.single().status)
        transport.push(status(4))
        advanceTimeBy(10_000)
        runCurrent()
        assertEquals(2, transports.size)
        assertEquals(DeviceStatus.Online, gateway.devices.value.single().status)
        gateway.disconnect("desktop-1")
    }

    @Test
    fun disconnectDuringHandshakeDoesNotSendHelloOrFallBackToAnotherTarget() = runTest {
        val gate = CompletableDeferred<Unit>()
        val transport = FakeGatewayTransport(connectGate = gate)
        var attempts = 0
        val gateway = RelayRemoteConversationGateway(scope = backgroundScope, transportFactory = {
            attempts++
            if (attempts == 1) transport else FakeGatewayTransport()
        })
        val opening = async { gateway.connect(listOf("fake-first", "fake-second")) }
        runCurrent()
        assertEquals(1, attempts)
        gateway.disconnect("desktop-1")
        gate.complete(Unit)
        assertFalse(opening.await())
        assertNull(transport.mobileDeviceId)
        assertEquals(1, attempts)
        assertTrue(gateway.devices.value.isEmpty())
    }

    @Test
    fun replacedHandshakeCannotClearTheNewDevice() = runTest {
        val gate = CompletableDeferred<Unit>()
        val gateway = RelayRemoteConversationGateway(scope = backgroundScope, transportFactory = { url ->
            FakeGatewayTransport(connectGate = gate.takeIf { "old" in url })
        })
        val opening = async { gateway.connect("fake-old") }
        runCurrent()
        assertTrue(gateway.connect("fake-new"))
        gate.complete(Unit)
        assertFalse(opening.await())
        assertEquals(DeviceStatus.Online, gateway.devices.value.single().status)
        assertNotNull(gateway.listDesktopSessions("desktop-1"))
        gateway.disconnect("desktop-1")
    }

    @Test
    fun dropDuringInitialDiagnosticsStaysConnectingUntilTheNextHandshake() = runTest {
        val transports = mutableListOf<FakeGatewayTransport>()
        val gateway = RelayRemoteConversationGateway(
            scope = backgroundScope,
            transportFactory = {
                FakeGatewayTransport(dropOnDiagnostics = transports.isEmpty()).also(transports::add)
            },
        )
        gateway.connect("fake-relay")
        runCurrent()
        assertEquals(DeviceStatus.Connecting, gateway.devices.value.single().status)
        advanceTimeBy(1_000L)
        runCurrent()
        assertEquals(2, transports.size)
        assertEquals(DeviceStatus.Online, gateway.devices.value.single().status)
        gateway.disconnect("desktop-1")
    }

    @Test
    fun reconnectsAutomaticallyAfterTransportDrop() =
        runTest {
            val transports = mutableListOf<FakeGatewayTransport>()
            val gateway = RelayRemoteConversationGateway(
                scope = backgroundScope,
                transportFactory = { FakeGatewayTransport().also(transports::add) },
                now = { 1_000L },
            )
            gateway.connect("fake-relay")
            assertEquals(1, transports.size)

            transports.single().drop()
            runCurrent()
            advanceTimeBy(1_000L)
            runCurrent()

            assertEquals(2, transports.size)
            assertEquals(DeviceStatus.Online, gateway.devices.value.single().status)
            gateway.disconnect("desktop-1")
        }

    @Test
    fun reconnectFallsBackFromStaleLanTargetToCloudTarget() =
        runTest {
            var lanAttempts = 0
            val transports = mutableListOf<Pair<String, FakeGatewayTransport>>()
            val gateway = RelayRemoteConversationGateway(
                scope = backgroundScope,
                transportFactory = { url ->
                    val acceptsHello = !url.contains("lan-host") || ++lanAttempts == 1
                    FakeGatewayTransport(acceptHello = acceptsHello).also { transports += url to it }
                },
                now = { 1_000L },
            )
            gateway.connect(listOf("wss://lan-host/relay/pair/mobile", "wss://cloud-host/relay/pair/mobile"))
            assertEquals("wss://lan-host/relay/pair/mobile", gateway.devices.value.single().host)

            transports.first().second.drop()
            runCurrent()
            advanceTimeBy(4_000L)
            runCurrent()

            assertEquals("wss://cloud-host/relay/pair/mobile", gateway.devices.value.single().host)
            assertEquals(DeviceStatus.Online, gateway.devices.value.single().status)
            gateway.disconnect("desktop-1")
        }

    @Test
    fun connectFallsBackToCloudWhenLanHandshakeTimesOut() =
        runTest {
            val attemptedUrls = mutableListOf<String>()
            val gateway = RelayRemoteConversationGateway(
                scope = backgroundScope,
                transportFactory = { url ->
                    attemptedUrls += url
                    FakeGatewayTransport(acceptHello = !url.contains("lan-host"))
                },
                now = { 1_000L },
            )

            gateway.connect(listOf("wss://lan-host/relay/pair/mobile", "wss://cloud-host/relay/pair/mobile"))

            assertEquals(
                listOf("wss://lan-host/relay/pair/mobile", "wss://cloud-host/relay/pair/mobile"),
                attemptedUrls,
            )
            assertEquals("wss://cloud-host/relay/pair/mobile", gateway.devices.value.single().host)
            assertEquals(DeviceStatus.Online, gateway.devices.value.single().status)
            gateway.disconnect("desktop-1")
        }

    @Test
    fun firstPromptAcceptsOpaqueSessionIdFromDesktopEvent() =
        runTest {
            val transport = FakeGatewayTransport()
            val gateway =
                RelayRemoteConversationGateway(
                    scope = backgroundScope,
                    transportFactory = { transport },
                    now = { 1_000L },
                )
            gateway.connect("fake-relay")

            runCurrent()
            val device = gateway.devices.value.single()
            assertEquals("Windows 11", device.osLabel)
            assertEquals("Test CPU", device.cpu)
            assertEquals("16 GB", device.ram)
            assertEquals(0, device.latencyMs)
            assertEquals("1秒", device.connectedDuration)

            val events = mutableListOf<ChatStreamEvent>()
            gateway
                .stream(
                    localSessionId = "local-session-1",
                    deviceId = "desktop-1",
                    remoteSessionId = null,
                    messages = listOf(ChatMessage(ChatRole.User, "hello")),
                ).collect { events += it }

            assertEquals("answer", (events.first() as ChatStreamEvent.Delta).text)
            assertEquals(ChatStreamEvent.Done, events.last())
            assertEquals("runtime-session-1", gateway.resolvedRemoteSessionId("local-session-1"))
        }

    @Test
    fun streamMapsToolAndUserInputEventsWithoutDroppingTheTurn() =
        runTest {
            val transport = FakeGatewayTransport(richEvents = true)
            val gateway = RelayRemoteConversationGateway(scope = backgroundScope, transportFactory = { transport }, now = { 1_000L })
            gateway.connect("fake-relay")
            val events = mutableListOf<ChatStreamEvent>()
            gateway.stream("local", "desktop-1", null, listOf(ChatMessage(ChatRole.User, "hello"))).collect { events += it }
            assertEquals(
                ChatStreamEvent.Tool(
                    "started",
                    "call-1",
                    "read_file",
                    "{\"path\":\"README.md\"}",
                    null,
                    "{\"path\":\"README.md\"}",
                    null,
                ),
                events[0],
            )
            assertEquals(
                ChatStreamEvent.Tool(
                    phase = "phase",
                    toolCallId = "call-1",
                    toolName = "read_file",
                    phaseLabel = "读取文件内容",
                ),
                events[1],
            )
            assertEquals("req-1", (events[2] as ChatStreamEvent.UserInputRequired).requestId)
            assertEquals(125, (events[3] as ChatStreamEvent.State).usage?.totalTokens)
            assertEquals(20, (events[3] as ChatStreamEvent.State).usage?.cacheHitPercent)
            assertEquals(ChatStreamEvent.Done, events.last())
        }

    @Test
    fun streamPreservesLiveThinkingStateAlongsideToolEvents() =
        runTest {
            val transport = FakeGatewayTransport(richEvents = true, thinkingEvent = true)
            val gateway = RelayRemoteConversationGateway(scope = backgroundScope, transportFactory = { transport }, now = { 1_000L })
            gateway.connect("fake-relay")

            val events = mutableListOf<ChatStreamEvent>()
            gateway.stream("local", "desktop-1", null, listOf(ChatMessage(ChatRole.User, "hello"))).collect { events += it }

            val thinking = events.filterIsInstance<ChatStreamEvent.State>().first { it.value == "thinking" }
            assertEquals("正在检查项目", thinking.detail)
            assertTrue(events.any { it is ChatStreamEvent.Tool && it.toolCallId == "call-1" })
            assertEquals(ChatStreamEvent.Done, events.last())
        }

    @Test
    fun terminalRemoteErrorKeepsTheDesktopErrorCategory() =
        runTest {
            val transport = FakeGatewayTransport(terminalErrorCode = "unauthorized")
            val gateway = RelayRemoteConversationGateway(scope = backgroundScope, transportFactory = { transport }, now = { 1_000L })
            gateway.connect("fake-relay")
            val error = assertFailsWith<org.agent567.android.domain.remote.connection.RemoteRequestException> {
                gateway.stream("local", "desktop-1", null, listOf(ChatMessage(ChatRole.User, "hello"))).collect { }
            }
            assertEquals(org.agent567.android.domain.remote.protocol.RemoteErrorCode.Unauthorized, error.remoteError.code)
        }

    @Test
    fun disconnectBeforeKnowingRemoteSessionIdTimesOutWithoutMappingASession() =
        runTest {
            val transport = FakeGatewayTransport(disconnectOnPrompt = true)
            val gateway = RelayRemoteConversationGateway(scope = backgroundScope, transportFactory = { transport }, now = { 1_000L })
            gateway.connect("fake-relay")

            val error = assertFailsWith<RemoteConversationException> {
                gateway.stream("local", "desktop-1", null, listOf(ChatMessage(ChatRole.User, "hello"))).collect { }
            }

            assertTrue(error.message.orEmpty().contains("连接恢复超时"))
            assertEquals(null, gateway.resolvedRemoteSessionId("local"))
        }

    @Test
    fun emptyDraftCleanupUsesTheDesktopGuardedDeleteMethod() =
        runTest {
            val transport = FakeGatewayTransport(conditionalDeleteResult = false)
            val gateway = RelayRemoteConversationGateway(scope = backgroundScope, transportFactory = { transport }, now = { 1_000L })
            gateway.connect("fake-relay")

            gateway.listDesktopSessions("desktop-1")

            assertEquals(false, gateway.deleteEmptyDesktopSession("desktop-1", "existing-session"))

            gateway.disconnect("desktop-1")
        }

    @Test
    fun doesNotSendGuardedDeleteToPeersThatDoNotAdvertiseIt() =
        runTest {
            val transport = FakeGatewayTransport(supportedMethods = emptyList())
            val gateway = RelayRemoteConversationGateway(scope = backgroundScope, transportFactory = { transport }, now = { 1_000L })
            gateway.connect("fake-relay")
            gateway.listDesktopSessions("desktop-1")

            assertEquals(false, gateway.deleteEmptyDesktopSession("desktop-1", "empty-session"))
            assertEquals(0, transport.emptyDeleteRequestCount)
            gateway.disconnect("desktop-1")
        }

    @Test
    fun delayedHistoryCannotReplaceLiveApprovalAfterObserverReattaches() = runTest {
        val release = CompletableDeferred<Unit>()
        val transport = FakeGatewayTransport(historyPage = {
            release.await()
            historyWithApproval("old")
        })
        val gateway = RelayRemoteConversationGateway(scope = backgroundScope, transportFactory = { transport })
        gateway.connect("fake-relay")
        val history = async { gateway.readDesktopSessionHistory("local", "remote") }
        runCurrent()
        assertEquals(1, transport.historyRequestCount)
        transport.push(resolvedInput(1, "old"))
        runCurrent()

        val updates = mutableListOf<DesktopQuestionUpdate>()
        backgroundScope.launch { gateway.observeDesktopQuestions("local", "remote").collect { updates += it } }
        runCurrent()
        transport.push(RemoteEvent("input-2", 2, RemoteEventName.SessionInput, "remote", approval("new")))
        runCurrent()
        assertTrue(assertNotNull(updates.single().pending).isSandboxApproval)
        release.complete(Unit)
        assertEquals("history-old", history.await()?.single()?.id)
        runCurrent()
        assertEquals(listOf("new"), updates.map { it.pending?.requestId })
        gateway.disconnect("desktop-1")
    }

    @Test
    fun unrelatedResolutionCannotLetAnOldPageOverrideLiveInput() = runTest {
        val page = CompletableDeferred<JsonObject>()
        val transport = FakeGatewayTransport(historyPage = { page.await() })
        val gateway = RelayRemoteConversationGateway(scope = backgroundScope, transportFactory = { transport })
        gateway.connect("fake-relay")
        val updates = mutableListOf<DesktopQuestionUpdate>()
        backgroundScope.launch { gateway.observeDesktopQuestions("local", "remote").collect { updates += it } }
        val history = async { gateway.readDesktopSessionHistory("local", "remote") }
        runCurrent()
        assertEquals(1, transport.historyRequestCount)
        transport.push(RemoteEvent("input-1", 1, RemoteEventName.SessionInput, "remote", approval("live")))
        transport.push(resolvedInput(2, "unrelated"))
        runCurrent()
        page.complete(historyWithApproval("old"))
        history.await()
        runCurrent()
        assertEquals(listOf("live", "unrelated"), updates.map { it.pending?.requestId ?: it.resolvedRequestId })
        gateway.disconnect("desktop-1")
    }

    @Test
    fun resolutionDuringHistoryReadRejectsOnlyTheResolvedApproval() = runTest {
        val pages = Channel<JsonObject>(Channel.UNLIMITED)
        val transport = FakeGatewayTransport(historyPage = { pages.receive() })
        val gateway = RelayRemoteConversationGateway(scope = backgroundScope, transportFactory = { transport })
        gateway.connect("fake-relay")
        val updates = mutableListOf<DesktopQuestionUpdate>()
        backgroundScope.launch { gateway.observeDesktopQuestions("local", "remote").collect { updates += it } }
        suspend fun readAcrossResolution(sequence: Long, resolved: String, pending: String) {
            val history = async { gateway.readDesktopSessionHistory("local", "remote") }
            runCurrent()
            transport.push(resolvedInput(sequence, resolved))
            runCurrent()
            pages.send(historyWithApproval(pending))
            history.await()
            runCurrent()
        }
        readAcrossResolution(1, "old", "old")
        assertEquals(listOf(DesktopQuestionUpdate(resolvedRequestId = "old")), updates)
        readAcrossResolution(2, "other", "fresh")
        assertEquals("fresh", updates.last().pending?.requestId)
        gateway.disconnect("desktop-1")
    }

    @Test
    fun lateHistoryDoesNotUndoANewerReadAndOtherSessionsDoNotInvalidateIt() = runTest {
        val first = CompletableDeferred<Unit>()
        val second = CompletableDeferred<Unit>()
        var count = 0
        val transport = FakeGatewayTransport(historyPage = {
            if (++count == 1) {
                first.await()
                historyWithApproval("old")
            } else {
                second.await()
                historyWithApproval("fresh")
            }
        })
        val gateway = RelayRemoteConversationGateway(scope = backgroundScope, transportFactory = { transport })
        gateway.connect("fake-relay")
        val updates = mutableListOf<DesktopQuestionUpdate>()
        backgroundScope.launch { gateway.observeDesktopQuestions("local", "remote").collect { updates += it } }
        val older = async { gateway.readDesktopSessionHistory("local", "remote") }
        runCurrent()
        val newer = async { gateway.readDesktopSessionHistory("local", "remote") }
        runCurrent()
        assertEquals(2, transport.historyRequestCount)
        transport.push(RemoteEvent("input-1", 1, RemoteEventName.SessionInput, "another", approval("unrelated")))
        runCurrent()
        second.complete(Unit)
        newer.await()
        first.complete(Unit)
        older.await()
        runCurrent()
        assertEquals(listOf("fresh"), updates.map { it.pending?.requestId })
        gateway.disconnect("desktop-1")
    }


    @Test
    fun retainsToolOnlyAndThinkingOnlyHistoryWithLegacyDefaults() = runTest {
        val transport = FakeGatewayTransport(historyPage = {
            buildJsonObject {
                put("messages", buildJsonArray {
                    add(buildJsonObject {
                        put("id", "tool"); put("role", "assistant"); put("text", "")
                        put("tools", buildJsonArray { add(buildJsonObject {
                            put("toolCallId", "call"); put("toolName", "read"); put("phase", "completed"); put("result", "contents")
                        }) })
                    })
                    add(buildJsonObject { put("id", "summary"); put("role", "assistant"); put("thinking", "公开摘要") })
                    add(buildJsonObject { put("id", "old"); put("role", "assistant"); put("text", "old answer") })
                })
            }
        })
        val gateway = RelayRemoteConversationGateway(scope = backgroundScope, transportFactory = { transport })
        gateway.connect("fake-relay")
        val messages = gateway.readDesktopSessionHistory("local", "remote")!!
        assertEquals(3, messages.size)
        assertEquals("call", messages[0].tools!!.single().toolCallId)
        assertEquals("contents", messages[0].tools!!.single().result)
        assertEquals("公开摘要", messages[1].thinking)
        assertEquals(null, messages[2].tools)
        assertEquals(null, messages[2].thinking)
        gateway.disconnect("desktop-1")
    }

    @Test
    fun followsByteBoundedPagesAndLabelsOversizedMessages() = runTest {
        val offsets = mutableListOf<Int>()
        val transport = FakeGatewayTransport(historyPage = { request ->
            assertEquals(true, request.payload!!.jsonObject["boundedPages"]!!.jsonPrimitive.booleanOrNull)
            val offset = request.payload.jsonObject["offset"]!!.jsonPrimitive.intOrNull!!
            offsets += offset
            buildJsonObject {
                put("messages", buildJsonArray {
                    add(buildJsonObject { put("id", "m-$offset"); put("role", "assistant"); put("text", "page-$offset"); put("truncated", offset == 1) })
                })
                put("hasMore", offset == 0)
                put("nextOffset", offset + 1)
            }
        })
        val gateway = RelayRemoteConversationGateway(scope = backgroundScope, transportFactory = { transport })
        gateway.connect("fake-relay")
        val messages = gateway.readDesktopSessionHistory("local", "remote")!!
        assertEquals(listOf(0, 1), offsets)
        assertEquals(listOf("m-0", "m-1"), messages.map { it.id })
        assertEquals("page-0", messages[0].text)
        assertTrue(messages[1].text.contains(org.agent567.android.ui.i18n.Str.remoteHistoryTruncated))
        gateway.disconnect("desktop-1")
    }

    @Test
    fun readsLegacyCountBasedPagesUntilTheShortPage() = runTest {
        val offsets = mutableListOf<Int>()
        val transport = FakeGatewayTransport(historyPage = { request ->
            val offset = request.payload!!.jsonObject["offset"]!!.jsonPrimitive.intOrNull!!
            offsets += offset
            buildJsonObject {
                put("messages", buildJsonArray {
                    repeat(if (offset == 0) 100 else 1) { index ->
                        add(buildJsonObject { put("id", "m-${offset + index}"); put("role", "user"); put("text", "message-${offset + index}") })
                    }
                })
            }
        })
        val gateway = RelayRemoteConversationGateway(scope = backgroundScope, transportFactory = { transport })
        gateway.connect("fake-relay")
        val messages = gateway.readDesktopSessionHistory("local", "remote")!!
        assertEquals(listOf(0, 100), offsets)
        assertEquals(101, messages.size)
        assertEquals("m-100", messages.last().id)
        gateway.disconnect("desktop-1")
    }

    @Test
    fun rejectsNonAdvancingHistoryCursor() = runTest {
        val transport = FakeGatewayTransport(historyPage = {
            buildJsonObject { put("messages", buildJsonArray {}); put("hasMore", true); put("nextOffset", 0) }
        })
        val gateway = RelayRemoteConversationGateway(scope = backgroundScope, transportFactory = { transport })
        gateway.connect("fake-relay")
        assertFailsWith<RemoteConversationException> { gateway.readDesktopSessionHistory("local", "remote") }
        gateway.disconnect("desktop-1")
    }

    @Test
    fun retriesTheFirstHistoryPageOnceAfterProbeTimeout() =
        runTest {
            val transport = FakeGatewayTransport(firstHistoryTimeouts = 1)
            val gateway = RelayRemoteConversationGateway(scope = backgroundScope, transportFactory = { transport }, now = { 1_000L })
            gateway.connect("fake-relay")
            val result = CompletableDeferred<List<RemoteDesktopHistoryMessage>?>()

            backgroundScope.launch {
                result.complete(gateway.readDesktopSessionHistory("local-session", "desktop-session"))
            }
            runCurrent()
            advanceTimeBy(5_000L)
            runCurrent()

            assertEquals(emptyList(), result.await())
            assertEquals(2, transport.historyRequestCount)
            gateway.disconnect("desktop-1")
        }
}

private fun approval(id: String) = buildJsonObject {
    put("kind", "question")
    put("requestId", id)
    put("interactionType", "sandbox")
    put("questions", buildJsonArray {
        add(buildJsonObject {
            put("question", "继续吗？")
            put("options", buildJsonArray {
                add(buildJsonObject { put("label", "deny") })
                add(buildJsonObject { put("label", "allow_once") })
            })
        })
    })
}

private fun historyWithApproval(id: String) = buildJsonObject {
    put("pendingQuestion", approval(id))
    put("messages", buildJsonArray {
        add(buildJsonObject { put("id", "history-$id"); put("role", "assistant"); put("text", "历史消息") })
    })
}

private fun resolvedInput(sequence: Long, id: String) =
    RemoteEvent("input-$sequence", sequence, RemoteEventName.SessionInput, "remote", buildJsonObject {
        put("kind", "resolved")
        put("requestId", id)
    })

private class FakeGatewayTransport(
    private val connectError: Throwable? = null,
    private val connectGate: CompletableDeferred<Unit>? = null,
    private val richEvents: Boolean = false,
    private val thinkingEvent: Boolean = false,
    private val terminalErrorCode: String? = null,
    private val disconnectOnPrompt: Boolean = false,
    private val dropOnDiagnostics: Boolean = false,
    private val holdDiagnostics: Boolean = false,
    private val acceptHello: Boolean = true,
    private val conditionalDeleteResult: Boolean = true,
    private val supportedMethods: List<String> = listOf("session.delete.empty"),
    private val firstHistoryTimeouts: Int = 0,
    private val historyPage: (suspend (RemoteRequest) -> JsonObject)? = null,
) : RemoteTransport {
    private val channel = Channel<RemoteFrame>(Channel.UNLIMITED)
    var modelCatalog: JsonObject? = null
    var diagnosticsId: String? = null
    var promptCount = 0
        private set
    var historyRequestCount: Int = 0
        private set
    var emptyDeleteRequestCount: Int = 0
        private set
    override val incoming: Flow<RemoteFrame> = channel.receiveAsFlow()

    var mobileDeviceId: String? = null
        private set

    override suspend fun connect() {
        connectError?.let { throw it }
        connectGate?.await()
    }

    override suspend fun send(frame: RemoteFrame) {
        when (frame) {
            is RemoteHello -> {
                mobileDeviceId = frame.deviceId
                if (acceptHello) channel.send(RemoteHelloAck(connectionId = frame.connectionId, peerDeviceId = "desktop-1"))
            }
            is RemoteRequest -> {
                if (frame.method == org.agent567.android.domain.remote.protocol.RemoteRequestMethod.SessionModels) {
                    channel.send(RemoteResponse(frame.requestId, success = true, payload = modelCatalog))
                    return
                }
                if (frame.method == org.agent567.android.domain.remote.protocol.RemoteRequestMethod.SessionPrompt) promptCount++
                if (frame.method == org.agent567.android.domain.remote.protocol.RemoteRequestMethod.SessionList) {
                    channel.send(
                        RemoteResponse(
                            requestId = frame.requestId,
                            success = true,
                            payload = buildJsonObject {
                                put("sessions", kotlinx.serialization.json.buildJsonArray { })
                                put("supportedMethods", kotlinx.serialization.json.buildJsonArray {
                                    supportedMethods.forEach { add(kotlinx.serialization.json.JsonPrimitive(it)) }
                                })
                            },
                        ),
                    )
                    return
                }
                if (frame.method == org.agent567.android.domain.remote.protocol.RemoteRequestMethod.DiagnosticsSnapshot) {
                    diagnosticsId = frame.requestId
                    if (holdDiagnostics) return
                    if (dropOnDiagnostics) {
                        drop()
                        return
                    }
                    channel.send(
                        RemoteResponse(
                            requestId = frame.requestId,
                            success = true,
                            payload = buildJsonObject {
                                put("osLabel", "Windows 11")
                                put("cpu", "Test CPU")
                                put("ram", "16 GB")
                            },
                        ),
                    )
                    return
                }
                if (frame.method == org.agent567.android.domain.remote.protocol.RemoteRequestMethod.SessionOpen) {
                    channel.send(RemoteResponse(frame.requestId, success = true, payload = buildJsonObject { put("sessionId", frame.sessionId ?: "desktop-session") }))
                    return
                }
                if (frame.method == org.agent567.android.domain.remote.protocol.RemoteRequestMethod.SessionHistory) {
                    historyRequestCount += 1
                    if (historyRequestCount <= firstHistoryTimeouts) return
                    channel.send(RemoteResponse(frame.requestId, success = true, payload = historyPage?.invoke(frame) ?: buildJsonObject { put("messages", buildJsonArray { }) }))
                    return
                }
                if (frame.method == org.agent567.android.domain.remote.protocol.RemoteRequestMethod.SessionDeleteEmpty) {
                    emptyDeleteRequestCount += 1
                    channel.send(
                        RemoteResponse(
                            requestId = frame.requestId,
                            success = true,
                            payload = buildJsonObject { put("deleted", conditionalDeleteResult) },
                        ),
                    )
                    return
                }
                if (disconnectOnPrompt) {
                    channel.close()
                    return
                }
                if (richEvents) {
                    val sequenceOffset = if (thinkingEvent) 1L else 0L
                    if (thinkingEvent) {
                        channel.send(RemoteEvent("thinking-1", 1, RemoteEventName.SessionState, "runtime-session-1", buildJsonObject {
                            put("state", "thinking")
                            put("text", "正在检查项目")
                        }))
                    }
                    channel.send(RemoteEvent("tool-1", 1 + sequenceOffset, RemoteEventName.SessionTool, "runtime-session-1", buildJsonObject {
                        put("phase", "started")
                        put("toolCallId", "call-1")
                        put("toolName", "read_file")
                        put("args", "{\"path\":\"README.md\"}")
                    }))
                    channel.send(RemoteEvent("phase-1", 2 + sequenceOffset, RemoteEventName.SessionTool, "runtime-session-1", buildJsonObject {
                        put("phase", "phase")
                        put("toolCallId", "call-1")
                        put("toolName", "read_file")
                        put("label", "读取文件内容")
                    }))
                    channel.send(RemoteEvent("input-1", 3 + sequenceOffset, RemoteEventName.SessionInput, "runtime-session-1", buildJsonObject {
                        put("kind", "question")
                        put("requestId", "req-1")
                        put("questions", buildJsonArray { add(buildJsonObject { put("question", "继续吗？"); put("header", "确认"); put("options", buildJsonArray { add(buildJsonObject { put("label", "继续") }) }) }) })
                    }))
                    channel.send(RemoteEvent("usage-1", 4 + sequenceOffset, RemoteEventName.SessionState, "runtime-session-1", buildJsonObject {
                        put("state", "usage")
                        put("input", 100)
                        put("output", 25)
                        put("total", 125)
                        put("cachedTokens", 20)
                        put("contextPercent", 12)
                    }))
                } else {
                    channel.send(RemoteEvent("event-1", 1, RemoteEventName.SessionMessage, "runtime-session-1", buildJsonObject { put("text", "answer") }))
                }
                channel.send(RemoteEvent("state-1", (if (richEvents) 5L else 2L) + if (thinkingEvent) 1L else 0L, RemoteEventName.SessionState, "runtime-session-1", buildJsonObject {
                    put("state", if (terminalErrorCode == null) "completed" else "error")
                    terminalErrorCode?.let { put("code", it) }
                    terminalErrorCode?.let { put("message", "Desktop model authentication failed") }
                }))
                channel.send(
                    RemoteResponse(
                        requestId = frame.requestId,
                        success = true,
                        payload = buildJsonObject {
                            put("sessionId", "runtime-session-1")
                        },
                    ),
                )
            }
            else -> Unit
        }
    }

    override suspend fun close() {
        channel.close()
    }

    suspend fun push(frame: RemoteFrame) { channel.send(frame) }

    fun drop() {
        channel.close()
    }
}
