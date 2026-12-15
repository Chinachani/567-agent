package org.agent567.android.core.api

import androidx.lifecycle.viewModelScope
import com.russhwolf.settings.MapSettings
import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.agent567.android.app.AppContainer
import org.agent567.android.app.AppPreferences
import org.agent567.android.core.auth.InMemoryTokenStore
import org.agent567.android.core.chat.InferenceApi
import org.agent567.android.core.model.ChatRole
import org.agent567.android.core.net.NetworkAvailability
import org.agent567.android.data.session.SettingsSessionStore
import org.agent567.android.domain.chat.CONTINUE_PROMPT
import org.agent567.android.domain.session.LocalMessage
import org.agent567.android.domain.session.MessageImage
import org.agent567.android.domain.session.MessageStatus
import org.agent567.android.ui.AppViewModel
import kotlin.test.*

@OptIn(ExperimentalCoroutinesApi::class)
class ChatContinuationHostTest {
    @Test fun continuedToolAndTextTurnsKeepProgressWithoutSendingDraftOrDuplicatingRequests() =
        Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { main -> runBlocking(main) {
            Dispatchers.setMain(main)
            val requests = CopyOnWriteArrayList<String>()
            val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
            server.createContext("/") { request ->
                val path = request.requestURI.path
                val chat = path == "/v1/chat/completions"
                val input = request.requestBody.readBytes().toString(Charsets.UTF_8)
                val body = when {
                    chat -> {
                        requests.add(input)
                        val event = when (val i = requests.size) {
                            1, 2 -> """{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call-$i","function":{"name":"workspace_project_info","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}"""
                            3 -> """{"choices":[{"delta":{"content":"partial-text"},"finish_reason":"length"}]}"""
                            else -> """{"choices":[{"delta":{"content":"rest"},"finish_reason":"stop"}]}"""
                        }
                        "data: $event\n\ndata: [DONE]\n\n"
                    }
                    path == "/api/user/models" -> """{"success":true,"data":["test-model"]}"""
                    path == "/api/user/self" -> """{"success":true,"data":{"id":7,"username":"test","quota":500000,"group":"default"}}"""
                    path == "/api/user/self/groups" -> """{"success":true,"data":{"":{"desc":"","ratio":1}}}"""
                    else -> """{"success":true,"data":{}}"""
                }
                val bytes = body.toByteArray()
                request.responseHeaders.add("Content-Type", if (chat) "text/event-stream" else "application/json")
                request.sendResponseHeaders(200, bytes.size.toLong())
                request.responseBody.use { it.write(bytes) }
            }
            server.start()
            val prefs = AppPreferences(MapSettings()).apply {
                setServerUrl("http://127.0.0.1:${server.address.port}")
                active567Group = ""
                setModelInferenceApi("", "test-model", InferenceApi.Completions)
                setCachedGroupModels("", listOf("test-model"))
                setInputPredictionEnabled(false)
                setToolRoundLimit(1)
            }
            val settings = MapSettings()
            val store = SettingsSessionStore(settings, Dispatchers.IO)
            val container = AppContainer(prefs, InMemoryTokenStore("sk-test", "sk-test"), store,
                networkAvailability = MutableStateFlow(NetworkAvailability.Available), loadServiceRoutes = { emptyList() })
            val vm = AppViewModel(container)
            try {
                withTimeout(15_000) { vm.state.first { it.bootstrapped && !it.catalogLoading } }
                val session = store.createSession("Resume", modelId = "test-model")
                store.upsertMessage(LocalMessage("old", session.id, ChatRole.User, "Earlier message", MessageStatus.Complete, 1))
                vm.openChat(session.id)
                withTimeout(10_000) { vm.state.first { it.messages.any { m -> m.id == "old" } } }
                suspend fun awaitReply(count: Int) = withTimeout(15_000) {
                    vm.state.first { state -> !state.isStreaming && state.messages.count { it.role == ChatRole.Assistant } == count &&
                        state.messages.last().status != MessageStatus.Streaming }.messages.last()
                }
                vm.onDraftChange("unique-question")
                vm.sendMessage()
                val paused = awaitReply(1)
                assertEquals(MessageStatus.Aborted, paused.status)
                assertTrue("1 轮" in paused.errorMessage.orEmpty())
                assertEquals("call-1", paused.toolEvents.single().toolCallId)
                vm.onDraftChange("/image private-draft")
                vm.addPendingImages(listOf(MessageImage("draft", "image/png", "draft.png", ImageGenerationHostTest.PNG)))
                vm.continueLastResponse(paused.id)
                vm.continueLastResponse(paused.id)
                val partial = awaitReply(2)
                assertEquals(MessageStatus.Aborted, partial.status)
                assertEquals("partial-text", partial.content)
                assertTrue(CONTINUE_PROMPT in requests[2])
                assertTrue("中断前的工具记录" in requests[2])
                vm.continueLastResponse(partial.id)
                assertEquals("rest", awaitReply(3).content)
                assertEquals(4, requests.size)
                assertTrue("partial-text" in requests.last())
                assertTrue(requests.none { "private-draft" in it || ImageGenerationHostTest.PNG in it })
                assertEquals("/image private-draft", vm.state.value.draft)
                assertEquals("draft", vm.state.value.pendingImages.single().id)
                val reloaded = SettingsSessionStore(settings, Dispatchers.IO).getMessages(session.id)
                assertEquals(1, reloaded.count { it.content == "unique-question" })
                assertEquals(listOf(paused.id, partial.id), reloaded.mapNotNull { it.continuesAssistantId })
            } finally {
                vm.viewModelScope.coroutineContext.job.cancelAndJoin()
                container.close()
                server.stop(0)
                Dispatchers.resetMain()
            }
        } }
}
