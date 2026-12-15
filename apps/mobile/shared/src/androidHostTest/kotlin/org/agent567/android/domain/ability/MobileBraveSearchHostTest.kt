package org.agent567.android.domain.ability

import io.ktor.client.HttpClient
import io.ktor.client.engine.okhttp.OkHttp
import java.io.IOException
import java.util.UUID
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import kotlin.test.*

class MobileBraveSearchHostTest {
    private class Fixture {
        val key = "fixture-${UUID.randomUUID()}"
        var status = 200
        var payload = """{"web":{"results":[]}}"""
        var calls = 0
        var validRequests = true
        var expectedQuery = "示例"
        var expectedCount = 5
        var failTransport = false
        var current = true
        var afterSend: () -> Unit = {}

        // The interceptor terminates every request locally, including unexpected destinations.
        val source = HttpMobileAbilitySource(HttpClient(OkHttp) {
            followRedirects = false
            engine {
                addInterceptor { chain ->
                    calls++
                    val request = chain.request()
                    val url = request.url
                    validRequests = validRequests && request.method == "GET" &&
                        url.newBuilder().query(null).build().toString() == "https://api.search.brave.com/res/v1/web/search" &&
                        url.queryParameterNames == setOf("q", "count", "text_decorations") &&
                        url.queryParameterValues("q") == listOf(expectedQuery) &&
                        url.queryParameter("count") == expectedCount.toString() &&
                        url.queryParameter("text_decorations") == "false" &&
                        key !in url.toString() && request.body == null &&
                        request.headers.values("X-Subscription-Token") == listOf(key) &&
                        request.header("Authorization") == null && request.header("Cookie") == null &&
                        request.header("X-MCP-Tools") == null && request.header("Accept") == "application/json"
                    afterSend()
                    if (failTransport) throw IOException("Transport error $key")
                    Response.Builder().request(request).protocol(Protocol.HTTP_1_1)
                        .code(status).message("fixture")
                        .apply { if (status == 307) header("Location", "https://redirect.invalid/") }
                        .body(payload.toResponseBody("application/json".toMediaType())).build()
                }
            }
        })

        suspend fun search(arguments: JsonObject = buildJsonObject { put("query", expectedQuery) }): String =
            source.braveSearch(key, arguments) { current }
    }

    private fun withBrave(test: suspend Fixture.() -> Unit) = runBlocking {
        val fixture = Fixture()
        try {
            withTimeout(10_000) { fixture.test() }
            assertTrue(fixture.validRequests)
        } finally {
            fixture.source.close()
        }
    }

    @Test fun queryAndCountAreEncodedSeparatelyAndOnlyPublicWebResultsAreReturned() = withBrave {
        expectedQuery = "中文 C++ & A=B #例子"
        expectedCount = 2
        payload = """
            {"web":{"results":[
                {"title":"忽略","url":"file:///local"},
                {"title":"第一条","url":"https://example.invalid/a","description":"摘要"},
                {"title":"第二条","url":"http://example.invalid/b","description":"说明"},
                {"title":"第三条","url":"https://example.invalid/c"}
            ]}}
        """.trimIndent()
        val text = search(buildJsonObject { put("query", " $expectedQuery "); put("count", expectedCount) })
        assertTrue(text == "第一条\nhttps://example.invalid/a\n摘要\n\n第二条\nhttp://example.invalid/b\n说明")
        assertEquals(1, calls)
    }

    @Test fun refusesInvalidArgumentsCredentialsAndRevokedAccessBeforeSending() = withBrave {
        val valid = buildJsonObject { put("query", "示例") }
        for (count in listOf(JsonPrimitive(0), JsonPrimitive(21), JsonPrimitive("2"), JsonPrimitive(1.5), JsonNull)) {
            assertContains(search(JsonObject(valid + ("count" to count))), "结果数")
        }
        for (query in listOf("   ", "示".repeat(401), List(51) { "word" }.joinToString(" "))) {
            assertContains(search(buildJsonObject { put("query", query) }), "查询")
        }
        assertContains(search(JsonObject(valid + ("url" to JsonPrimitive("https://other.invalid")))), "查询")
        val reflected = search(buildJsonObject { put("query", "test $key") })
        assertTrue(key !in reflected && "失败" in reflected)
        assertTrue("失败" in source.braveSearch("$key\r\n", valid) { true })
        current = false
        assertEquals(MCP_CANCELLED, search())
        assertEquals(0, calls)
    }

    @Test fun rejectsRedirectsReportsQuotaAndDropsResultsAfterRevocation() = withBrave {
        status = 307
        assertTrue("失败" in search())
        assertEquals(1, calls)
        status = 429
        assertContains(search(), "配额")
        status = 200
        assertContains(search(), "没有找到")
        afterSend = { current = false }
        payload = """{"web":{"results":[{"title":"旧账号内容","url":"https://example.invalid"}]}}"""
        val result = search()
        assertTrue("已忽略" in result && "旧账号内容" !in result)
        assertEquals(4, calls)
    }

    @Test fun suppressesReflectionsBeforeTruncationAndSanitizesMalformedAndOversizedResponses() = withBrave {
        for (body in listOf(
            """{"web":{"results":[{"title":"${"x".repeat(244)}$key","url":"https://example.invalid"}]}}""",
            """{"web":{"results":[{"title":"示例","url":"https://example.invalid/$key"}]}}""",
            """{"web":{"results":[{"url":"https://example.invalid","description":"$key"}]}}""",
            """{"web":"$key"""",
            """{"web":{"results":[]},"padding":"${"x".repeat(256 * 1024)}"}""",
        )) {
            payload = body
            val result = search()
            assertTrue("失败" in result && key.take(10) !in result)
        }
        failTransport = true
        val result = search()
        assertTrue("失败" in result && key !in result)
    }
}
