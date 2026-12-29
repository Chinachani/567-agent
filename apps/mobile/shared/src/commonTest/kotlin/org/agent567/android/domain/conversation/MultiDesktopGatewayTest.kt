package org.agent567.android.domain.conversation

import com.russhwolf.settings.MapSettings
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.agent567.android.core.model.ChatMessage
import org.agent567.android.core.model.ChatQuestion
import org.agent567.android.core.model.ChatRole
import org.agent567.android.core.model.ChatStreamEvent
import org.agent567.android.data.session.SettingsSessionStore
import org.agent567.android.domain.device.DeviceStatus
import org.agent567.android.domain.remote.PairedDesktopTarget
import org.agent567.android.domain.remote.PairingRoute
import org.agent567.android.domain.remote.connection.RemotePairingIdentityChanged
import org.agent567.android.domain.remote.connection.RemoteRequestException
import org.agent567.android.domain.remote.connection.RemoteTransport
import org.agent567.android.domain.remote.protocol.RemoteError
import org.agent567.android.domain.remote.protocol.RemoteErrorCode
import org.agent567.android.domain.remote.protocol.RemoteEvent
import org.agent567.android.domain.remote.protocol.RemoteEventName
import org.agent567.android.domain.remote.protocol.RemoteFrame
import org.agent567.android.domain.remote.protocol.RemoteHello
import org.agent567.android.domain.remote.protocol.RemoteHelloAck
import org.agent567.android.domain.remote.protocol.RemoteRequest
import org.agent567.android.domain.remote.protocol.RemoteRequestMethod
import org.agent567.android.domain.remote.protocol.RemoteResponse
import org.agent567.android.domain.session.ConversationOrigin
import org.agent567.android.domain.session.RemoteSessionFile
import org.agent567.android.domain.session.SessionStore
import kotlin.io.encoding.Base64
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class MultiDesktopGatewayTest {
    private fun TestScope.store() = SettingsSessionStore(MapSettings(), StandardTestDispatcher(testScheduler))

    private fun TestScope.gateway(
        sessions: SessionStore = store(),
        saved: Map<String, String> = emptyMap(),
        transport: (String) -> RemoteTransport,
    ) = MultiDesktopGateway(
        sessionStore = sessions,
        savedDeviceId = { saved[it] },
        reservedDeviceIds = { saved.values.toSet() },
        scope = backgroundScope,
        gatewayFactory = { RelayRemoteConversationGateway(scope = backgroundScope, transportFactory = transport) },
    )

    private suspend fun RemoteConversationGateway.pair(
        mobileId: String,
        authenticated: suspend (PairingRoute) -> Unit = {},
    ) = connectPaired(listOf(PairedDesktopTarget(PairingRoute.Relay, "wss://$mobileId")), mobileId, true, authenticated)

    private fun TestScope.watchQuestions(gateway: RemoteConversationGateway, localId: String): List<DesktopQuestionUpdate> {
        val updates = mutableListOf<DesktopQuestionUpdate>()
        backgroundScope.launch(start = CoroutineStart.UNDISPATCHED) {
            gateway.observeDesktopQuestions(localId, "chat").toList(updates)
        }
        return updates
    }

    private fun question(text: String, requestId: String = "q") = buildJsonObject {
        put("kind", "question")
        put("requestId", requestId)
        put("questions", buildJsonArray { add(buildJsonObject { put("question", text) }) })
    }

    private fun pending(text: String, requestId: String = "q") =
        DesktopQuestionUpdate(ChatStreamEvent.UserInputRequired(requestId, listOf(ChatQuestion(text))))

    private fun resolved(requestId: String) = buildJsonObject {
        put("kind", "resolved")
        put("requestId", requestId)
    }

    private fun modelCatalog(level: String? = "low") = buildJsonObject {
        put("currentModelId", "provider/chat")
        put("supportsReasoningSelection", true)
        put("currentReasoningLevel", JsonPrimitive(level))
        put("models", buildJsonArray {
            add(buildJsonObject {
                put("id", "provider/chat")
                put("reasoning", true)
                put("reasoningLevels", buildJsonArray {
                    add(JsonPrimitive("low"))
                    add(JsonPrimitive("medium"))
                    add(JsonPrimitive("custom-max"))
                })
                put("defaultReasoningLevel", "medium")
                put("input", buildJsonArray {
                    add(JsonPrimitive("text"))
                    add(JsonPrimitive("image"))
                })
                put("tools", false)
                put("contextWindow", 128_000)
                put("contextWindowSource", "manual")
                put("maxTokens", 8_192)
            })
            add(buildJsonObject {
                put("id", "provider/tools")
                put("tools", true)
            })
            add(buildJsonObject { put("id", "provider/legacy") })
        })
    }

    @Test
    fun reasoningSelectionUsesTheBoundDesktopAndDistinguishesSetResetAndModelOnly() = runTest {
        val sessions = store()
        val legacy = DesktopTransport("legacy").apply {
            catalog = JsonObject(modelCatalog() - "supportsReasoningSelection" - "currentReasoningLevel")
        }
        val modern = DesktopTransport("modern").apply { catalog = modelCatalog() }
        val gateway = gateway(sessions) { if (it == "wss://one") legacy else modern }
        assertTrue(gateway.pair("one"))
        assertTrue(gateway.pair("two"))
        val secondId = assertNotNull(gateway.deviceIdForPairing("two"))
        val one = sessions.createSession(origin = ConversationOrigin.Desktop, remoteDeviceId = "shared", remoteSessionId = "chat")
        val two = sessions.createSession(origin = ConversationOrigin.Desktop, remoteDeviceId = secondId, remoteSessionId = "chat")

        val catalog = assertNotNull(gateway.readDesktopSessionModels(two.id, "chat"))
        assertTrue(catalog.supportsReasoningSelection)
        assertEquals("low", catalog.currentReasoningLevel)
        val model = catalog.models.single { it.id == "provider/chat" }
        assertTrue(model.reasoning)
        assertEquals(listOf("low", "medium", "custom-max"), model.reasoningLevels)
        assertEquals("medium", model.defaultReasoningLevel)
        assertEquals(listOf("text", "image"), model.input)
        assertEquals(false, model.tools)
        assertEquals(true, catalog.models.single { it.id == "provider/tools" }.tools)
        assertNull(catalog.models.single { it.id == "provider/legacy" }.tools)
        assertEquals(128_000L, model.contextWindow)
        assertEquals("manual", model.contextWindowSource)
        assertEquals(8_192L, model.maxTokens)

        val old = assertNotNull(gateway.readDesktopSessionModels(one.id, "chat"))
        assertFalse(old.supportsReasoningSelection)
        assertNull(old.currentReasoningLevel)
        assertNull(gateway.selectDesktopReasoning(one.id, "chat", model.id, "low"))
        assertNull(gateway.selectDesktopReasoning(one.id, "chat", model.id, null))
        assertTrue(legacy.modelSelections.isEmpty())
        assertNotNull(gateway.selectDesktopSessionModel(one.id, "chat", model.id))
        assertEquals(buildJsonObject { put("modelKey", model.id) }, legacy.modelSelections.single().payload)

        modern.selectionReceipt = modelCatalog("custom-max")
        val selected = gateway.selectDesktopReasoning(two.id, "chat", model.id, "custom-max")
        assertEquals("custom-max", selected?.currentReasoningLevel)
        modern.catalog = modelCatalog("custom-max")
        modern.selectionReceipt = modelCatalog("medium")
        val reset = assertNotNull(gateway.selectDesktopReasoning(two.id, "chat", model.id, null))
        assertEquals("medium", reset.currentReasoningLevel)
        assertEquals(listOf("chat", "chat"), modern.modelSelections.map { it.sessionId })
        assertEquals(listOf("custom-max", null).map { level ->
            buildJsonObject {
                put("modelKey", model.id)
                put("reasoningLevel", JsonPrimitive(level))
            }
        }, modern.modelSelections.map { it.payload })
        gateway.disconnect(secondId)
        assertNull(gateway.selectDesktopReasoning(two.id, "chat", model.id, "low"))
        assertEquals(1, legacy.modelSelections.size)
        gateway.disconnect("shared")
    }

    @Test
    fun reasoningRequiresAdvertisedChoicesAndAConfirmedSelectionOnTheCurrentConnection() = runTest {
        val sessions = store()
        val initial = DesktopTransport("initial").apply { catalog = modelCatalog() }
        val replacement = DesktopTransport("legacy").apply {
            catalog = JsonObject(modelCatalog() + ("supportsReasoningSelection" to JsonPrimitive(false)))
        }
        val routes = ArrayDeque(listOf(initial, replacement))
        val gateway = gateway(sessions) { routes.removeFirst() }
        assertTrue(gateway.pair("one"))
        val local = sessions.createSession(origin = ConversationOrigin.Desktop, remoteDeviceId = "shared", remoteSessionId = "chat")
        suspend fun choose(level: String?) = gateway.selectDesktopReasoning(local.id, "chat", "provider/chat", level)
        assertNull(choose(""))
        assertNull(choose("high"))
        assertNull(gateway.selectDesktopReasoning(local.id, "chat", "provider/absent", "low"))
        assertNull(gateway.selectDesktopReasoning(local.id, "chat", "provider/tools", "low"))
        assertTrue(initial.modelSelections.isEmpty())

        val expected = modelCatalog("custom-max")
        for (receipt in listOf(
            modelCatalog("low"),
            JsonObject(expected - "supportsReasoningSelection"),
            JsonObject(expected + ("supportsReasoningSelection" to JsonPrimitive("true"))),
            JsonObject(expected + ("currentModelId" to JsonPrimitive("provider/tools"))),
            JsonObject(expected + ("currentModelUnavailable" to JsonPrimitive(true))),
        )) {
            initial.selectionReceipt = receipt
            assertNull(choose("custom-max"))
        }
        initial.selectionReceipt = JsonObject(expected - "currentReasoningLevel")
        assertNull(choose(null))
        initial.selectionReceipt = modelCatalog("custom-max")
        assertNull(choose(null))
        initial.selectionReceipt = modelCatalog(null)
        assertNotNull(choose(null))

        initial.close()
        runCurrent()
        assertTrue(gateway.retryConnection())
        runCurrent()
        assertEquals(DeviceStatus.Online, gateway.devices.value.single().status)
        assertNull(choose("low"))
        assertTrue(replacement.modelSelections.isEmpty())
        gateway.disconnect("shared")
    }

    @Test
    fun identicalSessionAndRequestIdsKeepHistoryLiveQuestionsAndAnswersOnTheirOwnDesktop() = runTest {
        val sessions = store()
        val first = DesktopTransport("first").apply { pendingQuestion = question("first?") }
        val second = DesktopTransport("second").apply { pendingQuestion = question("earlier?", "previous") }
        val gateway = gateway(sessions) { if (it == "wss://one") first else second }
        assertTrue(gateway.pair("one"))
        assertTrue(gateway.pair("two"))
        val secondId = assertNotNull(gateway.deviceIdForPairing("two"))
        val one = sessions.createSession(origin = ConversationOrigin.Desktop, remoteDeviceId = "shared", remoteSessionId = "chat")
        val two = sessions.createSession(origin = ConversationOrigin.Desktop, remoteDeviceId = secondId, remoteSessionId = "chat")
        val firstUpdates = watchQuestions(gateway, one.id)
        val secondUpdates = watchQuestions(gateway, two.id)

        gateway.readDesktopSessionHistory(one.id, "chat")
        gateway.readDesktopSessionHistory(two.id, "chat")
        second.pendingQuestion = JsonNull
        gateway.readDesktopSessionHistory(two.id, "chat")
        second.input(1, question("unrelated?"), sessionId = "other")
        second.input(2, question("second?"))
        runCurrent()
        assertEquals(listOf(pending("first?")), firstUpdates)
        val expectedSecond = listOf(pending("earlier?", "previous"), DesktopQuestionUpdate(), pending("second?"))
        assertEquals(expectedSecond, secondUpdates)

        assertFailsWith<RemoteConversationException> {
            gateway.respond(two.id, "shared", "chat", "q", emptyList(), cancelled = true)
        }
        gateway.respond(two.id, secondId, "chat", "q", listOf("second?" to listOf("yes")), cancelled = false)
        assertTrue(first.answerRequests.isEmpty())
        val submitted = second.answerRequests.single()
        assertEquals("chat", submitted.sessionId)
        assertEquals(buildJsonObject {
            put("requestId", "q")
            put("cancelled", false)
            put("answers", buildJsonArray {
                add(buildJsonObject {
                    put("question", "second?")
                    put("answers", buildJsonArray { add(JsonPrimitive("yes")) })
                })
            })
        }, submitted.payload)
        second.input(3, resolved("q"))
        runCurrent()
        assertEquals(listOf(pending("first?")), firstUpdates)
        assertEquals(expectedSecond + DesktopQuestionUpdate(resolvedRequestId = "q"), secondUpdates)

        gateway.respond(one.id, "shared", "chat", "q", emptyList(), cancelled = true)
        val cancelled = first.answerRequests.single()
        assertEquals("chat", cancelled.sessionId)
        assertEquals(buildJsonObject {
            put("requestId", "q")
            put("cancelled", true)
            put("answers", buildJsonArray {})
        }, cancelled.payload)
        assertEquals(listOf(submitted), second.answerRequests)
        gateway.disconnect(secondId)
        gateway.disconnect("shared")
    }

    @Test
    fun onlyAnExplicitBooleanTrueReceiptAcceptsAnAnswer() = runTest {
        val sessions = store()
        val transport = DesktopTransport("first")
        val gateway = gateway(sessions) { transport }
        assertTrue(gateway.pair("one"))
        val local = sessions.createSession(origin = ConversationOrigin.Desktop, remoteDeviceId = "shared", remoteSessionId = "chat")
        suspend fun submit() = gateway.respond(local.id, "shared", "chat", "q", listOf("first?" to listOf("yes")), cancelled = false)

        val invalidValues = listOf(JsonPrimitive(false), JsonNull, JsonPrimitive("true"), JsonPrimitive(1), buildJsonObject {}, buildJsonArray {})
        val invalidReceipts = listOf(null, JsonPrimitive(true), buildJsonObject {}) +
            invalidValues.map { value -> buildJsonObject { put("responded", value) } }
        for (receipt in invalidReceipts) {
            transport.onRespond = { RemoteResponse(it.requestId, success = true, payload = receipt) }
            assertFailsWith<RemoteConversationException>("receipt=$receipt") { submit() }
        }
        val denied = RemoteError(RemoteErrorCode.Forbidden, "Question unavailable", retryable = false)
        transport.onRespond = { RemoteResponse(it.requestId, success = false, error = denied) }
        assertEquals(denied, assertFailsWith<RemoteRequestException> { submit() }.remoteError)
        assertEquals(invalidReceipts.size + 1, transport.answerRequests.size)
        gateway.disconnect("shared")
    }

    @Test
    fun reconnectRefreshesQuestionsWithoutReplayingAnUnacknowledgedAnswerOrCrossingPeers() = runTest {
        val sessions = store()
        val first = DesktopTransport("first")
        val initial = DesktopTransport("initial").apply { onRespond = { null } }
        val resumed = DesktopTransport("resumed").apply { pendingQuestion = question("still pending?") }
        val routes = ArrayDeque(listOf(initial, resumed))
        val gateway = gateway(sessions) { if (it == "wss://one") first else routes.removeFirst() }
        assertTrue(gateway.pair("one"))
        assertTrue(gateway.pair("two"))
        val id = assertNotNull(gateway.deviceIdForPairing("two"))
        val one = sessions.createSession(origin = ConversationOrigin.Desktop, remoteDeviceId = "shared", remoteSessionId = "chat")
        val two = sessions.createSession(origin = ConversationOrigin.Desktop, remoteDeviceId = id, remoteSessionId = "chat")
        val firstUpdates = watchQuestions(gateway, one.id)
        val secondUpdates = watchQuestions(gateway, two.id)
        gateway.readDesktopSessionHistory(two.id, "chat")
        initial.input(1, question("still pending?"))
        runCurrent()
        assertEquals(listOf(pending("still pending?")), secondUpdates)
        val inFlight = async {
            assertFailsWith<RemoteRequestException> {
                gateway.respond(two.id, id, "chat", "q", emptyList(), cancelled = true)
            }
        }
        runCurrent()
        assertEquals(1, initial.answerRequests.size)
        initial.close()
        runCurrent()
        assertEquals(RemoteErrorCode.TransportClosed, inFlight.await().remoteError.code)
        assertEquals(DeviceStatus.Connecting, gateway.devices.value.single { it.id == id }.status)
        first.input(1, question("first?"))
        assertTrue(gateway.retryConnection())
        runCurrent()
        assertEquals(id, gateway.deviceIdForPairing("two"))
        assertEquals(DeviceStatus.Online, gateway.devices.value.single { it.id == id }.status)
        assertEquals("resumed", gateway.readDesktopSessionHistory(two.id, "chat")?.single()?.text)
        resumed.input(1, question("stale replay?"))
        resumed.input(2, resolved("q"))
        resumed.input(3, question("new?", "next"))
        runCurrent()
        assertEquals(listOf(pending("first?")), firstUpdates)
        assertEquals(
            listOf(
                pending("still pending?"),
                pending("still pending?"),
                DesktopQuestionUpdate(resolvedRequestId = "q"),
                pending("new?", "next"),
            ),
            secondUpdates,
        )
        assertTrue(resumed.answerRequests.isEmpty())
        gateway.respond(two.id, id, "chat", "next", listOf("new?" to listOf("yes")), cancelled = false)
        val answer = resumed.answerRequests.single()
        assertEquals("chat", answer.sessionId)
        assertEquals(JsonPrimitive("next"), answer.payload?.jsonObject?.get("requestId"))
        assertTrue(first.answerRequests.isEmpty())
        gateway.disconnect(id)
        gateway.disconnect("shared")
    }

    @Test
    fun downloadsOriginalThroughOneSessionAndStopsWhenItsDeviceDisconnects() = runTest {
        val sessions = store()
        val transport = DesktopTransport("files")
        val gateway = gateway(sessions) { transport }
        assertTrue(gateway.pair("one"))
        val local = sessions.createSession(origin = ConversationOrigin.Desktop, remoteDeviceId = "shared", remoteSessionId = "chat")
        val size = FILE_CHUNK_BYTES + 3
        val file = RemoteSessionFile("doc", "doc", false, size.toLong(), 12.0, canSaveOriginal = true)
        val received = mutableListOf<Int>()
        gateway.saveDesktopOriginal(local.id, "chat", file) { received.add(it.size) }
        assertEquals(listOf(FILE_CHUNK_BYTES, 3), received)
        assertEquals(1, transport.requests.count { it.method == RemoteRequestMethod.SessionOpen })
        val reads = transport.requests.filter { it.method == RemoteRequestMethod.SessionContext }
        assertEquals(2, reads.size)
        assertTrue(reads.all { it.sessionId == "chat" && it.payload!!.jsonObject["payload"]!!.jsonObject["original"] == JsonPrimitive(true) })
        assertFailsWith<RemoteConversationException> {
            gateway.saveDesktopOriginal(local.id, "chat", file) {
                received.add(it.size)
                gateway.disconnect("shared")
            }
        }
        assertEquals(listOf(FILE_CHUNK_BYTES, 3, FILE_CHUNK_BYTES), received)
        assertEquals(3, transport.requests.count { it.method == RemoteRequestMethod.SessionContext })
    }

    @Test
    fun streamsLargeFilesOnceAndValidatesEachReceipt() = runTest {
        val transport = DesktopTransport("files")
        val bytes = ByteArray(PROMPT_ATTACHMENT_MAX_BYTES + 3) { (it % 251).toByte() }
        transport.largeTransferSize = bytes.size
        val gateway = gateway { transport }
        assertTrue(gateway.pair("one"))
        var opens = 0
        var closed = false
        val file = RemoteUploadSource("demo.zip", "application/zip", bytes.size) {
            opens += 1
            object : java.io.ByteArrayInputStream(bytes) {
                override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
                    require(buffer.size <= FILE_CHUNK_BYTES)
                    return super.read(buffer, offset, minOf(length, 5000))
                }
                override fun close() {
                    closed = true
                }
            }
        }
        val progress = mutableListOf<Int>()
        val path = gateway.uploadDesktopFile("shared", "chat", file) { done, _ -> progress.add(done) }
        assertEquals(".567agent/remote-attachments/files", path)
        assertTrue(closed)
        assertEquals(1, opens)
        assertEquals(bytes.size, progress.last())
        assertEquals(66, progress.size)
        val finish = transport.requests.last { it.method == RemoteRequestMethod.SessionContext }.payload!!.jsonObject
        assertEquals(JsonPrimitive("session.file.transfer.finish"), finish["extensionMethod"])
        val sha = org.agent567.android.data.session.sha256MigrationArchive(bytes)
        assertEquals(JsonPrimitive(sha), finish["payload"]!!.jsonObject["sha256"])
        val chunks = transport.requests.filter { it.method == RemoteRequestMethod.SessionAttachmentTransferChunk }
        assertEquals(65, chunks.size)
        assertTrue(chunks.all { it.sessionId == "chat" })
        assertEquals(4, chunks.last().payload!!.jsonObject["dataBase64"]!!.jsonPrimitive.content.length)
        assertTrue(transport.requests.none { it.method == RemoteRequestMethod.SessionPrompt })
        gateway.disconnect("shared")
    }

    @Test
    fun rejectsOldReceiversBeforeOpeningAndCancelsWrongAcksOrChangedFiles() = runTest {
        val size = PROMPT_ATTACHMENT_MAX_BYTES + 1
        val source = RemoteUploadSource("test", "application/octet-stream", size) {
            ByteArray(FILE_CHUNK_BYTES).inputStream()
        }
        val legacy = DesktopTransport("older")
        val oldGateway = gateway { legacy }
        assertTrue(oldGateway.pair("one"))
        val unopened = RemoteUploadSource("test", "text/plain", size) { error("Unexpected read") }
        assertFailsWith<RemoteConversationException> { oldGateway.uploadDesktopFile("shared", "chat", unopened) { _, _ -> } }
        assertTrue(legacy.requests.none { it.method == RemoteRequestMethod.SessionAttachmentTransferChunk })
        oldGateway.disconnect("shared")

        val desktop = DesktopTransport("new")
        desktop.largeTransferSize = size
        val gateway = gateway { desktop }
        assertTrue(gateway.pair("one"))
        for (invalid in listOf(true, false)) {
            desktop.badChunkAck = invalid
            val progress = mutableListOf<Int>()
            assertFailsWith<RemoteConversationException> {
                gateway.uploadDesktopFile("shared", "chat", source) { done, _ -> progress.add(done) }
            }
            assertEquals(if (invalid) 0 else FILE_CHUNK_BYTES, progress.last())
            assertEquals(RemoteRequestMethod.SessionAttachmentTransferCancel, desktop.requests.last().method)
        }
        gateway.disconnect("shared")
    }

    @Test
    fun identicalPeersKeepIndependentHistoryFilesTasksAndTurns() = runTest {
        val sessions = store()
        val first = DesktopTransport("first")
        val second = DesktopTransport("second")
        val gateway = gateway(sessions) { if (it == "wss://one") first else second }
        assertTrue(gateway.pair("one"))
        assertEquals("shared", gateway.deviceIdForPairing("one"))
        assertFalse(gateway.devices.value.single().temporary)
        assertNull(gateway.deviceIdForPairing("unknown"))
        var authenticatedId: String? = null
        assertTrue(gateway.pair("two") {
            authenticatedId = gateway.deviceIdForPairing("two")
            assertTrue(gateway.devices.value.any { device -> device.id == authenticatedId })
        })
        val secondId = assertNotNull(authenticatedId)
        assertNotEquals("shared", secondId)
        assertEquals(listOf("shared", "shared"), gateway.devices.value.map { it.name })
        val local = sessions.createSession(origin = ConversationOrigin.Desktop, remoteDeviceId = secondId, remoteSessionId = "chat")
        val other = sessions.createSession(origin = ConversationOrigin.Desktop, remoteDeviceId = "shared", remoteSessionId = "chat")
        assertEquals("second", gateway.readDesktopSessionCatalog(secondId)?.sessions?.single()?.title)
        assertEquals("second", gateway.readDesktopSessionHistory(local.id, "chat")?.single()?.text)
        assertEquals("first", gateway.readDesktopSessionHistory(other.id, "chat")?.single()?.text)
        assertEquals("chat", gateway.resolvedRemoteSessionId(local.id))
        assertEquals("second", gateway.listDesktopFiles(local.id, "chat", "")?.path)
        val file = RemotePromptFileAttachment("sample.txt", "text/plain", byteArrayOf(1))
        val progress = mutableListOf<Int>()
        assertEquals(".567agent/remote-attachments/second", gateway.uploadDesktopFile(secondId, "chat", file) { done, _ ->
            progress.add(done)
        })
        assertEquals(listOf(0, 1), progress)
        val task = assertNotNull(gateway.readTaskResults(secondId)).tasks.single()
        assertEquals(secondId, task.deviceId)
        assertEquals("second", task.title)
        assertNotEquals(task.key, gateway.readTaskResults("shared")?.tasks?.single()?.key)

        val messages = listOf(ChatMessage(ChatRole.User, "hello"))
        val plain = async { gateway.stream(other.id, "shared", "chat", messages).toList() }
        val attached = gateway.streamWithAttachments(
            local.id, secondId, "chat", messages, false, "with file", listOf(file), "turn-2",
        ).toList()
        assertEquals("first", plain.await().filterIsInstance<ChatStreamEvent.Delta>().single().text)
        assertEquals("second", attached.filterIsInstance<ChatStreamEvent.Delta>().single().text)
        val prompt = second.requests.single { it.method == RemoteRequestMethod.SessionPrompt }.payload!!.jsonObject
        assertEquals("turn-2", prompt["turnId"]?.jsonPrimitive?.content)
        assertEquals("with file", prompt["text"]?.jsonPrimitive?.content)
        val recovered = gateway.recoverRemoteTurn(local.id, secondId, "chat", "turn-2").toList()
        assertEquals("second", recovered.filterIsInstance<ChatStreamEvent.Snapshot>().single().text)
        gateway.respond(local.id, secondId, "chat", "question", emptyList(), cancelled = true)
        gateway.abort(local.id, secondId, "chat")
        val targeted = setOf(RemoteRequestMethod.SessionRespond, RemoteRequestMethod.SessionAbort, RemoteRequestMethod.SessionTurnRead)
        assertEquals(targeted, second.requests.map { it.method }.filter { it in targeted }.toSet())
        assertTrue(first.requests.none { it.method in targeted || it.method == RemoteRequestMethod.SessionAttachmentTransferStart })

        gateway.disconnect(secondId)
        assertTrue(second.closed)
        assertFalse(first.closed)
        assertNull(gateway.deviceIdForPairing("two"))
        assertEquals("shared", gateway.devices.value.single().id)
        val before = first.requests.size
        assertNull(gateway.readDesktopSessionHistory(local.id, "chat"))
        assertNull(gateway.listDesktopFiles(local.id, "chat", ""))
        assertNull(gateway.resolvedRemoteSessionId(local.id))
        assertNull(gateway.readTaskResults(secondId))
        assertFailsWith<RemoteConversationException> { gateway.stream(local.id, secondId, "chat", messages).toList() }
        assertFailsWith<RemoteConversationException> { gateway.uploadDesktopFile(secondId, "chat", file) { _, _ -> } }
        assertEquals(before, first.requests.size)
        assertEquals("first", gateway.listDesktopSessions("shared")?.single()?.title)
        gateway.disconnect("shared")
    }

    @Test
    fun aDifferentComputerCannotInheritAForgottenComputersHistoryByHostname() = runTest {
        val sessions = store()
        val gateway = gateway(sessions) { DesktopTransport(it) }
        assertTrue(gateway.pair("old"))
        val old = sessions.createSession(origin = ConversationOrigin.Desktop, remoteDeviceId = "shared", remoteSessionId = "chat")
        gateway.disconnect("shared")
        assertTrue(gateway.pair("new"))
        val newId = assertNotNull(gateway.deviceIdForPairing("new"))
        assertNotEquals("shared", newId)
        assertNull(gateway.readDesktopSessionHistory(old.id, "chat"))
        gateway.disconnect(newId)
    }

    @Test
    fun archivedIdsAreReservedAndRestoredInEitherOrder() = runTest {
        val saved = mutableMapOf("original" to "shared")
        val gateway = gateway(saved = saved) { DesktopTransport(it) }
        assertTrue(gateway.pair("new") { saved["new"] = assertNotNull(gateway.deviceIdForPairing("new")) })
        val assigned = saved.getValue("new")
        assertNotEquals("shared", assigned)
        assertNull(gateway.listDesktopSessions("shared"))
        assertFalse(gateway.retryConnection())
        assertTrue(gateway.pair("original"))
        assertTrue(gateway.retryConnection())
        assertEquals("wss://original", gateway.listDesktopSessions("shared")?.single()?.title)
        assertEquals("wss://new", gateway.listDesktopSessions(assigned)?.single()?.title)
        gateway.disconnect("shared")
        gateway.disconnect(assigned)

        val restored = gateway(saved = saved) { DesktopTransport(it) }
        assertTrue(restored.pair("original"))
        assertTrue(restored.pair("new"))
        assertEquals(assigned, restored.deviceIdForPairing("new"))
        assertEquals("wss://new", restored.readTaskResults(assigned)?.tasks?.single()?.title)
        assertEquals(assigned, restored.readTaskResults(assigned)?.tasks?.single()?.deviceId)
        saved["duplicate"] = assigned
        assertFalse(restored.pair("duplicate") { error("Conflicting saved IDs must fail closed") })
        assertEquals("wss://new", restored.listDesktopSessions(assigned)?.single()?.title)
        restored.disconnect("shared")
        restored.disconnect(assigned)
    }

    @Test
    fun sessionOnlyOperationsUseTheCurrentStoreBindingEvenWithOneDesktop() = runTest {
        val sessions = store()
        val transport = DesktopTransport("direct")
        val gateway = gateway(sessions) { transport }
        assertTrue(gateway.connect("wss://direct"))
        assertTrue(gateway.devices.value.single().temporary)
        val session = sessions.createSession(origin = ConversationOrigin.Desktop, remoteDeviceId = "shared")
        assertEquals("direct", gateway.readDesktopSessionHistory(session.id, "chat")?.single()?.text)
        val before = transport.requests.size
        for (deviceId in listOf("absent", null)) {
            sessions.updateSession(session.copy(remoteDeviceId = deviceId))
            assertNull(gateway.readDesktopSessionHistory(session.id, "chat"))
            assertNull(gateway.resolvedRemoteSessionId(session.id))
            assertNull(gateway.listDesktopFiles(session.id, "chat", ""))
        }
        sessions.deleteSession(session.id)
        assertNull(gateway.readDesktopSessionHistory(session.id, "chat"))
        assertEquals(before, transport.requests.size)
        gateway.disconnect("shared")
    }

    @Test
    fun parallelRestoresDoNotBlockEachOtherAndDisconnectInvalidatesPendingHandshake() = runTest {
        val gate = CompletableDeferred<Unit>()
        val slow = DesktopTransport("slow") { gate.await() }
        val gateway = gateway(saved = mapOf("slow" to "archived")) { url ->
            when (url) {
                "wss://slow" -> slow
                "wss://failed" -> DesktopTransport("failed") { error("Offline") }
                "wss://changed" -> DesktopTransport("changed") { throw RemotePairingIdentityChanged() }
                else -> DesktopTransport("ready")
            }
        }
        val pending = async { gateway.pair("slow") { error("Disconnected pairing was republished") } }
        runCurrent()
        val failed = async { gateway.pair("failed") }
        assertTrue(gateway.pair("ready"))
        assertFalse(failed.await())
        assertFailsWith<RemotePairingIdentityChanged> { gateway.pair("changed") }
        assertFalse(pending.isCompleted)
        gateway.disconnect("archived")
        gate.complete(Unit)
        assertFalse(pending.await())
        assertTrue(slow.closed)
        assertNull(gateway.deviceIdForPairing("slow"))
        assertEquals("ready", gateway.listDesktopSessions("shared")?.single()?.title)
        gateway.disconnect("shared")
    }

    @Test
    fun reconnectNotifiesTheRightPairingAndWakesEvenAfterAnOnlinePeer() = runTest {
        val first = DesktopTransport("first")
        val lan = DesktopTransport("lan")
        val relay = DesktopTransport("relay")
        val gateway = gateway { url ->
            when (url) {
                "wss://one" -> first
                "wss://lan/start" -> lan
                "wss://relay/start" -> relay
                else -> DesktopTransport("unavailable") { error("Unavailable") }
            }
        }
        assertTrue(gateway.pair("one"))
        val routes = mutableListOf<Pair<PairingRoute, String?>>()
        val targets = listOf(
            PairedDesktopTarget(PairingRoute.Lan, "wss://lan/resume", "wss://lan/start"),
            PairedDesktopTarget(PairingRoute.Relay, "wss://relay/resume", "wss://relay/start"),
        )
        assertTrue(gateway.connectPaired(targets, "two", false) { routes.add(it to gateway.deviceIdForPairing("two")) })
        val id = assertNotNull(gateway.deviceIdForPairing("two"))
        lan.close()
        runCurrent()
        assertEquals(DeviceStatus.Connecting, gateway.devices.value.single { it.id == id }.status)
        assertTrue(gateway.retryConnection())
        runCurrent()
        assertEquals<List<Pair<PairingRoute, String?>>>(listOf(PairingRoute.Lan to id, PairingRoute.Relay to id), routes)
        assertEquals("wss://relay/resume", gateway.devices.value.single { it.id == id }.host)
        assertEquals("relay", gateway.listDesktopSessions(id)?.single()?.title)
        assertEquals("first", gateway.listDesktopSessions("shared")?.single()?.title)
        gateway.disconnect(id)
        gateway.disconnect("shared")
        assertFalse(gateway.retryConnection())
    }

    @Test
    fun cancelledPairingCanRetryAndOldStreamsCannotSendToAReplacement() = runTest {
        val cancelled = DesktopTransport("cancelled") { CompletableDeferred<Unit>().await() }
        val initial = DesktopTransport("initial")
        val replacement = DesktopTransport("replacement")
        val transports = mutableListOf(cancelled, initial, replacement)
        val gateway = gateway { transports.removeAt(0) }
        val attempt = async { gateway.pair("one") }
        runCurrent()
        attempt.cancelAndJoin()
        assertTrue(cancelled.closed)
        assertTrue(gateway.pair("one"))
        val stream = gateway.stream("local", "shared", "chat", listOf(ChatMessage(ChatRole.User, "old")))
        assertTrue(gateway.pair("one"))
        assertTrue(initial.closed)
        assertEquals("shared", gateway.devices.value.single().id)
        assertFailsWith<RemoteConversationException> { stream.toList() }
        assertTrue(replacement.requests.none { it.method == RemoteRequestMethod.SessionPrompt })
        assertEquals("replacement", gateway.listDesktopSessions("shared")?.single()?.title)
        gateway.disconnect("shared")
    }
}

private class DesktopTransport(
    private val label: String,
    private val handshake: suspend () -> Unit = {},
) : RemoteTransport {
    private val frames = Channel<RemoteFrame>(Channel.UNLIMITED)
    override val incoming = frames.receiveAsFlow()
    val requests = mutableListOf<RemoteRequest>()
    val answerRequests get() = requests.filter { it.method == RemoteRequestMethod.SessionRespond }
    val modelSelections get() = requests.filter { it.method == RemoteRequestMethod.SessionModelSelect }
    var catalog = buildJsonObject {}
    var selectionReceipt: JsonObject? = null
    var largeTransferSize: Int? = null
    var badChunkAck = false
    var pendingQuestion: JsonElement? = null
    var onRespond: (RemoteRequest) -> RemoteResponse? = {
        RemoteResponse(it.requestId, success = true, payload = buildJsonObject { put("responded", true) })
    }
    var closed = false
        private set

    suspend fun input(sequence: Long, payload: JsonElement, sessionId: String = "chat") {
        frames.send(RemoteEvent("shared-event-$sequence", sequence, RemoteEventName.SessionInput, sessionId, payload))
    }

    override suspend fun connect() = handshake()

    override suspend fun close() {
        closed = true
        frames.close()
    }

    override suspend fun send(frame: RemoteFrame) {
        if (frame is RemoteHello) {
            frames.send(RemoteHelloAck(connectionId = frame.connectionId, peerDeviceId = "shared"))
        }
        if (frame !is RemoteRequest) return
        requests.add(frame)
        if (frame.method == RemoteRequestMethod.SessionRespond) {
            onRespond(frame)?.let { frames.send(it) }
            return
        }
        if (frame.method == RemoteRequestMethod.SessionPrompt) {
            frames.send(RemoteEvent("message", 1, RemoteEventName.SessionMessage, "chat", buildJsonObject {
                put("text", label)
            }))
            frames.send(RemoteEvent("end", 2, RemoteEventName.SessionState, "chat", buildJsonObject {
                put("state", "completed")
            }))
        }
        val payload = when (frame.method) {
            RemoteRequestMethod.SessionModels -> catalog
            RemoteRequestMethod.SessionModelSelect -> selectionReceipt ?: catalog
            else -> response(frame)
        }
        frames.send(RemoteResponse(frame.requestId, success = true, payload = payload))
    }

    private fun response(request: RemoteRequest) = buildJsonObject {
        when (request.method) {
            RemoteRequestMethod.SessionList -> {
                put("sessions", buildJsonArray {
                    add(buildJsonObject {
                        put("id", "chat")
                        put("title", label)
                    })
                })
                put("supportedMethods", buildJsonArray {
                    add(JsonPrimitive("session.results.list"))
                    add(JsonPrimitive("session.turn.read"))
                    add(JsonPrimitive("file.list"))
                    add(JsonPrimitive("file.read"))
                    add(JsonPrimitive("session.attachment.transfer.start"))
                    if (largeTransferSize != null) add(JsonPrimitive("session.file.transfer.start"))
                    add(JsonPrimitive("session.file.transfer.finish"))
                })
            }
            RemoteRequestMethod.SessionOpen, RemoteRequestMethod.SessionPrompt -> put("sessionId", "chat")
            RemoteRequestMethod.SessionHistory -> {
                pendingQuestion?.let { put("pendingQuestion", it) }
                put("messages", buildJsonArray {
                    add(buildJsonObject {
                        put("role", "assistant")
                        put("text", label)
                    })
                })
            }
            RemoteRequestMethod.SessionTurnRead -> {
                put("found", true)
                put("text", label)
                put("state", "completed")
            }
            RemoteRequestMethod.SessionAttachmentTransferFinish -> put("attachmentId", label)
            RemoteRequestMethod.SessionAttachmentTransferChunk -> {
                val index = request.payload!!.jsonObject.getValue("index").jsonPrimitive.content.toInt()
                put("nextChunkIndex", if (badChunkAck) index else index + 1)
            }
            RemoteRequestMethod.SessionContext -> when (request.payload?.jsonObject?.get("extensionMethod")?.jsonPrimitive?.content) {
                "file.list" -> {
                    put("path", label)
                    put("entries", buildJsonArray {})
                }
                "file.read" -> {
                    val range = request.payload.jsonObject.getValue("payload").jsonObject
                    val bytes = ByteArray(range.getValue("length").jsonPrimitive.content.toInt()) { 42 }
                    put("data", Base64.encode(bytes))
                    put("offset", range.getValue("offset"))
                    put("totalSize", FILE_CHUNK_BYTES + 3)
                    put("modifiedAt", 12.0)
                    put("mimeType", "application/octet-stream")
                    put("originalSha256", org.agent567.android.data.session.sha256MigrationArchive(bytes))
                }
                "session.file.transfer.start" -> {
                    put("accepted", true)
                    put("nextChunkIndex", 0)
                }
                "session.file.transfer.finish" -> {
                    put("path", ".567agent/remote-attachments/$label")
                    put("sizeBytes", largeTransferSize ?: 1)
                }
                "session.results.list" -> put("tasks", buildJsonArray {
                    add(buildJsonObject {
                        put("sessionId", "chat")
                        put("taskId", "task")
                        put("title", label)
                        put("startedAt", 1)
                        put("status", "completed")
                        put("open", false)
                    })
                })
                else -> error("Unexpected extension")
            }
            else -> Unit
        }
    }
}
