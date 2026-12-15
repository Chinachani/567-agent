package org.agent567.android.core.api

import com.russhwolf.settings.MapSettings
import com.sun.net.httpserver.HttpServer
import io.ktor.client.HttpClient
import io.ktor.client.engine.okhttp.OkHttp
import java.net.InetSocketAddress
import java.net.SocketTimeoutException
import java.util.concurrent.ConcurrentLinkedQueue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.agent567.android.app.AppPreferences
import org.agent567.android.core.Agent567Client
import org.agent567.android.core.Agent567Config
import org.agent567.android.core.auth.InMemoryTokenStore
import org.agent567.android.core.chat.InferenceApi
import org.agent567.android.core.model.ChatMessage
import org.agent567.android.core.model.ChatRole
import org.agent567.android.core.model.ChatStreamEvent
import org.agent567.android.domain.ability.MobileAbilityTools
import org.agent567.android.domain.ability.TestAbilitySource
import org.agent567.android.domain.workspace.InMemoryLocalWorkspaceRepository
import org.agent567.android.domain.workspace.LocalWorkspaceToolExecutor
import org.agent567.android.domain.workspace.WorkspaceTemplate
import kotlin.test.*

class MobileWebSearchHostTest {
    private class Fixture {
        val requests = ConcurrentLinkedQueue<Request>()
        var enabled = true
        var bing = """<li class="b_algo"><a href="https://example.org/guide"><h2>教程</h2></a></li>"""
        var instant = """{"AbstractText":"摘要","AbstractURL":"https://example.org/answer"}"""
        var status = 200
        var onRequest: (Request) -> Unit = {}

        val search = MobileWebSearch(HttpClient(OkHttp) {
            followRedirects = false
            engine {
                addInterceptor { chain ->
                    val request = chain.request()
                    requests.add(request)
                    onRequest(request)
                    val primary = request.url.host == "cn.bing.com"
                    val media = if (primary) "text/html; charset=utf-8" else "application/json"
                    Response.Builder().request(request).protocol(Protocol.HTTP_1_1)
                        .code(if (primary) status else 200).message("fixture")
                        .header("Content-Type", media)
                        .apply { if (primary && status == 302) header("Location", "https://redirect.invalid/") }
                        .body((if (primary) bing else instant).toResponseBody(media.toMediaType())).build()
                }
            }
        })

        suspend fun query(text: String = "示例") = search.search(text) { enabled }
    }

    private fun withSearch(test: suspend Fixture.() -> Unit) = runBlocking {
        val fixture = Fixture()
        try {
            withTimeout(15_000) { fixture.test() }
            for (request in fixture.requests) {
                assertEquals("GET", request.method)
                assertNull(request.body)
                assertTrue(request.url.isHttps)
                assertTrue(request.headers.names().none {
                    it.equals("Authorization", true) || it.equals("Cookie", true) || it.startsWith("X-", true)
                })
            }
        } finally {
            fixture.search.close()
        }
    }

    @Test fun chineseResultsAreDecodedValidatedAndReturnedWithoutContactingAnotherService() = withSearch {
        bing = """
            <ol id="b_results">
              <li class="b_algo"><a href="https://example.org/a"><h2><strong>中文</strong> &amp; Kotlin</h2></a>
                <div class="b_caption"><p>示例 <em>指南</em></p></div></li>
              <li class="b_algo"><h2><a href="https://example.org/b">第二条</a></h2><p>摘要</p></li>
              <li class="b_algo"><h2><a href="https://example.org/a">重复</a></h2></li>
              <li class="b_algo"><h2><a href="file:///local">无效</a></h2></li>
              <li class="b_algo"><h2><a href="https://user@example.org/">无效</a></h2></li>
            </ol>
        """
        val text = "中文 C++ & 语言=Kotlin #教程"
        val response = Json.parseToJsonElement(query(" $text ")).jsonObject
        val url = requests.single().url
        assertEquals("https://cn.bing.com/search", url.newBuilder().query(null).build().toString())
        assertEquals(setOf("q"), url.queryParameterNames)
        assertEquals(listOf(text), url.queryParameterValues("q"))
        assertEquals(JsonPrimitive(text), response["query"])
        assertEquals(JsonPrimitive("Bing"), response["source"])
        val hits = response.getValue("results").jsonArray
        assertEquals(listOf("https://example.org/a", "https://example.org/b"), hits.map { it.jsonObject.getValue("url").jsonPrimitive.content })
        assertEquals(JsonPrimitive("中文 & Kotlin"), hits.first().jsonObject["title"])
        assertEquals(JsonPrimitive("示例 指南"), hits.first().jsonObject["snippet"])
        assertEquals(JsonPrimitive("摘要"), hits.last().jsonObject["snippet"])
    }

    @Test fun timeoutFallsBackOnceAndRetainsSummaryAndNestedTopics() = withSearch {
        onRequest = { if (it.url.host == "cn.bing.com") throw SocketTimeoutException("Connect timeout") }
        instant = """
            {"Heading":"概述","AbstractText":"摘要","AbstractURL":"https://example.org/intro",
             "Results":[{"Text":"结果","FirstURL":"https://example.org/result"}],
             "RelatedTopics":[{"Topics":[{"Text":"相关","FirstURL":"https://example.org/topic"}]}]}
        """
        val response = Json.parseToJsonElement(query()).jsonObject
        assertEquals(listOf("cn.bing.com", "api.duckduckgo.com"), requests.map { it.url.host })
        assertEquals(listOf("示例"), requests.last().url.queryParameterValues("q"))
        assertEquals(JsonPrimitive("DuckDuckGo Instant Answer"), response["source"])
        assertEquals(listOf("摘要", "结果", "相关"), response.getValue("results").jsonArray.map {
            it.jsonObject.getValue("snippet").jsonPrimitive.content
        })
    }

    @Test fun phoneChatSendsResultsBackToTheModelWithAndWithoutAProject() = withSearch {
        val bodies = ConcurrentLinkedQueue<JsonObject>()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { request ->
            if (request.requestMethod != "POST" || request.requestURI.path !in listOf("/v1/responses", "/v1/chat/completions")) {
                request.sendResponseHeaders(404, -1)
                request.close()
                return@createContext
            }
            val raw = request.requestBody.bufferedReader().use { it.readText() }
            bodies.add(Json.parseToJsonElement(raw).jsonObject)
            val responses = request.requestURI.path == "/v1/responses"
            val needsSearch = bodies.size == 1
            val args = JsonPrimitive("""{"query":"示例"}""")
            val event = when {
                responses && needsSearch ->
                    """{"type":"response.completed","response":{"status":"completed","output":[{"type":"function_call","call_id":"s1","name":"web_search","arguments":$args}]}}"""
                responses ->
                    """{"type":"response.completed","response":{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"已检索"}]}]}}"""
                needsSearch ->
                    """{"choices":[{"delta":{"tool_calls":[{"index":0,"type":"function","id":"s1","function":{"name":"web_search","arguments":$args}}]},"finish_reason":"tool_calls"}]}"""
                else -> """{"choices":[{"delta":{"content":"已检索"},"finish_reason":"stop"}]}"""
            }
            val bytes = ("data: $event\n\n" + if (responses) "" else "data: [DONE]\n\n").toByteArray()
            request.responseHeaders.add("Content-Type", "text/event-stream")
            request.sendResponseHeaders(200, bytes.size.toLong())
            request.responseBody.use { it.write(bytes) }
        }
        server.start()
        val prefs = AppPreferences(MapSettings()).apply { setServerUrl("http://127.0.0.1:${server.address.port}") }
        val client = Agent567Client.create(Agent567Config(prefs.serverUrl.value), InMemoryTokenStore("sk-test", "sk-test"), preferences = prefs)
        try {
            val repository = InMemoryLocalWorkspaceRepository()
            val project = repository.createProject("网页", WorkspaceTemplate.Html)
            val registry = prefs.mobileAbilities(TestAbilitySource())
            for (api in listOf(InferenceApi.Completions, InferenceApi.Responses)) {
                prefs.setModelInferenceApi(null, "fixture", api)
                for (projectId in listOf(null, project.id)) {
                    bodies.clear()
                    val workspace = LocalWorkspaceToolExecutor(repository, projectId, false, webSearch = { query(it) })
                    val tools = MobileAbilityTools(workspace, registry, registry.accountKey(), { true }, { error("Unexpected MCP") })
                    val events = client.chat.stream("fixture", listOf(ChatMessage(ChatRole.User, "请联网搜索示例")), toolExecutor = tools).toList()
                    assertIs<ChatStreamEvent.Done>(events.last(), events.toString())
                    assertEquals(2, bodies.size)
                    assertContains(bodies.first()["tools"].toString(), "web_search")
                    val result = events.filterIsInstance<ChatStreamEvent.Tool>().single { it.phase == "completed" }
                    assertEquals("web_search", result.toolName)
                    assertContains(result.result.orEmpty(), "https://example.org/guide")
                    val responses = api == InferenceApi.Responses
                    val input = bodies.last().getValue(if (responses) "input" else "messages").jsonArray
                    val reply = input.single { it.jsonObject[if (responses) "call_id" else "tool_call_id"] == JsonPrimitive("s1") &&
                        (!responses || it.jsonObject["type"] == JsonPrimitive("function_call_output")) }
                    assertContains(reply.toString(), "https://example.org/guide")
                    assertTrue(events.any { it is ChatStreamEvent.Delta && it.text == "已检索" })
                }
            }
        } finally {
            client.close()
            server.stop(0)
        }
    }

    @Test fun redirectsChallengesEmptyPagesAndOversizedResponsesUseTheFallback() = withSearch {
        for ((code, body) in listOf(
            302 to "", 429 to "", 200 to "<title>请验证</title>",
            200 to """<li class="b_no">无结果</li>""",
            200 to """<li class="b_algo"><h2>无链接</h2></li>""",
            200 to (bing + "x".repeat(768 * 1024)),
        )) {
            requests.clear()
            status = code
            bing = body
            assertContains(query(), "https://example.org/answer")
            assertEquals(listOf("cn.bing.com", "api.duckduckgo.com"), requests.map { it.url.host })
        }
    }

    @Test fun distinguishesNoMatchesFromNetworkFailureWithoutEchoingTransportErrors() = withSearch {
        instant = """{"RelatedTopics":[]}"""
        bing = """<li class="b_no">无结果</li>"""
        assertContains(query(), "没有找到")
        status = 503
        assertContains(query(), "暂不可用")
        onRequest = { throw SocketTimeoutException("Error connecting to ${it.url}") }
        val message = query("private-query")
        assertContains(message, "暂不可用")
        assertFalse("private-query" in message)
    }

    @Test fun permissionIsCheckedBeforeSendingBeforeFallbackAndBeforeReturningResults() = withSearch {
        enabled = false
        assertContains(query(), "已关闭")
        assertTrue(requests.isEmpty())
        onRequest = { enabled = false }
        for (code in listOf(200, 503)) {
            enabled = true
            requests.clear()
            status = code
            val message = query()
            assertContains(message, "已关闭")
            assertFalse("example.org" in message)
            assertEquals("cn.bing.com", requests.single().url.host)
        }
    }

    @Test fun cancellingAnActiveLookupPreventsFallback() = withSearch {
        coroutineScope {
            val started = CompletableDeferred<Unit>()
            val release = java.util.concurrent.CountDownLatch(1)
            onRequest = {
                started.complete(Unit)
                release.await(5, java.util.concurrent.TimeUnit.SECONDS)
            }
            val pending = launch { query() }
            started.await()
            pending.cancel()
            release.countDown()
            pending.join()
            assertTrue(pending.isCancelled)
            assertEquals("cn.bing.com", requests.single().url.host)
        }
    }
}
