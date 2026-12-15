package org.agent567.android.domain.ability

import kotlinx.serialization.json.*

internal enum class AbilityKind(val label: String) { All("全部"), Skill("技能"), Mcp("MCP") }

private const val PAGE_SIZE = 12
private val chinesePhrase = Regex("[\\u3400-\\u9fff]{4,16}")

internal data class AbilityPage(
    val entries: List<MobileAbility>,
    val total: Int,
    val page: Int,
    val pageCount: Int,
    val warning: String = "",
)

internal data class MobileCatalog(val entries: List<MobileAbility> = emptyList(), val warning: String = "") {
    fun page(query: String, kind: AbilityKind, page: Int, installed: List<InstalledAbility>, phoneOnly: Boolean = false): AbilityPage {
        val normalized = query.trim().lowercase()
        return when {
            normalized == "installed" || normalized == "已安装" -> abilityPage(installed.map { it.entry }, "", kind, page)
            isBuiltIn(normalized, kind) -> abilityPage(mobileMcpCatalog, normalized, kind, page)
            else -> {
                val catalog = mobileMcpCatalog + entries
                val available = if (phoneOnly) catalog.filter { it.unavailableReason == null } else catalog
                abilityPage(available, normalized, kind, page, warning)
            }
        }
    }

    fun needsOfficialCatalog(query: String, kind: AbilityKind): Boolean {
        val normalized = query.trim().lowercase()
        return normalized != "installed" && normalized != "已安装" && !isBuiltIn(normalized, kind)
    }

    private fun isBuiltIn(query: String, kind: AbilityKind) = kind != AbilityKind.Skill && mobileMcpCatalog.any {
        query == it.id || query == it.id.substringAfter(':') || it.title.equals(query, true)
    }
}

private fun JsonObject.child(key: String) = this[key] as? JsonObject ?: JsonObject(emptyMap())

private fun JsonObject.tags() = (this["tags"] as? JsonArray).orEmpty().take(24).mapNotNull {
    (it as? JsonPrimitive)?.takeIf { value -> value.isString }?.content?.take(80)
}

private fun mcpRestriction(id: String, metadata: JsonObject): String {
    val reasons = buildList {
        if (id == SEQUENTIAL_ID) add("仅支持已核验的 $SEQUENTIAL_VERSION 版")
        else if (PhoneMcp.entries.any { it.id == id }) add("此版本尚未通过手机适配校验")
        else when (id) {
            "mcp:fetch" -> add("手机暂未接入网页抓取，可在工作台开启联网搜索查看公开摘要")
            "mcp:sqlite" -> add("需在电脑端选择 SQLite 数据库文件并配置服务")
            "mcp:postgres" -> add("需在电脑端配置 PostgreSQL 连接地址与只读凭据")
            else -> if (metadata.text("runtimeMode") == "stdio") add("手机暂未适配此本地进程")
        }
        val auth = metadata.text("authentication")
        if (auth.isNotBlank() && auth != "none" && id != "mcp:postgres") add("需要凭据")
        if (metadata["installable"] != JsonPrimitive(true)) add("官方未开放安装")
    }
    return reasons.joinToString("，").ifEmpty { "手机尚未适配此服务" }
}

internal val gitObjectId = Regex("[a-f0-9]{40}")

internal data class BundledSkill(val contentSha256: String, val blob: String, val bytes: Int)

internal fun parseMobileCatalog(
    content: String,
    revision: String,
    bundledSkills: Map<String, BundledSkill> = emptyMap(),
): List<MobileAbility> = parseMobileCatalog(Json.parseToJsonElement(content).jsonObject, revision, bundledSkills)

internal fun parseMobileCatalog(
    manifest: JsonObject,
    revision: String,
    bundledSkills: Map<String, BundledSkill>,
): List<MobileAbility> {
    require(revision.matches(gitObjectId))
    check(manifest.text("name") == "567-official" && manifest["schemaVersion"] == JsonPrimitive(3))
    return manifest.getValue("abilities").jsonArray.mapNotNull { raw ->
        val item = raw as? JsonObject ?: return@mapNotNull null
        val type = item.text("type")
        val slug = item.text("slug")
        if ((type != "skill" && type != "mcp") || !validSlug.matches(slug)) return@mapNotNull null
        val source = item.child("source")
        if (source.text("path") != "${type}s/$slug") return@mapNotNull null
        val id = "$type:$slug"
        if (mobileMcpCatalog.any { it.id.equals(id, ignoreCase = true) }) return@mapNotNull null
        // The live index may change unrelated entries. Reuse size and blob only for identical content.
        val bundledSkill = bundledSkills[id]?.takeIf { it.contentSha256 == source.text("contentSha256") }
        val metadata = item.child("mcpMetadata")
        val adapter = if (type == "mcp") PhoneMcp.entries.find {
            it.id == id && it.matches(item.text("version"), source, metadata)
        } else null
        val sequential = id == SEQUENTIAL_ID && item.text("version") == SEQUENTIAL_VERSION &&
            source.text("repository") == "modelcontextprotocol/servers" && source.text("upstreamPath") == "src/sequentialthinking" &&
            source.text("contentSha256") == SEQUENTIAL_DIGEST && metadata.text("runtimeMode") == "stdio" &&
            metadata.text("authentication") == "none" && metadata["installable"] == JsonPrimitive(true)
        val locales = item.child("detail").child("i18n")
        val chinese = locales.child("zh")
        val english = locales.child("en")
        val category = item.child("categoryI18n").text("zh").ifBlank { item.text("category") }
        val keywords = listOf(item.text("name"), english.text("name"), item.text("category"), item.text("author")) +
            item.tags() + chinese.tags() + english.tags()
        MobileAbility(
            id = id,
            title = chinese.text("name").ifBlank { item.text("name") }.ifBlank { slug }.take(96),
            description = chinese.text("description").ifBlank { item.text("description") }.take(800),
            revision = revision,
            category = category.take(64),
            keywords = keywords.distinct().joinToString(" ") { it.take(96) }.take(1024),
            sequentialVersion = if (sequential) SEQUENTIAL_VERSION else "",
            bundledSkill = bundledSkill,
            adapterDigest = adapter?.digest.orEmpty(),
            restriction = if (type == "mcp" && !sequential && adapter == null) mcpRestriction(id, metadata) else null,
        )
    }.distinctBy { it.id.lowercase() }.also { check(it.isNotEmpty()) }
}

internal fun abilityPage(
    entries: List<MobileAbility>,
    query: String,
    kind: AbilityKind,
    page: Int,
    warning: String = "",
): AbilityPage {
    val normalized = query.trim().lowercase().replace('：', ':')
    val prefix = normalized.takeWhile { it != ':' && !it.isWhitespace() }
    val requested = when (prefix) {
        "skill", "技能" -> AbilityKind.Skill
        "mcp", "服务" -> AbilityKind.Mcp
        else -> AbilityKind.All
    }
    val keyword = when {
        requested != AbilityKind.All -> normalized.drop(prefix.length).removePrefix(":").trim()
        normalized == "全部" || normalized == "浏览" -> ""
        else -> normalized
    }
    val words = keyword.split(Regex("\\s+"))
    val candidates = entries.filter { item ->
        val type = if (item.isSkill) AbilityKind.Skill else AbilityKind.Mcp
        (kind == AbilityKind.All || kind == type) && (requested == AbilityKind.All || requested == type)
    }
    val exact = candidates.firstOrNull { it.id.equals(normalized, ignoreCase = true) }
    if (exact != null) return AbilityPage(listOf(exact), 1, 1, 1, warning)
    val filtered = candidates.filter { item -> words.all { it in item.searchText } }.ifEmpty {
        if (!chinesePhrase.matches(keyword)) return@ifEmpty emptyList()
        val parts = (2..keyword.length - 2).map { keyword.take(it) to keyword.drop(it) }
        candidates.filter { item -> parts.any { (left, right) -> left in item.searchText && right in item.searchText } }
    }
    val matches = if (keyword.isEmpty()) filtered.sortedBy { it.unavailableReason != null } else filtered.sortedByDescending { item ->
        when {
            item.id.substringAfter(':').equals(keyword, true) || item.title.equals(keyword, true) -> 3
            words.all { item.title.contains(it, true) || item.id.contains(it, true) } -> 2
            item.category.contains(keyword, true) -> 1
            else -> 0
        }
    }
    val pages = ((matches.size + PAGE_SIZE - 1) / PAGE_SIZE).coerceAtLeast(1)
    val current = page.coerceIn(1, pages)
    val start = (current - 1) * PAGE_SIZE
    return AbilityPage(matches.subList(start, minOf(start + PAGE_SIZE, matches.size)), matches.size, current, pages, warning)
}
