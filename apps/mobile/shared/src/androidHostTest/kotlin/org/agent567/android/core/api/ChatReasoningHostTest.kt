package org.agent567.android.core.api

import com.russhwolf.settings.MapSettings
import com.sun.net.httpserver.HttpServer
import java.io.Closeable
import java.net.InetSocketAddress
import java.util.concurrent.ConcurrentLinkedQueue
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.agent567.android.app.AppPreferences
import org.agent567.android.core.Agent567Client
import org.agent567.android.core.Agent567Config
import org.agent567.android.core.auth.InMemoryTokenStore
import org.agent567.android.core.chat.ChatToolExecutor
import org.agent567.android.core.chat.InferenceApi
import org.agent567.android.core.model.ChatMessage
import org.agent567.android.core.model.ChatRole
import org.agent567.android.core.model.ChatStreamEvent
import org.agent567.android.core.net.Agent567Json
import org.agent567.android.domain.workspace.InMemoryLocalWorkspaceRepository
import org.agent567.android.domain.workspace.LocalWorkspaceToolExecutor
import org.agent567.android.domain.workspace.WorkspaceTemplate
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ChatReasoningHostTest {
    @Test
    fun automaticProtocolFollowsTheGatewayModelAndRespectsASavedChoice() = runBlocking {
        val storage = MapSettings()
        ChatServer().use { server ->
            server.capabilities = """"model_id":"route/DeepSeek-V4-Pro","supported_endpoint_types":["openai-response","openai"]"""
            server.withClient(storage) { client, prefs ->
                client.models.refreshGroupModels("vip")
                val chat = server.send(client, InferenceApi.Completions)
                assertTrue("messages" in chat && "input" !in chat)
                prefs.setModelInferenceApi("vip", MODEL, InferenceApi.Responses)
                assertTrue("input" in server.send(client, InferenceApi.Responses))
            }
            server.withClient(storage) { client, prefs ->
                server.send(client, InferenceApi.Responses)
                prefs.setModelInferenceApi("vip", MODEL, null)
                server.send(client, InferenceApi.Completions)
                server.capabilities = """"model_id":"deepseek-chat","supported_endpoint_types":["openai-response"]"""
                client.models.refreshGroupModels("vip")
                server.send(client, InferenceApi.Responses)
                server.capabilities = """"supported_endpoint_types":["openai","openai-response-compact"]"""
                client.models.refreshGroupModels("vip")
                server.send(client, InferenceApi.Completions)
                server.capabilities = """"model_id":"gpt-5-codex""""
                client.models.refreshGroupModels("vip")
                server.send(client, InferenceApi.Responses)
            }
        }
    }

    @Test
    fun officeCapabilityFollowsTheServerAccountAndGroupEvenWithAPreviouslySelectedModel() = runBlocking {
        val storage = MapSettings()
        ChatServer().use { server ->
            server.capabilities = """"capabilities":{"input":{"office":true}}"""
            server.withClient(storage) { client, prefs ->
                val enabled = client.models.listGoModels("vip").single()
                assertTrue(enabled.supportsOfficeInput)
                assertFalse(client.models.resolveContext(enabled, "other").supportsOfficeInput)
                ChatServer().use { other ->
                    other.withClient(storage) { otherClient, _ ->
                        assertFalse(otherClient.models.resolveContext(enabled, "vip").supportsOfficeInput)
                    }
                }
                prefs.authUserId = 8L
                assertFalse(client.models.resolveContext(enabled, "vip").supportsOfficeInput)
            }
            server.withClient(storage) { client, _ ->
                assertTrue(client.models.cachedGroupModels("vip").single().supportsOfficeInput)
                server.capabilities = """"tools":true"""
                assertFalse(client.models.refreshGroupModels("vip").single().supportsOfficeInput)
            }
        }
    }

    @Test fun onlyExplicitEffortIsSentInTheSelectedProtocol() = runBlocking {
        ChatServer().use { server ->
            server.withClient { client, prefs ->
                val model = client.models.refreshGroupModels("vip").single()
                assertEquals("low", model.defaultReasoningLevel)
                assertNull(model.selectedReasoningLevel)

                for (api in listOf(InferenceApi.Completions, InferenceApi.Responses)) {
                    prefs.setModelInferenceApi("vip", MODEL, api)
                    assertNoEffort(server.send(client, api))
                    prefs.setReasoningLevel("vip", MODEL, "high")
                    val body = server.send(client, api)
                    when (api) {
                        InferenceApi.Completions -> {
                            assertEquals(JsonPrimitive("high"), body["reasoning_effort"])
                            assertFalse("reasoning" in body)
                        }
                        InferenceApi.Responses -> {
                            assertEquals(JsonPrimitive("high"), body.getValue("reasoning").jsonObject["effort"])
                            assertFalse("reasoning_effort" in body)
                        }
                    }
                    prefs.setReasoningLevel("vip", MODEL, null)
                    assertNoEffort(server.send(client, api))
                }
            }
        }
    }

    @Test fun catalogRefreshInvalidatesRemovedEffortAndDisabledReasoning() = runBlocking {
        ChatServer().use { server ->
            server.withClient { client, prefs ->
                prefs.setReasoningLevel("vip", MODEL, "high")
                assertEquals("high", client.models.refreshGroupModels("vip").single().selectedReasoningLevel)
                server.capabilities = """ "reasoning":true,"reasoningLevels":["low"],"defaultReasoningLevel":"low" """
                val reduced = client.models.refreshGroupModels("vip").single()
                assertEquals(listOf("low"), reduced.reasoningLevels)
                assertNull(reduced.selectedReasoningLevel)
                prefs.setModelInferenceApi("vip", MODEL, InferenceApi.Completions)
                assertNoEffort(server.send(client, InferenceApi.Completions))

                prefs.setReasoningLevel("vip", MODEL, "low")
                assertEquals(JsonPrimitive("low"), server.send(client, InferenceApi.Completions)["reasoning_effort"])
                server.capabilities = """ "reasoning":false,"reasoningLevels":["low","high"] """
                val disabled = client.models.refreshGroupModels("vip").single()
                assertFalse(disabled.reasoning)
                assertNull(disabled.selectedReasoningLevel)
                prefs.setModelInferenceApi("vip", MODEL, InferenceApi.Responses)
                assertNoEffort(server.send(client, InferenceApi.Responses))
            }
        }
    }

    @Test fun explicitToolsFalseOmitsWorkspaceAndImageToolsAcrossProtocols() = runBlocking {
        val repository = InMemoryLocalWorkspaceRepository()
        val project = repository.createProject("demo", WorkspaceTemplate.Html)
        val executor = LocalWorkspaceToolExecutor(repository, project.id, allowWrites = false, webSearch = { error("Unexpected lookup") })
        ChatServer().use { server ->
            server.withClient { client, prefs ->
                for (api in listOf(InferenceApi.Completions, InferenceApi.Responses)) {
                    prefs.setModelInferenceApi("vip", MODEL, api)
                    server.capabilities = """ "tools":true """
                    assertEquals(true, client.models.refreshGroupModels("vip").single().tools)
                    val enabled = server.send(client, api, executor = executor)
                    val names = enabled.getValue("tools").jsonArray.map { tool ->
                        val definition = when (api) {
                            InferenceApi.Completions -> tool.jsonObject.getValue("function").jsonObject
                            InferenceApi.Responses -> tool.jsonObject
                        }
                        definition.getValue("name").jsonPrimitive.content
                    }
                    assertTrue("workspace_list_files" in names)
                    assertTrue("web_search" in names)
                    assertTrue("generate_image" in names)
                    assertEquals(JsonPrimitive("auto"), enabled["tool_choice"])

                    server.capabilities = """ "tools":false """
                    assertEquals(false, client.models.refreshGroupModels("vip").single().tools)
                    val disabled = server.send(client, api, executor = executor)
                    assertFalse("tools" in disabled, "$api sent tool definitions")
                    assertFalse("tool_choice" in disabled, "$api sent tool_choice")
                }
            }
        }
    }

    @Test fun effortSurvivesRestartAndIsScopedByServiceAccountAndGroup() = runBlocking {
        val storage = MapSettings()
        suspend fun checkScope(server: ChatServer, account: Long, group: String, level: String, restored: Boolean = false) {
            server.withClient(storage, account) { client, prefs ->
                val model = client.models.refreshGroupModels(group).single()
                assertEquals(listOf("low", "high"), model.reasoningLevels)
                prefs.setModelInferenceApi(group, MODEL, InferenceApi.Responses)
                if (restored) {
                    assertEquals(level, model.selectedReasoningLevel)
                } else {
                    assertNull(model.selectedReasoningLevel, "account=$account group=$group")
                    assertNoEffort(server.send(client, InferenceApi.Responses, group))
                    prefs.setReasoningLevel(group, MODEL, level)
                }
                val body = server.send(client, InferenceApi.Responses, group)
                assertEquals(JsonPrimitive(level), body.getValue("reasoning").jsonObject["effort"])
            }
        }
        ChatServer().use { first ->
            ChatServer().use { second ->
                checkScope(first, 7, "vip", "high")
                checkScope(first, 7, "other", "low")
                checkScope(first, 8, "vip", "low")
                checkScope(second, 7, "vip", "low")
                checkScope(first, 7, "vip", "high", restored = true)
            }
        }
    }

    private fun assertNoEffort(body: JsonObject) {
        assertFalse("reasoning_effort" in body, body.toString())
        assertFalse("reasoning" in body, body.toString())
    }

    private class ChatServer : Closeable {
        private val http = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        private val requests = ConcurrentLinkedQueue<Pair<String, String>>()
        @Volatile var capabilities = """ "reasoning":true,"reasoningLevels":["low","high"],"defaultReasoningLevel":"low" """

        init {
            http.createContext("/") { request ->
                val path = request.requestURI.path
                val raw = request.requestBody.bufferedReader(Charsets.UTF_8).use { it.readText() }
                val response = when {
                    request.requestMethod == "GET" && path == "/api/user/models" -> {
                        request.responseHeaders.add("Content-Type", "application/json")
                        """{"success":true,"data":[{"id":"$MODEL","context_window":32768,$capabilities}]}"""
                    }
                    request.requestMethod == "POST" && path in listOf("/v1/responses", "/v1/chat/completions") -> {
                        requests.add(path to raw)
                        request.responseHeaders.add("Content-Type", "text/event-stream")
                        if (path == "/v1/responses") {
                            """data: {"type":"response.completed","response":{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"ok"}]}]}}""" + "\n\n"
                        } else {
                            """data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}""" + "\n\ndata: [DONE]\n\n"
                        }
                    }
                    else -> {
                        request.sendResponseHeaders(404, -1)
                        request.close()
                        return@createContext
                    }
                }
                val bytes = response.toByteArray()
                request.sendResponseHeaders(200, bytes.size.toLong())
                request.responseBody.use { it.write(bytes) }
            }
            http.start()
        }

        suspend fun withClient(
            storage: MapSettings = MapSettings(),
            account: Long = 7L,
            block: suspend (Agent567Client, AppPreferences) -> Unit,
        ) {
            val prefs = AppPreferences(storage).apply {
                setServerUrl("http://127.0.0.1:${http.address.port}")
                authUserId = account
            }
            val client = Agent567Client.create(
                Agent567Config(prefs.serverUrl.value),
                InMemoryTokenStore("sk-test", "sk-test"),
                preferences = prefs,
            )
            try {
                block(client, prefs)
            } finally {
                client.close()
            }
        }

        suspend fun send(
            client: Agent567Client,
            api: InferenceApi,
            group: String = "vip",
            executor: ChatToolExecutor? = null,
        ): JsonObject {
            val events = client.chat.stream(
                MODEL, listOf(ChatMessage(ChatRole.User, "hi")), groupName = group,
                imageGenModel = if (executor != null) "image-test" else null,
                toolExecutor = executor,
            ).toList()
            assertTrue(events.none { it is ChatStreamEvent.Error }, events.toString())
            assertTrue(events.any { it is ChatStreamEvent.Done }, events.toString())
            assertEquals(1, requests.size)
            val (path, raw) = requests.remove()
            assertEquals(if (api == InferenceApi.Responses) "/v1/responses" else "/v1/chat/completions", path)
            val body = Agent567Json.parseToJsonElement(raw).jsonObject
            assertEquals(JsonPrimitive(MODEL), body["model"])
            return body
        }

        override fun close() = http.stop(0)
    }

    private companion object {
        const val MODEL = "fixture-chat"
    }
}
