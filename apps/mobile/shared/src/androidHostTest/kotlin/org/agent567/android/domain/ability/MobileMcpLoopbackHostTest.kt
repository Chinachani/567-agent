package org.agent567.android.domain.ability

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import io.ktor.client.HttpClient
import io.ktor.client.engine.okhttp.OkHttp
import java.io.IOException
import java.net.InetSocketAddress
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import kotlin.test.*

class MobileMcpLoopbackHostTest {
    private data class Request(
        val verb: String,
        val headers: Map<String, String>,
        val body: JsonObject,
    )

    private class Loopback(
        private val eventStream: Boolean,
        private val version: String = "2025-03-26",
        private val responseId: Int = 2,
    ) {
        private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val endpoint = "http://127.0.0.1:${server.address.port}/mcp"
        val requests = CopyOnWriteArrayList<Request>()
        val source = HttpMobileAbilitySource()
        var result = """{"content":[{"type":"text","text":"第一次"},{"type":"text","text":"第二次"}]}"""

        fun start() {
            server.createContext("/mcp") { exchange ->
                exchange.use { respond(it) }
            }
            server.start()
        }

        fun close() {
            source.close()
            server.stop(0)
        }

        private fun respond(exchange: HttpExchange) {
            val body = Json.parseToJsonElement(exchange.requestBody.readBytes().decodeToString()).jsonObject
            val headers = exchange.requestHeaders.entries.associate { it.key.lowercase() to it.value.joinToString() }
            requests += Request(exchange.requestMethod, headers, body)
            val method = body.text("method")
            if (method == "notifications/initialized") {
                exchange.sendResponseHeaders(202, -1)
                return
            }
            val id = if (method == "initialize") 1 else responseId
            val value = when (method) {
                "initialize" -> {
                    exchange.responseHeaders.add("Mcp-Session-Id", "test-session")
                    """{"protocolVersion":"$version","capabilities":{"tools":{}},"serverInfo":{"name":"local","version":"1"}}"""
                }
                "tools/list" -> """{"tools":[{"name":"lookup","description":"查询","inputSchema":{"type":"object","properties":{"limit":{"type":"integer"}}}}]}"""
                "tools/call" -> result
                else -> {
                    exchange.sendResponseHeaders(400, -1)
                    return
                }
            }
            val payload = if (eventStream) {
                exchange.responseHeaders.add("Content-Type", "text/event-stream; charset=utf-8")
                listOf(
                    ": keep-alive",
                    "data:",
                    "",
                    """data: {"jsonrpc":"2.0","method":"notifications/message","params":{}}""",
                    "",
                    """data: {"jsonrpc":"2.0","id":99,"result":{}}""",
                    "",
                    "event: message",
                    """data: {"jsonrpc":"2.0","id":$id,""",
                    """data: "result":$value}""",
                    "", "",
                ).joinToString("\r\n")
            } else {
                exchange.responseHeaders.add("Content-Type", "application/json; charset=utf-8")
                """{"jsonrpc":"2.0","id":$id,"result":$value}"""
            }
            val bytes = payload.encodeToByteArray()
            exchange.sendResponseHeaders(200, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
    }

    private fun withServer(server: Loopback, test: suspend Loopback.() -> Unit) = runBlocking {
        try {
            server.start()
            withTimeout(15_000) { server.test() }
        } finally {
            server.close()
        }
    }

    private fun checkTransport(eventStream: Boolean) = withServer(Loopback(eventStream)) {
        val tool = source.tools(endpoint).single()
        assertEquals("lookup", tool.text("name"))
        assertEquals("查询", tool.text("description"))
        val properties = tool.getValue("inputSchema").jsonObject.getValue("properties").jsonObject
        assertEquals("integer", properties.getValue("limit").jsonObject.text("type"))
        val arguments = Json.parseToJsonElement("""{"query":"中文","limit":5,"nested":{"optional":[null,false]}}""").jsonObject
        assertEquals("MCP 工具结果\n第一次\n第二次", source.call(endpoint, "lookup", arguments))

        assertEquals(
            listOf("initialize", "notifications/initialized", "tools/list", "initialize", "notifications/initialized", "tools/call"),
            requests.map { it.body.text("method") },
        )
        for (request in requests) {
            assertEquals("POST", request.verb)
            assertEquals("2.0", request.body.text("jsonrpc"))
            assertContains(request.headers.getValue("accept"), "application/json")
            assertContains(request.headers.getValue("accept"), "text/event-stream")
            assertContains(request.headers.getValue("content-type"), "application/json")
            assertNull(request.headers["authorization"])
            assertNull(request.headers["cookie"])
            if (request.body.text("method") == "initialize") {
                assertNull(request.headers["mcp-session-id"])
                assertNull(request.headers["mcp-protocol-version"])
                assertEquals(JsonPrimitive(1), request.body["id"])
                val params = request.body.getValue("params").jsonObject
                assertEquals("2025-06-18", params.text("protocolVersion"))
                assertEquals("567-agent-android", params.getValue("clientInfo").jsonObject.text("name"))
            } else {
                assertEquals("test-session", request.headers["mcp-session-id"])
                assertEquals("2025-03-26", request.headers["mcp-protocol-version"])
                if (request.body.text("method") == "notifications/initialized") {
                    assertFalse("id" in request.body)
                } else {
                    assertEquals(JsonPrimitive(2), request.body["id"])
                }
            }
        }
        assertTrue(requests.dropLast(1).none { "arguments" in it.body.getValue("params").jsonObject })
        val sent = requests.last().body.getValue("params").jsonObject
        assertEquals("lookup", sent.text("name"))
        assertEquals(arguments, sent["arguments"])
    }

    @Test fun jsonNegotiatesSessionsAndSendsAnArgumentObject() = checkTransport(eventStream = false)

    @Test fun sseSkipsHeartbeatsAndUnrelatedEventsAndCombinesDataLines() = checkTransport(eventStream = true)

    @Test fun revokedApprovalDuringHandshakeStopsBeforeToolsCall() = withServer(Loopback(false)) {
        val response = source.call(endpoint, "lookup", buildJsonObject { put("text", "private") }) {
            requests.none { it.body.text("method") == "notifications/initialized" }
        }
        assertContains(response, "已取消")
        assertEquals(listOf("initialize", "notifications/initialized"), requests.map { it.body.text("method") })
        assertTrue(requests.none { "private" in it.body.toString() })
    }

    @Test fun unsupportedVersionStopsBeforeSendingTheInitializedNotification() =
        withServer(Loopback(false, version = "unsupported")) {
            assertFailsWith<IllegalStateException> { source.tools(endpoint) }
            assertEquals("initialize", requests.single().body.text("method"))
        }

    @Test fun mismatchedResponseCannotBeConsumedAsTheCurrentResult() = withServer(Loopback(false, responseId = 9)) {
        assertFailsWith<IllegalStateException> { source.call(endpoint, "lookup", buildJsonObject {}) }
        assertEquals(1, requests.count { it.body.text("method") == "tools/call" })
    }

    @Test fun structuredToolErrorsRemainVisible() = withServer(Loopback(true)) {
        result = """{"isError":true,"content":[],"structuredContent":{"reason":"invalid"}}"""
        assertEquals("MCP 工具返回错误\n{\"reason\":\"invalid\"}", source.call(endpoint, "lookup", buildJsonObject {}))
    }

    // Intercept before DNS or TLS. Never retain authenticated requests or print credentials on assertion failures.
    private class GitHubFixture {
        val token = "fixture-" + java.util.UUID.randomUUID()
        val methods = CopyOnWriteArrayList<String>()
        val params = CopyOnWriteArrayList<JsonObject>()
        val allowed = mutableSetOf<String>()
        var headersValid = true
        var redirect = false
        var failure: IOException? = null
        var eventStream = false
        var listing = """{"tools":[{"name":"get_me","inputSchema":{"type":"object"}}]}"""
        var nextListing = ""
        var result = """{"content":[{"type":"text","text":"正常结果"}]}"""
        val source = HttpMobileAbilitySource(HttpClient(OkHttp) {
            followRedirects = false
            engine {
                addInterceptor { chain -> respond(chain.request()) }
            }
        })

        private fun respond(request: okhttp3.Request): Response {
            val raw = Buffer().apply { request.body?.writeTo(this) }.readUtf8()
            val body = Json.parseToJsonElement(raw).jsonObject
            val method = body.text("method")
            methods += method
            val anonymous = request.url.toString() == "https://anonymous.invalid/mcp"
            val tools = request.header("X-MCP-Tools")?.split(",")?.toSet().orEmpty()
            if (!anonymous && allowed.isEmpty()) allowed.addAll(tools)
            val valid = if (anonymous) {
                request.header("Authorization") == null && request.header("X-MCP-Readonly") == null && tools.isEmpty()
            } else {
                request.url.toString() == "https://api.githubcopilot.com/mcp/" &&
                    request.headers.values("Authorization") == listOf("Bearer $token") &&
                    request.header("X-MCP-Readonly") == "true" && tools.isNotEmpty() && tools == allowed &&
                    request.headers.names().none { key ->
                        !key.equals("Authorization", ignoreCase = true) && request.headers.values(key).any { token in it }
                    }
            }
            val initial = method == "initialize"
            headersValid = headersValid && valid && request.method == "POST" && request.header("Cookie") == null &&
                request.header("Mcp-Session-Id") == (if (initial) null else "fixture-session") &&
                request.header("MCP-Protocol-Version") == (if (initial) null else "2025-11-25") && token !in raw
            val arguments = body.getValue("params").jsonObject
            if (token !in raw) params += arguments
            failure?.let { throw it }
            val response = Response.Builder().request(request).protocol(Protocol.HTTP_1_1).message("fixture")
            if (redirect) {
                return response.code(307).header("Location", "https://redirect.invalid/mcp")
                    .body("".toResponseBody()).build()
            }
            if (method == "notifications/initialized") return response.code(202).body("".toResponseBody()).build()
            val value = when (method) {
                "initialize" -> {
                    response.header("Mcp-Session-Id", "fixture-session")
                    """{"protocolVersion":"2025-11-25","capabilities":{"tools":{}},"serverInfo":{"name":"mock","version":"1"}}"""
                }
                "tools/list" -> if ("cursor" in arguments) nextListing else listing
                "tools/call" -> result
                else -> error("Unexpected method")
            }
            val message = """{"jsonrpc":"2.0","id":${body["id"]},"result":$value}"""
            val type = if (eventStream) "text/event-stream" else "application/json"
            val payload = if (eventStream) "data: $message\n\n" else message
            return response.code(200).header("Content-Type", type).body(payload.toResponseBody(type.toMediaType())).build()
        }
    }

    private fun withGitHub(test: suspend GitHubFixture.() -> Unit) = runBlocking {
        val fixture = GitHubFixture()
        try {
            withTimeout(15_000) { fixture.test() }
            assertTrue(fixture.headersValid)
        } finally {
            fixture.source.close()
        }
    }

    @Test fun githubFiltersBeforeApplyingLimitsAndKeepsAnonymousRequestsSeparate() = withGitHub {
        val extras = (1..55).joinToString(",") { """{"name":"unknown_$it"}""" }
        listing = """
            {"tools":[$extras,
                {"name":"create_issue","annotations":{"readOnlyHint":true},"inputSchema":{}},
                {"name":"get_commit","annotations":{"readOnlyHint":false},"inputSchema":{}},
                {"name":"issue_read","annotations":{"destructiveHint":true},"inputSchema":{}},
                {"name":"get_me","inputSchema":{"type":"object"}}
            ],"nextCursor":"page-two"}
        """.trimIndent()
        nextListing = """{"tools":[{"name":"get_file_contents","description":"读取","inputSchema":{"type":"object"}}]}"""
        val tools = source.githubTools(token) { true }
        assertEquals(listOf("get_me", "get_file_contents"), tools.map { it.text("name") })
        assertEquals("2025-11-25", params.first().text("protocolVersion"))
        assertEquals("page-two", params.last().text("cursor"))
        assertTrue(allowed.size in 1..48 && "create_issue" !in allowed && "issue_write" !in allowed)
        assertTrue(allowed.containsAll(listOf("get_me", "get_file_contents", "issue_read", "pull_request_read")))
        eventStream = true
        result = """{"content":[{"type":"resource","resource":{"text":"示例文件"}}]}"""
        val arguments = buildJsonObject { put("owner", "example"); put("repo", "demo"); put("path", "README.md") }
        assertEquals("MCP 工具结果\n示例文件", source.githubCall(token, "get_file_contents", arguments) { true })
        assertEquals(arguments, params.last()["arguments"])
        assertEquals("get_file_contents", params.last().text("name"))
        result = """{"content":[{"type":"text","text":"匿名结果"}]}"""
        assertEquals("MCP 工具结果\n匿名结果", source.call("https://anonymous.invalid/mcp", "lookup", buildJsonObject {}))
        assertEquals(
            listOf(
                "initialize", "notifications/initialized", "tools/list", "tools/list",
                "initialize", "notifications/initialized", "tools/call",
                "initialize", "notifications/initialized", "tools/call",
            ),
            methods.toList(),
        )
    }

    @Test fun githubRejectsUnknownToolsMalformedTokensAndCredentialArgumentsBeforeHandshake() = withGitHub {
        for (name in listOf("issue_write", "create_pull_request", "unknown_read", "GET_ME")) {
            assertFailsWith<IllegalArgumentException> { source.githubCall(token, name, buildJsonObject {}) { true } }
        }
        for (invalid in listOf("", " ", "first\r\nsecond", "Bearer $token")) {
            val error = assertFailsWith<IllegalArgumentException> { source.githubTools(invalid) { true } }
            assertTrue(token !in error.toString())
        }
        assertFailsWith<IllegalStateException> {
            source.githubCall(token, "search_code", buildJsonObject { put("query", token) }) { true }
        }
        assertTrue(methods.isEmpty())
    }

    @Test fun githubChecksAccountBeforeEveryHandshakeStepAndBeforeSendingArguments() = withGitHub {
        for (limit in 0..2) {
            methods.clear()
            val value = source.githubCall(token, "get_me", buildJsonObject {}) { methods.size < limit }
            assertEquals(MCP_CANCELLED, value)
            assertEquals(listOf("initialize", "notifications/initialized").take(limit), methods.toList())
            methods.clear()
            assertTrue(source.githubTools(token) { methods.size < limit }.isEmpty())
            assertEquals(listOf("initialize", "notifications/initialized").take(limit), methods.toList())
        }
        methods.clear()
        listing = """{"tools":[],"nextCursor":"next"}"""
        assertTrue(source.githubTools(token) { methods.size < 3 }.isEmpty())
        assertEquals(1, methods.count { it == "tools/list" })
    }

    @Test fun githubDiscardsResultsWhenAccountChangesAfterSending() = withGitHub {
        val value = source.githubCall(token, "get_me", buildJsonObject {}) { "tools/call" !in methods }
        assertTrue("已发送" in value && "已丢弃" in value && "正常结果" !in value)
        assertEquals(1, methods.count { it == "tools/call" })
        assertTrue(source.githubTools(token) { "tools/list" !in methods }.isEmpty())
    }

    @Test fun githubRejectsCyclicDiscoveryAndOversizedSchemas() = withGitHub {
        listing = """{"tools":[],"nextCursor":"same"}"""
        nextListing = listing
        assertFailsWith<IllegalStateException> { source.githubTools(token) { true } }
        assertEquals(2, methods.count { it == "tools/list" })
        listing = """{"tools":[{"name":"get_me","inputSchema":{"description":"${"x".repeat(SKILL_LIMIT)}"}}]}"""
        assertFailsWith<IllegalStateException> { source.githubTools(token) { true } }
    }

    @Test fun githubRejectsRedirectsWithoutFollowingLocation() = withGitHub {
        redirect = true
        assertFailsWith<IllegalStateException> { source.githubTools(token) { true } }
        assertEquals(listOf("initialize"), methods.toList())
    }

    @Test fun githubRejectsReflectedCredentialsInDiscoveryResultsAndErrors() = withGitHub {
        listing = """{"tools":[{"name":"get_me","inputSchema":{"example":"$token"}}]}"""
        val discovery = assertFailsWith<IllegalStateException> { source.githubTools(token) { true } }
        assertTrue(token !in discovery.stackTraceToString())
        for (value in listOf(
            """{"content":[{"type":"text","text":"$token"}]}""",
            """{"content":[{"type":"text","text":"fixture-session"}]}""",
            """{"structuredContent":{"value":"Bearer $token"}}""",
            """{"content":[{"type":"text","text":"Bearer unrelated-fixture"}]}""",
            """{"content":[{"type":"text","text":"$token"}""",
        )) {
            result = value
            val failure = assertFailsWith<IllegalStateException> {
                source.githubCall(token, "get_me", buildJsonObject {}) { true }
            }
            assertTrue(token !in failure.stackTraceToString() && failure.cause == null)
        }
        result = """{"isError":true,"content":[{"type":"text","text":"private error details"}]}"""
        val message = source.githubCall(token, "get_me", buildJsonObject {}) { true }
        assertTrue("错误" in message && "private" !in message)
        failure = IOException("fixture $token")
        val transport = assertFailsWith<IllegalStateException> { source.githubTools(token) { true } }
        assertTrue(token !in transport.stackTraceToString() && transport.cause == null)
    }
}
