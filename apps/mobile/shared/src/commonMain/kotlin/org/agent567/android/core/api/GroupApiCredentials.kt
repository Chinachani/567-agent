package org.agent567.android.core.api

import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsText
import io.ktor.http.isSuccess
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.*
import org.agent567.android.app.AppPreferences
import org.agent567.android.core.auth.TokenStore
import org.agent567.android.core.error.Agent567Exception
import org.agent567.android.core.net.Agent567Json
import org.agent567.android.core.net.parseFailure

/** Account access tokens must never be used as model keys, even if management requests fail. */
internal class GroupApiCredentials(
    private val tokens: TokenStore,
    private val preferences: AppPreferences?,
    private val serviceIdentity: () -> String,
    private val sessionVersion: () -> Long,
    private val request: suspend (method: String, path: String, body: JsonObject?, version: Long) -> HttpResponse,
) {
    private val mutex = Mutex()
    private val cache = mutableMapOf<String, String>()

    suspend fun existing(group: String?): String? = mutex.withLock {
        val access = tokens.accessToken ?: return@withLock null
        if (access.startsWith("sk-")) return@withLock access
        val owner = namespace(access)
        val target = group.orEmpty().ifEmpty { "default" }
        cache["$owner:$target"] ?: preferences?.getCachedGroupKey(target, owner)
    }

    suspend fun get(group: String?, rejectedKey: String? = null, createIfMissing: Boolean = true): String = mutex.withLock {
        val access = tokens.accessToken ?: throw Agent567Exception.Unauthorized()
        if (access.startsWith("sk-")) return@withLock access
        val version = sessionVersion()
        var namespace = namespace(access)
        val target = group.orEmpty().ifEmpty { "default" }
        val cacheId = "$namespace:$target"
        val cached = cache[cacheId] ?: preferences?.getCachedGroupKey(target, namespace)
        if (!cached.isNullOrBlank() && cached != rejectedKey) return@withLock cached
        cache.remove(cacheId)
        preferences?.setCachedGroupKey(target, null, namespace)

        val targetName = if (target == "default") "567 Agent" else "567 Agent [$target]"
        val rows = listTokens(version)
        var item = selectToken(rows, target, targetName)
        if (item == null && createIfMissing) {
            checked(version, "POST", "/api/token/", buildJsonObject {
                put("name", targetName)
                if (target != "default") put("group", target)
                put("remain_quota", 0)
                put("expired_time", -1)
                put("unlimited_quota", true)
            })
            item = selectToken(listTokens(version), target, targetName)
        }
        val selected = item ?: throw Agent567Exception.Protocol("未能获取当前分组的模型授权，请重试")
        val id = selected["id"]?.jsonPrimitive?.longOrNull
        var key = selected["key"]?.jsonPrimitive?.contentOrNull
        if (!isCompleteKey(key)) {
            if (id == null) throw Agent567Exception.Protocol("模型授权缺少编号，请重试")
            val data = checked(version, "POST", "/api/token/$id/key", buildJsonObject {})["data"]
            key = (data as? JsonPrimitive)?.contentOrNull ?: (data as? JsonObject)?.get("key")?.jsonPrimitive?.contentOrNull
        }
        if (key == null || !isCompleteKey(key))
            throw Agent567Exception.Protocol("未能读取模型授权，请重试")
        if (version != sessionVersion() || tokens.accessToken == null) throw Agent567Exception.Unauthorized()
        val result = if (key.startsWith("sk-")) key else "sk-$key"
        // A successful cookie renewal can rotate the account token during the lookup.
        namespace = namespace(tokens.accessToken!!)
        val finalId = "$namespace:$target"
        cache[finalId] = result
        preferences?.setCachedGroupKey(target, result, namespace)
        result
    }

    suspend fun cleanup(group: String?) = mutex.withLock {
        val access = tokens.accessToken ?: return@withLock
        val owner = namespace(access)
        val target = group.orEmpty().ifEmpty { "default" }
        cache.remove("$owner:$target")
        preferences?.setCachedGroupKey(target, null, owner)
        Unit
    }

    private fun isCompleteKey(value: String?): Boolean = value != null && value.length >= 20 &&
        value.none { it.isWhitespace() || it in "*•…" } && "..." !in value

    private fun invalidList(): Nothing = throw Agent567Exception.Protocol("无法完整读取模型授权列表，请稍后重试")

    private suspend fun listTokens(version: Long): List<JsonObject> {
        val rows = linkedMapOf<Long, JsonObject>()
        for (page in 1..20) {
            val root = checked(version, "GET", "/api/token/?p=$page&page_size=100&size=100")
            val data = root["data"] ?: root
            val envelope = data as? JsonObject ?: root
            val items = data as? JsonArray ?: envelope["items"] as? JsonArray
                ?: envelope["data"] as? JsonArray ?: envelope["tokens"] as? JsonArray ?: invalidList()
            val total = envelope["total"]?.let { it.jsonPrimitive.intOrNull?.takeIf { n -> n >= 0 } ?: invalidList() }
            if ("page" in envelope && envelope["page"]?.jsonPrimitive?.intOrNull != page) invalidList()
            val before = rows.size
            for (item in items) {
                val row = item as? JsonObject ?: invalidList()
                val id = row["id"]?.jsonPrimitive?.longOrNull?.takeIf { it > 0 } ?: invalidList()
                if (row["status"]?.jsonPrimitive?.intOrNull == null) invalidList()
                if ("group" in row && (row["group"] as? JsonPrimitive)?.isString != true) invalidList()
                rows[id] = row
            }
            if (total == null || rows.size >= total) return rows.values.toList()
            if (rows.size == before) invalidList()
        }
        invalidList()
    }

    private fun selectToken(rows: List<JsonObject>, target: String, targetName: String): JsonObject? {
        val now = System.currentTimeMillis() / 1000
        val eligible = rows.filter { row ->
            val group = row["group"]?.jsonPrimitive?.content.orEmpty().ifEmpty { "default" }
            if (group != target || row["status"]?.jsonPrimitive?.intOrNull != 1) return@filter false
            val expires = row["expired_time"]?.let { it.jsonPrimitive.longOrNull ?: invalidList() }
            val remaining = row["remain_quota"]?.let { it.jsonPrimitive.longOrNull ?: invalidList() }
            val unlimited = row["unlimited_quota"]?.let { it.jsonPrimitive.booleanOrNull ?: invalidList() }
            (expires == null || expires == -1L || expires > now) &&
                (unlimited == true || remaining == null || remaining > 0)
        }
        return eligible.firstOrNull { it["name"]?.jsonPrimitive?.contentOrNull == targetName }
            ?: eligible.firstOrNull {
                it["model_limits_enabled"]?.jsonPrimitive?.booleanOrNull != true &&
                    it["allow_ips"]?.jsonPrimitive?.contentOrNull.isNullOrBlank()
            } ?: eligible.firstOrNull()
    }

    private suspend fun checked(version: Long, method: String, path: String, body: JsonObject? = null): JsonObject {
        if (version != sessionVersion()) throw Agent567Exception.Unauthorized()
        val response = request(method, path, body, version)
        val text = response.bodyAsText()
        if (version != sessionVersion()) throw Agent567Exception.Unauthorized()
        if (!response.status.isSuccess()) throw parseFailure(response.status.value, text)
        val root = Agent567Json.parseToJsonElement(text) as? JsonObject
            ?: throw Agent567Exception.Protocol("无法解析模型授权响应")
        if ("success" in root && root["success"]?.jsonPrimitive?.booleanOrNull != true) throw parseFailure(response.status.value, text)
        return root
    }

    private fun namespace(access: String) = "${fingerprint(serviceIdentity().lowercase())}-${access.length}-${fingerprint(access)}"
    private fun fingerprint(value: String): String {
        var hash = -0x340d631b7bdddcdbL
        value.encodeToByteArray().forEach { hash = (hash xor (it.toLong() and 0xffL)) * 0x100000001b3L }
        return hash.toULong().toString(16)
    }
}
