package org.agent567.android.domain.ability

import io.ktor.client.HttpClient
import io.ktor.client.plugins.HttpRedirect
import io.ktor.client.plugins.logging.Logging
import io.ktor.client.plugins.pluginOrNull
import io.ktor.client.request.header
import io.ktor.client.request.parameter
import io.ktor.client.request.prepareGet
import io.ktor.http.isSuccess
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.json.*
import org.agent567.android.core.net.readBounded

internal object MobileBraveSearch {
    val tools = listOf(buildJsonObject {
        put("name", "brave_web_search")
        put("description", "用 Brave Search 检索公开网页，返回标题、链接和摘要。")
        putJsonObject("inputSchema") {
            put("type", "object")
            putJsonObject("properties") {
                putJsonObject("query") { put("type", "string"); put("minLength", 1); put("maxLength", 400) }
                putJsonObject("count") { put("type", "integer"); put("minimum", 1); put("maximum", 20) }
            }
            putJsonArray("required") { add("query") }
            put("additionalProperties", false)
        }
    })

    suspend fun search(client: HttpClient, token: String, arguments: JsonObject, canSend: () -> Boolean): String {
        val query = arguments.text("query").trim()
        val count = if ("count" in arguments) (arguments["count"] as? JsonPrimitive)?.takeUnless { it.isString }?.intOrNull else 5
        if (arguments.keys.any { it != "query" && it != "count" } || query.length !in 1..400 ||
            query.split(Regex("\\s+")).size > 50 || count == null || count !in 1..20) return "请提供 400 字、50 个词以内的查询和 1–20 之间的结果数。"
        check(client.pluginOrNull(HttpRedirect) == null && client.pluginOrNull(Logging) == null)
        check(token.length in 8..512 && token.all { it.code in 33..126 } && token !in query)
        val request = client.prepareGet(PhoneMcp.Brave.destination) {
            parameter("q", query)
            parameter("count", count)
            parameter("text_decorations", false)
            header("X-Subscription-Token", token)
            header("Accept", "application/json")
        }
        currentCoroutineContext().ensureActive()
        if (!canSend()) return MCP_CANCELLED
        return request.execute { response ->
            if (!canSend()) return@execute "授权已变更，已忽略搜索结果。"
            if (response.status.value == 429) return@execute "Brave 搜索次数受限，请检查配额后再试。"
            check(response.status.isSuccess())
            val payload = Json.parseToJsonElement(response.readBounded(256 * 1024)).jsonObject
            val results = (payload["web"] as? JsonObject)?.get("results") as? JsonArray
            val text = results.orEmpty().asSequence().mapNotNull { raw ->
                val result = raw as? JsonObject ?: return@mapNotNull null
                val url = result.text("url")
                if (!url.startsWith("https://") && !url.startsWith("http://")) return@mapNotNull null
                val title = result.text("title")
                val description = result.text("description")
                check(token !in title && token !in url && token !in description)
                "${title.take(256)}\n${url.take(1024)}\n${description.take(600)}"
            }.take(count).joinToString("\n\n").take(16000)
            if (canSend()) text.ifEmpty { "没有找到匹配的公开网页。" } else "授权已变更，已忽略搜索结果。"
        }
    }
}
