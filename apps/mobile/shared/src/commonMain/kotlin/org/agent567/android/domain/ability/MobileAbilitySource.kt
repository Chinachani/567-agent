package org.agent567.android.domain.ability

import io.ktor.client.HttpClient
import io.ktor.client.plugins.HttpRedirect
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.plugins.logging.Logging
import io.ktor.client.plugins.pluginOrNull
import io.ktor.client.request.header
import io.ktor.client.request.prepareGet
import io.ktor.client.request.preparePost
import io.ktor.client.request.setBody
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsChannel
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.contentType
import io.ktor.http.isSuccess
import io.ktor.utils.io.readUTF8Line
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.*
import org.agent567.android.AppVersion
import org.agent567.android.core.net.platformHttpClientEngine
import org.agent567.android.core.net.readBounded
import org.agent567.android.resources.Res
import java.security.MessageDigest
import java.util.zip.GZIPInputStream

internal const val MARKET_REPO = "Chinachani/567-agent-marketplace"
private const val RAW = "https://raw.githubusercontent.com/$MARKET_REPO"
private const val GITHUB_API = "https://api.github.com/repos/$MARKET_REPO"
private val githubReadTools = setOf(
    "get_me", "search_repositories", "get_file_contents", "search_code",
    "list_branches", "list_commits", "get_commit", "list_tags", "list_releases", "get_latest_release",
    "list_issues", "search_issues", "issue_read", "list_pull_requests", "search_pull_requests", "pull_request_read",
)
private val bearerValue = Regex("[A-Za-z0-9._~+/-]{1,512}={0,2}")
private val credentialPattern = Regex("""(?i)\b(?:bearer\s+\S+|(?:gh[pousr]_|github_pat_)[a-z0-9_]{8,})""")
private const val INDEX_LIMIT = 4 * 1024 * 1024
private const val MCP_LIMIT = 256 * 1024
internal const val SKILL_LIMIT = 48 * 1024
internal const val MCP_CANCELLED = "已取消，未向外部服务发送参数。"

internal interface MobileAbilitySource {
    suspend fun catalog(): List<MobileAbility>
    suspend fun bundledCatalog(): List<MobileAbility> = emptyList()
    suspend fun skillText(entry: MobileAbility): String
    suspend fun tools(endpoint: String): List<JsonObject>
    suspend fun call(endpoint: String, name: String, arguments: JsonObject, canSend: () -> Boolean = { true }): String
    suspend fun braveSearch(token: String, arguments: JsonObject, canSend: () -> Boolean): String =
        error("当前客户端不支持 Brave 搜索。")
    suspend fun githubTools(token: String, canSend: () -> Boolean): List<JsonObject> =
        error("当前客户端不支持 GitHub MCP。")
    suspend fun githubCall(token: String, name: String, arguments: JsonObject, canSend: () -> Boolean): String =
        error("当前客户端不支持 GitHub MCP。")
}

private data class BundledMarket(val revision: String, val entries: List<MobileAbility>, val skills: Map<String, BundledSkill>)

@OptIn(org.jetbrains.compose.resources.ExperimentalResourceApi::class)
private suspend fun readBundledMarket(): BundledMarket = withContext(Dispatchers.Default) {
    val compressed = Res.readBytes("files/official-market.json.gzip")
    val manifest = GZIPInputStream(compressed.inputStream()).bufferedReader().use {
        Json.parseToJsonElement(it.readText()).jsonObject
    }
    val revision = manifest.text("revision")
    val skills = manifest.getValue("abilities").jsonArray.mapNotNull {
        val item = it.jsonObject
        if (item.text("type") != "skill") return@mapNotNull null
        val digest = item.getValue("source").jsonObject.text("contentSha256")
        val blob = item.text("skillBlob")
        val bytes = item.getValue("skillBytes").jsonPrimitive.int
        check(digest.length == 64 && gitObjectId.matches(blob) && bytes > 0)
        "skill:${item.text("slug")}" to BundledSkill(digest, blob, bytes)
    }.toMap()
    BundledMarket(revision, parseMobileCatalog(manifest, revision, skills), skills)
}

internal fun matchesSkillBlob(text: String, expected: String): Boolean {
    val bytes = text.encodeToByteArray()
    val digest = MessageDigest.getInstance("SHA-1")
    digest.update("blob ${bytes.size}\u0000".encodeToByteArray())
    return digest.digest(bytes).joinToString("") { "%02x".format(it.toInt() and 255) } == expected
}

internal fun JsonObject.text(key: String) = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content.orEmpty()

internal fun validSkillText(text: String): Boolean {
    if ('\u0000' in text || text.encodeToByteArray().size > SKILL_LIMIT) return false
    val lines = text.trimStart('\uFEFF', ' ', '\r', '\n').lineSequence().map { it.trim() }.filter { it.isNotEmpty() }.iterator()
    if (!lines.hasNext() || lines.next() != "---") return false
    if (!lines.hasNext() || lines.next() == "---") return false
    while (lines.hasNext()) if (lines.next() == "---") return lines.hasNext()
    return false
}

/** Only GitHub MCP and Brave requests to fixed destinations carry their own credentials. */
internal class HttpMobileAbilitySource(
    private val client: HttpClient = HttpClient(platformHttpClientEngine()) {
        followRedirects = false
        install(HttpTimeout) {
            connectTimeoutMillis = 10_000
            requestTimeoutMillis = 30_000
            socketTimeoutMillis = 25_000
        }
    },
) : MobileAbilitySource {
    fun close() = client.close()
    private var bundled: BundledMarket? = null

    override suspend fun bundledCatalog(): List<MobileAbility> {
        val snapshot = bundled ?: readBundledMarket().also { bundled = it }
        return snapshot.entries
    }

    private suspend fun get(url: String, maxBytes: Int, accept: String = "*/*"): String = client.prepareGet(url) {
        header(HttpHeaders.UserAgent, "567-agent-android/${AppVersion.NAME}")
        header(HttpHeaders.Accept, accept)
    }.execute { response ->
        check(response.status.value == 200)
        response.readBounded(maxBytes)
    }

    private suspend fun officialFile(revision: String, path: String, limit: Int): String {
        val raw = abilityOperation<String?>(null) { withTimeoutOrNull(6_000) { get("$RAW/$revision/$path", limit) } }
        if (raw != null) return raw
        return get("$GITHUB_API/contents/$path?ref=$revision", limit, "application/vnd.github.raw+json")
    }

    override suspend fun catalog(): List<MobileAbility> = withContext(Dispatchers.Default) {
        val revision = withTimeoutOrNull(5_000) {
            get("$GITHUB_API/commits/main", 128, "application/vnd.github.sha").trim()
        } ?: error("Marketplace revision unavailable")
        check(revision.matches(gitObjectId))
        val local = abilityOperation(emptyList()) { bundledCatalog() }
        if (revision == bundled?.revision) return@withContext local
        val content = withTimeoutOrNull(12_000) { officialFile(revision, "marketplace.json", INDEX_LIMIT) }
            ?: error("Marketplace index unavailable")
        parseMobileCatalog(content, revision, bundled?.skills.orEmpty())
    }

    override suspend fun skillText(entry: MobileAbility): String {
        val slug = entry.id.removePrefix("skill:")
        require(entry.isSkill && validSlug.matches(slug) && entry.revision.matches(gitObjectId))
        val path = "skills/$slug/SKILL.md"
        val snapshot = bundled
        val blob = snapshot?.skills?.get(entry.id)?.takeIf { it == entry.bundledSkill }?.blob
        val direct = abilityOperation<String?>(null) {
            withTimeoutOrNull(10_000) { officialFile(entry.revision, path, SKILL_LIMIT) }
        }
        if (direct != null && validSkillText(direct) && (blob == null || matchesSkillBlob(direct, blob))) return direct
        // Only an ID shipped inside the APK can authorize a mirror download.
        check(snapshot != null && blob != null) { "Skill download unavailable" }
        val mirrored = get("https://cdn.jsdelivr.net/gh/$MARKET_REPO@${snapshot.revision}/$path", SKILL_LIMIT)
        check(validSkillText(mirrored) && matchesSkillBlob(mirrored, blob))
        return mirrored
    }

    override suspend fun tools(endpoint: String) = McpSession(client, endpoint).listTools()

    override suspend fun call(endpoint: String, name: String, arguments: JsonObject, canSend: () -> Boolean) =
        McpSession(client, endpoint).callTool(name, arguments, canSend)

    override suspend fun braveSearch(token: String, arguments: JsonObject, canSend: () -> Boolean): String =
        abilityOperation("Brave 搜索失败，请检查网络和凭据权限。") {
            MobileBraveSearch.search(client, token, arguments, canSend)
        }

    override suspend fun githubTools(token: String, canSend: () -> Boolean): List<JsonObject> =
        githubOperation(token, canSend, emptyList()) { listTools() }

    override suspend fun githubCall(token: String, name: String, arguments: JsonObject, canSend: () -> Boolean): String {
        require(name in githubReadTools) { "此工具不在 GitHub 只读工具列表中。" }
        return githubOperation(token, canSend, MCP_CANCELLED) {
            callTool(name, arguments, canSend)
        }
    }

    private suspend fun <T> githubOperation(
        token: String,
        canSend: () -> Boolean,
        cancelled: T,
        operation: suspend McpSession.() -> T,
    ): T {
        require(bearerValue.matches(token)) { "GitHub 令牌格式无效。" }
        return try {
            check(client.pluginOrNull(HttpRedirect) == null && client.pluginOrNull(Logging) == null)
            McpSession(client, PhoneMcp.GitHub.destination, GitHubAccess(token, canSend)).operation()
        } catch (_: GitHubRevoked) {
            cancelled
        } catch (_: CancellationException) {
            currentCoroutineContext().ensureActive()
            throw CancellationException("GitHub MCP 请求已取消。")
        } catch (_: Exception) {
            // HTTP and JSON exceptions can contain headers or a response excerpt.
            error("GitHub MCP 请求失败，请检查网络和令牌权限。")
        }
    }
}

private class GitHubRevoked : Exception()

private class GitHubAccess(val token: String, val canSend: () -> Boolean) {
    fun checkContent(value: String) {
        check(token !in value && !credentialPattern.containsMatchIn(value))
    }
}

/** One short-lived MCP session per operation. No session ID, cookie or credentials are saved. */
private class McpSession(
    private val client: HttpClient,
    private val endpoint: String,
    private val github: GitHubAccess? = null,
) {
    private var sessionId: String? = null
    private var version: String? = null

    suspend fun listTools(): List<JsonObject> {
        initialize()
        val tools = mutableListOf<JsonObject>()
        val cursors = mutableSetOf<String>()
        var cursor = ""
        do {
            val result = request("tools/list", 2 + cursors.size, buildJsonObject {
                if (cursor.isNotEmpty()) put("cursor", cursor)
            })
            for (raw in result.getValue("tools").jsonArray) {
                val tool = raw.jsonObject
                val name = tool.text("name")
                if (github != null) {
                    if (name !in githubReadTools) continue
                    val hints = tool["annotations"]?.jsonObject
                    if (hints?.get("readOnlyHint") == JsonPrimitive(false) ||
                        hints?.get("destructiveHint") == JsonPrimitive(true)
                    ) continue
                }
                check(name.matches(Regex("[A-Za-z0-9_.-]{1,128}")))
                check(tools.size < 48 && tools.none { it.text("name") == name })
                tools += buildJsonObject {
                    put("name", name)
                    put("description", tool.text("description").take(500))
                    put("inputSchema", tool.getValue("inputSchema").jsonObject)
                }
            }
            cursor = result.text("nextCursor")
            if (cursor.isNotEmpty()) {
                check(github != null && cursor.length <= 1024 && cursors.size < 3 && cursors.add(cursor))
            }
        } while (cursor.isNotEmpty())
        if (github != null && !github.canSend()) return emptyList()
        check(tools.isNotEmpty() && JsonArray(tools).toString().length <= SKILL_LIMIT)
        return tools
    }

    suspend fun callTool(name: String, arguments: JsonObject, canSend: () -> Boolean): String {
        github?.checkContent(arguments.toString())
        initialize()
        if (github == null && !canSend()) return MCP_CANCELLED
        val result = request("tools/call", 2, buildJsonObject {
            put("name", name)
            put("arguments", arguments)
        })
        if (github != null && !canSend()) return "请求已发送，账号或授权已变更，已丢弃 GitHub MCP 结果。"
        val failed = result["isError"] == JsonPrimitive(true)
        if (github != null && failed) return "GitHub MCP 工具返回错误。"
        val content = (result["content"] as? JsonArray).orEmpty().mapNotNull { element ->
            val part = element as? JsonObject ?: return@mapNotNull null
            when (part.text("type")) {
                "text" -> part.text("text")
                "resource" -> if (github != null) (part["resource"] as? JsonObject)?.text("text") else null
                else -> null
            }
        }.joinToString("\n").ifBlank { result["structuredContent"]?.toString().orEmpty() }
        val label = if (failed) "MCP 工具返回错误" else "MCP 工具结果"
        return "$label\n${content.ifBlank { "服务未返回文本。" }.take(16_000)}"
    }

    private suspend fun initialize() {
        val init = request("initialize", 1, buildJsonObject {
            put("protocolVersion", if (github == null) "2025-06-18" else "2025-11-25")
            putJsonObject("capabilities") {}
            putJsonObject("clientInfo") { put("name", "567-agent-android"); put("version", AppVersion.NAME) }
        })
        version = init.text("protocolVersion").also { check(it in setOf("2025-06-18", "2025-03-26", "2025-11-25")) }
        check(init["capabilities"]?.jsonObject?.get("tools") is JsonObject)
        request("notifications/initialized", null, buildJsonObject {})
    }

    private suspend fun request(method: String, id: Int?, params: JsonObject): JsonObject {
        val payload = buildJsonObject {
            put("jsonrpc", "2.0")
            if (id != null) put("id", id)
            put("method", method)
            put("params", params)
        }
        val statement = client.preparePost(endpoint) {
            header(HttpHeaders.Accept, "application/json, text/event-stream")
            contentType(ContentType.Application.Json)
            if (github != null) {
                check(endpoint == PhoneMcp.GitHub.destination)
                header(HttpHeaders.Authorization, "Bearer ${github.token}")
                header("X-MCP-Readonly", "true")
                header("X-MCP-Tools", githubReadTools.joinToString(","))
            }
            sessionId?.let { header("Mcp-Session-Id", it) }
            version?.let { header("MCP-Protocol-Version", it) }
            setBody(payload.toString())
        }
        if (github != null) {
            currentCoroutineContext().ensureActive()
            if (!github.canSend()) throw GitHubRevoked()
        }
        val result = statement.execute { response ->
            check(response.status.isSuccess())
            if (id == null) return@execute buildJsonObject {}
            if (method == "initialize") {
                sessionId = response.headers["Mcp-Session-Id"]?.also { value ->
                    check(value.length in 1..512 && value.all { it.code in 33..126 })
                    github?.checkContent(value)
                }
            }
            val message = when (response.contentType()?.withoutParameters()) {
                ContentType.Text.EventStream -> response.readEvent(id)
                ContentType.Application.Json -> Json.parseToJsonElement(response.readBounded(MCP_LIMIT)).jsonObject
                else -> error("Unsupported MCP response type")
            }
            check(message.text("jsonrpc") == "2.0" && message["id"] == JsonPrimitive(id) && "error" !in message)
            message.getValue("result").jsonObject
        }
        if (github != null) {
            val serialized = result.toString()
            github.checkContent(serialized)
            if (method != "initialize") sessionId?.let { check(it !in serialized) }
        }
        return result
    }

    private suspend fun HttpResponse.readEvent(id: Int): JsonObject {
        val channel = bodyAsChannel()
        var remaining = MCP_LIMIT
        val data = StringBuilder()
        while (remaining > 0) {
            val line = channel.readUTF8Line(remaining)
            if (line.isNullOrEmpty()) {
                if (data.isNotBlank()) {
                    val message = Json.parseToJsonElement(data.toString()).jsonObject
                    if ("method" !in message && message["id"] == JsonPrimitive(id)) return message
                }
                data.clear()
                if (line == null) break
            } else if (line.startsWith("data:")) {
                data.appendLine(line.removePrefix("data:"))
            }
            remaining -= line.encodeToByteArray().size + 1
        }
        error("Missing MCP response")
    }
}
