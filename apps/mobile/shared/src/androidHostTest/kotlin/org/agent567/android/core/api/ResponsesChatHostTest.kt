package org.agent567.android.core.api

import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.util.concurrent.atomic.AtomicInteger
import com.russhwolf.settings.MapSettings
import org.agent567.android.app.AppPreferences
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.flow.toList
import org.agent567.android.core.auth.InMemoryTokenStore
import org.agent567.android.core.chat.ChatToolExecutor
import org.agent567.android.core.chat.ToolExecutionResult
import org.agent567.android.domain.workspace.InMemoryLocalWorkspaceRepository
import org.agent567.android.domain.workspace.LocalWorkspaceToolExecutor
import org.agent567.android.domain.workspace.WorkspaceTemplate
import org.agent567.android.core.model.*
import org.agent567.android.core.Agent567Config
import org.agent567.android.core.Agent567Client
import kotlin.test.*

class ResponsesChatHostTest {
    @Test fun toolBudgetCountsBatchesAndAllowsFinalTextAcrossProtocols() = runBlocking {
        val requestIndex = AtomicInteger()
        val requestedRounds = AtomicInteger()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { request ->
            request.requestBody.close()
            val round = requestIndex.incrementAndGet()
            val responses = request.requestURI.path == "/v1/responses"
            val tools = round <= requestedRounds.get()
            val calls = (0..1).joinToString(",") { n ->
                if (responses) """{"type":"function_call","id":"fc-$round-$n","call_id":"c-$round-$n","name":"workspace_list_files","arguments":"{}"}"""
                else """{"index":$n,"type":"function","id":"c-$round-$n","function":{"name":"workspace_list_files","arguments":"{}"}}"""
            }
            val body = when {
                responses && tools -> """data: {"type":"response.completed","response":{"status":"completed","output":[$calls]}}"""
                responses -> """data: {"type":"response.completed","response":{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"done"}]}]}}"""
                tools -> """data: {"choices":[{"delta":{"tool_calls":[$calls]},"finish_reason":"tool_calls"}]}"""
                else -> """data: {"choices":[{"delta":{"content":"done"},"finish_reason":"stop"}]}"""
            }
            val bytes = (body + "\n\n" + if (responses) "" else "data: [DONE]\n\n").toByteArray()
            request.responseHeaders.add("Content-Type", "text/event-stream")
            request.sendResponseHeaders(200, bytes.size.toLong())
            request.responseBody.use { it.write(bytes) }
        }
        server.start()
        val prefs = AppPreferences(MapSettings()).apply {
            setServerUrl("http://127.0.0.1:${server.address.port}")
            setModelInferenceApi(null, "test-model", org.agent567.android.core.chat.InferenceApi.Completions)
        }
        val client = Agent567Client.create(Agent567Config(prefs.serverUrl.value), InMemoryTokenStore("sk-test", "sk-test"), preferences = prefs)
        val repository = InMemoryLocalWorkspaceRepository()
        val project = repository.createProject("demo", WorkspaceTemplate.Html)
        val tools = LocalWorkspaceToolExecutor(repository, project.id, false)
        suspend fun checkRun(model: String, rounds: Int, limit: Int?) {
            prefs.setToolRoundLimit(limit)
            requestIndex.set(0)
            requestedRounds.set(rounds)
            val events = client.chat.stream(model, listOf(ChatMessage(ChatRole.User, "files")), toolExecutor = tools).toList()
            val permitted = minOf(limit ?: rounds, rounds)
            assertTrue(events.none { it is ChatStreamEvent.Error }, events.toString())
            assertEquals(permitted + 1, requestIndex.get())
            val activity = events.filterIsInstance<ChatStreamEvent.Tool>()
            assertEquals(permitted * 2, activity.count { it.phase == "completed" })
            assertEquals(activity.filter { it.phase == "completed" }.map { it.toolCallId }, activity.filter { it.phase == "call" }.map { it.toolCallId })
            if (permitted < rounds) {
                val paused = assertIs<ChatStreamEvent.State>(events.last())
                assertEquals("aborted", paused.value)
                assertEquals("local_tool_round_limit", paused.detailCode)
            } else {
                assertTrue(events.any { it is ChatStreamEvent.Delta && it.text == "done" })
                assertIs<ChatStreamEvent.Done>(events.last())
            }
        }
        try {
            for (model in listOf("gpt-5-codex", "test-model")) {
                checkRun(model, 10, null)
                checkRun(model, 3, 2)
                checkRun(model, 2, 2)
            }
        } finally {
            client.close()
            server.stop(0)
        }
    }

    @Test fun codexUsesResponsesAndReadsTextAndUsage() = runBlocking {
        val paths = mutableListOf<String>()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { request ->
            paths += request.requestURI.path
            request.requestBody.close()
            val body = if (request.requestURI.path == "/v1/responses") """
                data: {"type":"response.output_text.delta","output_index":0,"content_index":0,"delta":"hello"}

                data: {"type":"response.completed","response":{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"hello"}]}],"usage":{"input_tokens":11,"output_tokens":3,"total_tokens":14}}}

            """.trimIndent() + "\n\n" else "{}"
            val bytes = body.toByteArray()
            request.responseHeaders.add("Content-Type", "text/event-stream")
            request.sendResponseHeaders(if (request.requestURI.path == "/v1/responses") 200 else 404, bytes.size.toLong())
            request.responseBody.use { it.write(bytes) }
        }
        server.start()
        val client = Agent567Client.create(Agent567Config(serverUrl = "http://127.0.0.1:${server.address.port}"), InMemoryTokenStore("sk-test", "sk-test"))
        try {
            val events = client.chat.stream("gpt-5.3-codex", listOf(ChatMessage(ChatRole.User, listOf(ChatContentPart.Text("hi"))))).toList()
            assertEquals(listOf("/v1/responses"), paths)
            assertEquals("hello", events.filterIsInstance<ChatStreamEvent.Delta>().joinToString("") { it.text })
            assertTrue(events.none { it is ChatStreamEvent.Error }, events.toString())
            assertTrue(events.any { it is ChatStreamEvent.Finished && it.usage?.totalTokens == 14 })
        } finally { client.close(); server.stop(0) }
    }

    @Test fun userSwitchesProtocolRestartsAndRestoresAutoWithoutChangingOtherModels() = runBlocking {
        val paths = mutableListOf<String>()
        val bodies = mutableListOf<kotlinx.serialization.json.JsonObject>()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { request ->
            paths += request.requestURI.path
            bodies += org.agent567.android.core.net.Agent567Json.parseToJsonElement(request.requestBody.readBytes().toString(Charsets.UTF_8)) as kotlinx.serialization.json.JsonObject
            val body = if (request.requestURI.path == "/v1/responses")
                """data: {"type":"response.completed","response":{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"ok"}]}]}}""" + "\n\n"
            else """data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}""" + "\n\ndata: [DONE]\n\n"
            val bytes = body.toByteArray(); request.responseHeaders.add("Content-Type", "text/event-stream")
            request.sendResponseHeaders(200, bytes.size.toLong()); request.responseBody.use { it.write(bytes) }
        }
        server.start()
        val storage = com.russhwolf.settings.MapSettings()
        var prefs = org.agent567.android.app.AppPreferences(storage).apply { setServerUrl("http://127.0.0.1:${server.address.port}") }
        fun client() = Agent567Client.create(Agent567Config(prefs.serverUrl.value), InMemoryTokenStore("sk-test", "sk-test"), preferences = prefs)
        var api = client()
        suspend fun send(model: String) {
            val events = api.chat.stream(model, listOf(ChatMessage(ChatRole.User, listOf(ChatContentPart.Text("hi"), ChatContentPart.Image("image/png", "eA==")))), imageGenModel = "image-test").toList()
            assertTrue(events.any { it is ChatStreamEvent.Done }, events.toString())
            assertTrue(events.none { it is ChatStreamEvent.Error }, events.toString())
        }
        try {
            send("gpt-5-codex")
            prefs.setModelInferenceApi(null, "gpt-5-codex", org.agent567.android.core.chat.InferenceApi.Completions)
            send("gpt-5-codex")
            api.close(); prefs = org.agent567.android.app.AppPreferences(storage); api = client()
            send("gpt-5-codex")
            prefs.setModelInferenceApi(null, "gpt-5-codex", null)
            send("gpt-5-codex"); send("gemini-test")
            assertEquals(listOf("/v1/responses", "/v1/chat/completions", "/v1/chat/completions", "/v1/responses", "/v1/responses"), paths)
            assertEquals(kotlinx.serialization.json.JsonPrimitive(false), bodies.first()["store"])
            assertFalse(bodies.first().containsKey("messages"))
            assertTrue(bodies.first().getValue("input").toString().contains("input_image"))
            assertTrue(bodies.first().getValue("tools").toString().contains("generate_image"))
            assertFalse(bodies.first().getValue("tools").toString().contains("\"function\":"))
        } finally { api.close(); server.stop(0) }
    }

    @Test fun unsupportedProtocolAndMissingTerminalDoNotFallBackOrExecuteTools() = runBlocking {
        val paths = mutableListOf<String>(); var status = 400
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { request ->
            paths += request.requestURI.path; request.requestBody.close()
            val body = if (status == 400) """{"error":{"message":"unsupported protocol"}}""" else
                """data: {"type":"response.output_item.done","output_index":0,"item":{"type":"function_call","call_id":"c","name":"generate_image","arguments":"{}"}}""" + "\n\n"
            val bytes = body.toByteArray(); request.responseHeaders.add("Content-Type", "text/event-stream")
            request.sendResponseHeaders(status, bytes.size.toLong()); request.responseBody.use { it.write(bytes) }
        }
        server.start()
        val client = Agent567Client.create(Agent567Config("http://127.0.0.1:${server.address.port}"), InMemoryTokenStore("sk-test", "sk-test"))
        try {
            repeat(2) {
                val events = client.chat.stream("gpt-codex", listOf(ChatMessage(ChatRole.User, "hi"))).toList()
                assertTrue(events.any { it is ChatStreamEvent.Error })
                assertTrue(events.none { it is ChatStreamEvent.Done || it is ChatStreamEvent.Tool })
                status = 200
            }
            assertEquals(listOf("/v1/responses", "/v1/responses"), paths)
        } finally { client.close(); server.stop(0) }
    }

    @Test fun responsesProtocolRunsScopedWorkspaceToolsAndReturnsFunctionOutput() = runBlocking {
        val paths = mutableListOf<String>()
        val bodies = mutableListOf<kotlinx.serialization.json.JsonObject>()
        var requestCount = 0
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { request ->
            paths += request.requestURI.path
            bodies += org.agent567.android.core.net.Agent567Json.parseToJsonElement(request.requestBody.readBytes().toString(Charsets.UTF_8)) as kotlinx.serialization.json.JsonObject
            requestCount += 1
            val body = if (requestCount == 1) {
                """data: {"type":"response.completed","response":{"status":"completed","output":[{"type":"function_call","call_id":"call-files","name":"workspace_list_files","arguments":"{}"}]}}""" + "\n\n"
            } else {
                """data: {"type":"response.completed","response":{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"已读取项目文件"}]}]}}""" + "\n\n"
            }
            val bytes = body.toByteArray()
            request.responseHeaders.add("Content-Type", "text/event-stream")
            request.sendResponseHeaders(200, bytes.size.toLong())
            request.responseBody.use { it.write(bytes) }
        }
        server.start()
        val repository = InMemoryLocalWorkspaceRepository()
        val project = repository.createProject("demo", WorkspaceTemplate.Html)
        val executor: ChatToolExecutor = LocalWorkspaceToolExecutor(repository, project.id, allowWrites = false)
        val client = Agent567Client.create(
            Agent567Config("http://127.0.0.1:${server.address.port}"),
            InMemoryTokenStore("sk-test", "sk-test"),
        )
        try {
            val events = client.chat.stream(
                "gpt-5-codex",
                listOf(ChatMessage(ChatRole.User, "列出项目文件")),
                toolExecutor = executor,
            ).toList()
            assertEquals(listOf("/v1/responses", "/v1/responses"), paths)
            assertTrue(events.any { it is ChatStreamEvent.Tool && it.toolName == "workspace_list_files" && it.phase == "completed" })
            assertTrue(events.any { it is ChatStreamEvent.Delta && it.text.contains("已读取项目文件") })
            assertTrue(events.none { it is ChatStreamEvent.Error }, events.toString())
            assertTrue(events.any { it is ChatStreamEvent.Done })
            assertTrue(bodies[0]["tools"].toString().contains("workspace_list_files"))
            assertTrue(bodies[1]["input"].toString().contains("function_call_output"))
            assertTrue(bodies[1]["input"].toString().contains("index.html"))
        } finally {
            client.close()
            server.stop(0)
        }
    }
}
