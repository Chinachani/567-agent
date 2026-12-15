package org.agent567.android.core.model

import io.ktor.client.HttpClient
import io.ktor.client.plugins.timeout
import io.ktor.client.request.prepareGet
import io.ktor.client.statement.bodyAsChannel
import io.ktor.utils.io.readAvailable
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import org.agent567.android.core.Agent567Config
import org.agent567.android.core.net.Agent567Json
import org.agent567.android.core.net.createBareHttpClient

private const val ORIGIN = "https://basellm.github.io"
private const val ROOT = "$ORIGIN/llm-metadata/api/i18n/zh"
internal const val PUBLIC_MODEL_SOURCE = "$ROOT/all.json"

@Serializable
internal data class PublicModelSnapshot(val fetchedAt: Long, val models: Map<String, ModelContextMetadata>)

private data class CatalogDetail(val id: String, val vendor: String?, val fields: JsonObject) {
    val deprecated = (fields["status"] as? JsonPrimitive)?.contentOrNull?.trim() == "deprecated"
}

/** Only an indexed vendor can disambiguate a spelling that differs from the detail ID. */
private fun List<CatalogDetail>.matchDetail(id: String, vendor: String?): CatalogDetail? {
    val sameVendor = if (vendor == null) this else filter { it.vendor == vendor }
    val exact = sameVendor.filter { it.id == id }
    val matches = if (exact.isEmpty() && vendor != null) sameVendor else exact
    return matches.filterNot { it.deprecated }.singleOrNull()
}

internal fun publicModelMetadata(index: JsonObject, details: JsonObject): Map<String, ModelContextMetadata> {
    fun JsonObject.text(field: String) = (get(field) as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() && it.length <= 1024 }
    require(index["success"] == JsonPrimitive(true))
    val rows = (index["data"] as? JsonArray).orEmpty().take(5000).mapNotNull { value ->
        val row = value as? JsonObject ?: return@mapNotNull null
        if (row.text("status") != "1" || row.text("name_rule") != "0") return@mapNotNull null
        row.text("model_name")?.let { it to row }
    }.toMap()
    require(rows.isNotEmpty())
    val candidates = mutableMapOf<String, MutableList<CatalogDetail>>()
    val qualified = mutableMapOf<String, CatalogDetail>()
    val ids = rows.keys.toMutableSet()
    for ((providerId, value) in details) {
        val provider = value as? JsonObject ?: continue
        val models = provider["models"] as? JsonObject ?: continue
        val vendor = provider.text("name")
        for ((id, entry) in models) {
            val raw = entry as? JsonObject ?: continue
            if (id.isBlank() || id.length > 1024) continue
            val detail = CatalogDetail(id, vendor, raw)
            candidates.getOrPut(id.lowercase()) { mutableListOf() }.add(detail)
            qualified["$providerId/$id"] = detail
            if (!detail.deprecated) ids.add(id)
            require(qualified.size <= 5000)
        }
    }
    require(qualified.values.any { !it.deprecated })
    val records = (ids + qualified.keys).mapNotNull { id ->
        val row = rows[id]
        val vendor = row?.text("vendor_name")
        val tags = row?.text("tags")?.split(',', '，')?.map { it.trim() }.orEmpty()
        if ("已弃用" in tags) return@mapNotNull null
        val variants = candidates[id.lowercase()]
        val detail = qualified[id] ?: variants?.matchDetail(id, vendor)
        // Only a genuinely index-only model may use the reasoning tag without a matching detail.
        val tagged = "推理" in tags
        if (detail == null && (variants != null || !tagged)) return@mapNotNull null
        if (detail?.deprecated == true) return@mapNotNull null
        val fields = detail?.fields.orEmpty().toMutableMap()
        fields["id"] = JsonPrimitive(id)
        if (tagged && "reasoning" !in fields) fields["reasoning"] = JsonPrimitive(true)
        JsonObject(fields)
    }
    return parseModelContextMetadata(JsonArray(records)).also { require(it.isNotEmpty()) }
}

/** Public data only. No account client, credentials, requested model names or project identifiers. */
internal class PublicModelCatalog(private val load: () -> PublicModelSnapshot?, private val save: (PublicModelSnapshot) -> Unit) {
    private val restoreLock = Mutex()
    private val refreshLock = Mutex()
    @Volatile private var restored = false
    @Volatile private var snapshot: PublicModelSnapshot? = null
    @Volatile private var retryAfter = 0L

    suspend fun restore() {
        if (!restored) restoreLock.withLock {
            if (!restored) {
                snapshot = withContext(Dispatchers.IO) { load() }
                restored = true
            }
        }
    }

    fun lookup(id: String): ModelContextMetadata? = snapshot?.models?.get(id)

    suspend fun refresh(force: Boolean, fetch: suspend () -> Map<String, ModelContextMetadata> = ::downloadCatalog): Boolean =
        withContext(Dispatchers.IO) {
            restore()
            refreshLock.withLock {
                val now = System.currentTimeMillis()
                val age = snapshot?.let { now - it.fetchedAt }
                if (!force && age != null && age in 0 until MODEL_CONTEXT_CACHE_TTL_MS) return@withLock true
                if (!force && now < retryAfter) return@withLock false
                try {
                    val next = PublicModelSnapshot(now, fetch())
                    require(next.models.isNotEmpty())
                    save(next)
                    snapshot = next
                    retryAfter = 0
                    true
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    retryAfter = now + 60_000
                    false
                }
            }
        }
}

private suspend fun downloadCatalog(): Map<String, ModelContextMetadata> = kotlinx.coroutines.coroutineScope {
    val client = createBareHttpClient(Agent567Config(ORIGIN), allowRedirects = false)
    try {
        val index = async { client.readCatalog("$ROOT/newapi/models.json", 1024 * 1024) }
        val details = client.readCatalog(PUBLIC_MODEL_SOURCE, 4 * 1024 * 1024)
        publicModelMetadata(index.await(), details)
    } finally {
        client.close()
    }
}

private suspend fun HttpClient.readCatalog(url: String, limit: Int): JsonObject = prepareGet(url) {
    timeout { requestTimeoutMillis = 8_000; connectTimeoutMillis = 5_000 }
}.execute { response ->
    require(response.status.value == 200)
    val channel = response.bodyAsChannel()
    val buffer = ByteArray(limit + 1)
    var length = 0
    while (length <= limit) {
        val count = channel.readAvailable(buffer, length, buffer.size - length)
        if (count == -1) break
        length += count
    }
    require(length <= limit)
    Agent567Json.parseToJsonElement(buffer.decodeToString(0, length)) as JsonObject
}
