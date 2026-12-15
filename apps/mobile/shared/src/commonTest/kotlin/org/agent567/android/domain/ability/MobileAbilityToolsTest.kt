package org.agent567.android.domain.ability

import com.russhwolf.settings.MapSettings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.agent567.android.app.AppPreferences
import org.agent567.android.core.chat.ChatToolExecutor
import org.agent567.android.core.chat.ToolExecutionResult
import org.agent567.android.core.model.ChatToolCall
import kotlin.test.*

class MobileAbilityToolsTest {
    private val settings = MapSettings()
    private val preferences = AppPreferences(settings).apply {
        setServerUrl("https://one.example")
        authUserId = 7
    }
    private val source = TestAbilitySource()
    private val registry = preferences.mobileAbilities(source)
    private val approvals = mutableListOf<AbilityConfirmation>()
    private var approve = false
    private var active = true
    private var beforeAnswer: () -> Unit = {}
    private val executor = MobileAbilityTools(
        workspace = object : ChatToolExecutor {
            override val definitions = emptyList<JsonObject>()
            override suspend fun execute(call: ChatToolCall): ToolExecutionResult = fail("Unexpected workspace call")
        },
        abilities = registry,
        key = registry.accountKey(),
        isCurrent = { active },
        confirm = {
            approvals += it
            beforeAnswer()
            approve
        },
    )

    private suspend fun execute(name: String, vararg fields: Pair<String, String>): String {
        val arguments = buildJsonObject { for ((key, value) in fields) put(key, value) }
        return executor.execute(ChatToolCall("test", name, arguments.toString())).result
    }

    private suspend fun install(id: String) = execute("mobile_ability_install", "id" to id)

    private suspend fun call(raw: String, tool: String = "lookup") = execute(
        "mobile_mcp_call", "id" to "mcp:deepwiki", "tool" to tool, "arguments" to raw,
    )

    @Test
    fun chineseSearchAndBrowsingShareTheCatalogAndInstallTheReviewedSkill() = runTest {
        source.entries += (1..16).map { source.entries.first().copy(id = "skill:sample-$it", title = "示例 $it") }
        val first = registry.search("全部")
        assertEquals(2, first.pageCount)
        val next = registry.search("", page = 2)
        assertEquals(first.total, (first.entries + next.entries).distinctBy { it.id }.size)
        val browse = executor.execute(ChatToolCall("browse", "mobile_ability_search", """{"query":"全部","page":2}""")).result
        for (entry in next.entries) assertContains(browse, "${entry.id} |")
        assertContains(browse, "第 2/2 页")
        for (query in listOf("技能：教程", "技能 帮助文档", "办公文档 中文指南", "参考标签", "DeepWiki Guide")) {
            val entry = registry.search(query, AbilityKind.Skill).entries.single()
            assertEquals("skill:deepwiki", entry.id)
            assertEquals("教程", entry.title)
            assertContains(execute("mobile_ability_search", "query" to query), "skill:deepwiki | 可安装 | 教程")
        }
        assertEquals(1, source.catalogReads)
        assertEquals(0, source.skillDownloads)
        approve = true
        assertContains(install("skill:deepwiki"), "已在手机安装")
        assertContains(approvals.single().body, "abcdef12")
        assertContains(execute("mobile_skill_read", "id" to "skill:deepwiki"), "参考材料")
        assertContains(preferences.mobileAbilities(source).installed().single().skill, "参考材料")
    }

    @Test
    fun officialMcpRestrictionsBlockDirectIdsBeforeConsentAndNetworkAccess() = runTest {
        approve = true
        val services = execute("mobile_ability_search", "query" to "MCP")
        assertContains(services, "mcp:deepwiki | 可安装")
        assertContains(services, "内置 HTTPS MCP")
        assertFalse("skill:" in services)
        for ((query, reason) in listOf(
            "文件系统" to "尚未通过手机适配校验",
            "协同" to "凭据",
            "其他服务" to "尚未适配",
            "网页抓取" to "暂未接入网页抓取",
        )) {
            val entry = registry.search(query, AbilityKind.Mcp).entries.single()
            assertContains(services, "${entry.id} | 仅浏览")
            assertContains(execute("mobile_ability_search", "query" to "MCP $query"), reason)
            assertContains(install(entry.id), reason)
            assertContains(registry.install(entry, registry.accountKey()) { true }, reason)
        }
        assertTrue(registry.installed().isEmpty())
        assertTrue(approvals.isEmpty())
        assertEquals(0, source.listRequests)
        assertEquals(0, source.skillDownloads)
        assertTrue(source.calls.isEmpty())
    }

    @Test
    fun offlineSearchAndInstallUseOneSnapshotUntilAnExplicitRefreshSucceeds() = runTest {
        source.offline = true
        source.bundled = source.entries
        val page = registry.search("教程")
        assertContains(page.warning, "本地目录")
        val skill = page.entries.single()
        assertEquals(skill, registry.resolve(skill.id))
        assertContains(execute("mobile_ability_search", "query" to "教程"), "skill:deepwiki")
        assertEquals(1, source.catalogReads)
        assertEquals(0, source.skillDownloads)
        source.offline = false
        source.entries = source.entries.map { it.copy(revision = "1".repeat(40)) }
        val refreshed = registry.search("教程", refresh = true)
        assertEquals("", refreshed.warning)
        assertEquals("1".repeat(40), refreshed.entries.single().revision)
        assertContains(registry.install(skill, registry.accountKey()) { true }, "目录已更新")
        assertTrue(registry.installed().isEmpty())
        assertEquals(0, source.skillDownloads)
        source.offline = true
        assertEquals(refreshed.entries, registry.search("教程", refresh = true).entries)
        assertEquals(3, source.catalogReads)
    }

    @Test
    fun knownOversizeSkillIsBrowseOnlyUntilTheOfficialContentChanges() = runTest {
        val id = "skill:guide"
        val digest = "a".repeat(64)
        val pinned = BundledSkill(digest, "1".repeat(40), SKILL_LIMIT + 1)
        fun catalog(hash: String, skill: BundledSkill) = parseMobileCatalog(
            """{"schemaVersion":3,"name":"567-official","abilities":[
               {"type":"skill","slug":"guide","name":"使用指南","skillBytes":1,
                "source":{"path":"skills/guide","contentSha256":"$hash"}}]}""",
            "2".repeat(40), mapOf(id to skill),
        )
        source.entries = catalog(digest, pinned)
        approve = true
        assertContains(execute("mobile_ability_search", "query" to id), "$id | 仅浏览，SKILL.md 超过手机端 48 KiB")
        assertContains(install(id), "48 KiB")
        assertTrue(approvals.isEmpty())
        assertEquals(0, source.skillDownloads)

        assertNull(catalog(digest, pinned.copy(bytes = SKILL_LIMIT)).single().unavailableReason)
        source.entries = catalog("b".repeat(64), pinned)
        val updated = registry.search(id, refresh = true).entries.single()
        assertNull(updated.bundledSkill)
        assertContains(install(id), "已在手机安装")
        assertEquals(1, approvals.size)
        assertEquals(1, source.skillDownloads)
    }

    @Test
    fun skillMirrorChecksGitBlobHeaderAndExactUtf8Bytes() {
        val text = "---\nname: 示例\n---\n说明\n"
        val blob = "d267dc499aa6531a272a8b171d0b159fbc4dad51"
        assertTrue(matchesSkillBlob(text, blob))
        assertFalse(matchesSkillBlob(text.trimEnd(), blob))
    }

    @Test
    fun catalogFailureKeepsBuiltInHttpsAvailableAndRetryLoadsTheOfficialEntries() = runTest {
        source.offline = true
        val services = execute("mobile_ability_search", "query" to "服务")
        assertContains(services, "暂时无法读取")
        assertContains(services, "mcp:deepwiki | 可安装")
        approve = true
        assertContains(install("mcp:deepwiki"), "已在手机安装")
        assertEquals(1, source.listRequests)
        source.offline = false
        assertContains(execute("mobile_ability_search", "query" to "文件系统"), "mcp:filesystem")
        assertEquals(2, source.catalogReads)
    }

    @Test
    fun invalidSourcesAndUnusableDownloadsNeverEnterTheInstalledRegistry() = runTest {
        val invalid = """
            {"schemaVersion":3,"name":"567-official","abilities":[
              {"type":"skill","slug":"demo","source":{"path":"skills/other"}},
              {"type":"skill","slug":"../demo","source":{"path":"skills/../demo"}},
              {"type":"mcp","slug":"deepwiki","source":{"path":"mcps/deepwiki"}},
              {"type":"plugin","slug":"demo","source":{"path":"plugins/demo"}}
            ]}
        """.trimIndent()
        assertFails { parseMobileCatalog(invalid, "a".repeat(40)) }
        assertFails { parseMobileCatalog(TEST_MARKET.replace("567-official", "other"), "b".repeat(40)) }
        assertFails { parseMobileCatalog(TEST_MARKET, "main") }
        approve = true
        source.beforeDownload = { error("download failed") }
        assertContains(install("skill:deepwiki"), "安装未完成")
        source.beforeDownload = {}
        for (invalidText in listOf("", "---\nname: empty\n---", "---\nname: demo\n---\n\u0000", "文".repeat(SKILL_LIMIT))) {
            source.skillContent = invalidText
            assertContains(install("skill:deepwiki"), "安装未完成")
        }
        source.toolsAvailable = false
        assertContains(install("mcp:deepwiki"), "安装未完成")
        assertTrue(registry.installed().isEmpty())
    }

    @Test
    fun explicitSkillSearchAvoidsSameNamedMcpAndInstallationRequiresConsent() = runTest {
        val services = execute("mobile_ability_search", "query" to "deepwiki")
        assertContains(services, "mcp:deepwiki")
        assertEquals(0, source.catalogReads)
        for (query in listOf("skill:deepwiki", " Skill:DeepWiki ", "skill deepwiki")) {
            val results = execute("mobile_ability_search", "query" to query)
            assertTrue(results.startsWith("skill:deepwiki | 可安装"))
            assertFalse("mcp:" in results)
        }
        assertEquals(1, source.catalogReads)
        assertContains(install("skill:../invalid"), "未找到")
        assertTrue(approvals.isEmpty())
        assertContains(install("skill:deepwiki"), "取消")
        assertContains(approvals.single().body, "skills/deepwiki/SKILL.md")
        assertContains(approvals.single().body, "abcdef12")
        assertEquals(0, source.skillDownloads)
        assertTrue(registry.installed().isEmpty())
        approve = true
        assertContains(install("skill:deepwiki"), "已在手机安装")
        assertContains(install("skill:deepwiki"), "已安装")
        assertEquals(1, source.skillDownloads)
        assertEquals(2, approvals.size)
        assertContains(execute("mobile_skill_read", "id" to "skill:deepwiki"), "参考材料")
        assertContains(registry.prompt(), "skill:deepwiki")
        registry.setEnabled(registry.installed().single(), false)
        assertContains(execute("mobile_ability_search", "query" to "installed"), "已停用")
        assertContains(install("skill:deepwiki"), "已停用")
        assertFalse("参考材料" in execute("mobile_skill_read", "id" to "skill:deepwiki"))
        assertFalse("skill:deepwiki" in registry.prompt())
        assertFalse(preferences.mobileAbilities(source).installed().single().enabled)
        registry.setEnabled(registry.installed().single(), true)
        assertContains(execute("mobile_skill_read", "id" to "skill:deepwiki"), "参考材料")
        registry.remove(registry.installed().single())
        assertTrue(preferences.mobileAbilities(source).installed().isEmpty())
    }

    @Test
    fun accountsAndServicesKeepIndependentRegistriesAndRejectStaleActions() = runTest {
        approve = true
        install("skill:deepwiki")
        install("mcp:deepwiki")
        val prior = registry.installed()
        assertEquals(2, prior.size)
        preferences.authUserId = 8
        assertTrue(registry.installed().isEmpty())
        assertFalse("skill:deepwiki" in registry.prompt())
        assertContains(call("{}"), "原会话")
        assertTrue(source.calls.isEmpty())
        val service = mobileMcpCatalog.single { it.id == "mcp:deepwiki" }
        registry.install(service, registry.accountKey()) { true }
        registry.setEnabled(prior.last(), false)
        registry.remove(prior.last())
        assertTrue(registry.installed().single().enabled)
        preferences.authUserId = 0
        assertTrue(registry.installed().isEmpty())
        preferences.authUserId = 7
        preferences.setServerUrl("https://two.example")
        assertTrue(registry.installed().isEmpty())
        assertContains(install("skill:deepwiki"), "原会话")
        preferences.setServerUrl("https://one.example/")
        assertEquals(prior, registry.installed())
        assertEquals(prior, preferences.mobileAbilities(source).installed())
        assertContains(execute("mobile_skill_read", "id" to "skill:deepwiki"), "参考材料")
    }

    @Test
    fun accountSwitchDuringDownloadDiscardsInstallationAndSessionChangeCancelsApproval() = runTest {
        approve = true
        val started = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        source.beforeDownload = { started.complete(Unit); release.await() }
        val pending = async { install("skill:deepwiki") }
        started.await()
        preferences.authUserId = 8
        release.complete(Unit)
        assertContains(pending.await(), "切换")
        assertTrue(registry.installed().isEmpty())
        preferences.authUserId = 7
        assertTrue(registry.installed().isEmpty())
        beforeAnswer = { active = false }
        install("mcp:deepwiki")
        assertEquals(0, source.listRequests)
        assertTrue(registry.installed().isEmpty())
    }

    @Test
    fun mcpRequiresInstallationAndSeparateConsentForEachExactArgumentObject() = runTest {
        assertContains(install("mcp:deepwiki"), "取消")
        assertEquals(0, source.listRequests)
        assertContains(approvals.single().body, "https://mcp.deepwiki.com/mcp")
        assertContains(call("{}"), "安装并启用")
        approve = true
        install("mcp:deepwiki")
        assertEquals(1, source.listRequests)
        val schemas = execute("mobile_mcp_tools", "id" to "mcp:deepwiki")
        assertEquals(source.tool, Json.parseToJsonElement(schemas).jsonArray.single())
        approvals.clear()
        for (invalid in listOf("bad", "null", "[]", "42", "\"text\"", " ".repeat(8001))) {
            assertContains(call(invalid), if (invalid.length > 8000) "参数过长" else "JSON 对象字符串")
        }
        assertContains(call("{}", tool = "absent"), "没有此工具")
        val rawObject = """{"id":"mcp:deepwiki","tool":"lookup","arguments":{"text":"unexpected"}}"""
        assertContains(executor.execute(ChatToolCall("test", "mobile_mcp_call", rawObject)).result, "JSON 对象字符串")
        assertTrue(approvals.isEmpty())
        val raw = """{"text":"示例","options":{"limit":3,"tags":[true,null]}}"""
        approve = false
        assertContains(call(raw), "已取消")
        assertTrue(source.calls.isEmpty())
        val confirmation = approvals.single()
        assertEquals("仅本次允许", confirmation.action)
        assertContains(confirmation.body, "https://mcp.deepwiki.com/mcp")
        assertContains(confirmation.body, "工具 lookup")
        assertContains(confirmation.body, raw)
        approve = true
        assertContains(call(raw), "查询完成")
        approve = false
        assertContains(call("{}"), "已取消")
        assertEquals(3, approvals.size)
        assertEquals(listOf(Json.parseToJsonElement(raw).jsonObject), source.calls)
    }

    @Test
    fun disablingOrRemovingMcpInvalidatesAnOutstandingApproval() = runTest {
        approve = true
        install("mcp:deepwiki")
        beforeAnswer = { registry.setEnabled(registry.installed().single(), false) }
        assertContains(call("{}"), "取消")
        assertContains(execute("mobile_mcp_tools", "id" to "mcp:deepwiki"), "安装并启用")
        assertContains(call("{}"), "安装并启用")
        assertFalse("mcp:deepwiki" in registry.prompt())
        registry.setEnabled(registry.installed().single(), true)
        beforeAnswer = { registry.remove(registry.installed().single()) }
        assertContains(call("{}"), "取消")
        assertTrue(source.calls.isEmpty())
        assertTrue(registry.installed().isEmpty())
    }

    @Test
    fun lateServiceResultsStayInTheirOriginalSessionAndCancellationPropagates() = runTest {
        approve = true
        install("mcp:deepwiki")
        source.afterCall = { active = false }
        assertFalse("查询完成" in call("{}"))
        active = true
        source.afterCall = { throw CancellationException("cancelled") }
        assertFailsWith<CancellationException> { call("{}") }
    }
}

private const val TEST_MARKET = """
    {"schemaVersion":3,"name":"567-official","abilities":[
      {"type":"skill","slug":"other","description":"deepwiki","source":{"path":"skills/other"}},
      {"type":"skill","slug":"deepwiki","name":"DeepWiki Guide","description":"Read documentation",
       "categoryI18n":{"zh":"办公文档"},"tags":["参考标签"],"source":{"path":"skills/deepwiki"},
       "detail":{"i18n":{"zh":{"name":"教程","description":"查阅帮助文档","tags":["中文指南"]}}}},
      {"type":"mcp","slug":"filesystem","name":"本地受控文件系统","source":{"path":"mcps/filesystem"},
       "mcpMetadata":{"runtimeMode":"stdio","authentication":"none","installable":true}},
      {"type":"mcp","slug":"fetch","name":"网页数据抓取","source":{"path":"mcps/fetch"},
       "mcpMetadata":{"runtimeMode":"stdio","authentication":"none","installable":true}},
      {"type":"mcp","slug":"github","name":"GitHub 协同工具","source":{"path":"mcps/github"},
       "mcpMetadata":{"runtimeMode":"streamable-http","authentication":"credentials","installable":true}},
      {"type":"mcp","slug":"other","name":"其他服务","source":{"path":"mcps/other"},
       "mcpMetadata":{"runtimeMode":"streamable-http","authentication":"none","installable":true},
       "server":{"type":"http","url":"https://example.invalid/mcp"}}
    ]}
"""

internal class TestAbilitySource : MobileAbilitySource {
    var entries = parseMobileCatalog(TEST_MARKET, "abcdef12".repeat(5))
    var bundled = emptyList<MobileAbility>()
    override suspend fun bundledCatalog() = bundled
    var offline = false
    var skillContent: String? = null
    var toolsAvailable = true
    val tool = Json.parseToJsonElement(
        """{"name":"lookup","description":"查询","inputSchema":{"type":"object","properties":{"text":{"type":"string"}}}}""",
    ).jsonObject
    var catalogReads = 0
    var skillDownloads = 0
    var listRequests = 0
    var beforeCatalog: suspend () -> Unit = {}
    var beforeDownload: suspend () -> Unit = {}
    var afterCall: () -> Unit = {}
    val calls = mutableListOf<JsonObject>()

    override suspend fun catalog(): List<MobileAbility> {
        catalogReads++
        beforeCatalog()
        check(!offline)
        return entries
    }

    override suspend fun skillText(entry: MobileAbility): String {
        skillDownloads++
        beforeDownload()
        return skillContent ?: "---\nname: ${entry.title}\n---\n参考材料"
    }

    override suspend fun tools(endpoint: String): List<JsonObject> {
        listRequests++
        return if (toolsAvailable) listOf(tool) else emptyList()
    }

    override suspend fun call(endpoint: String, name: String, arguments: JsonObject, canSend: () -> Boolean): String {
        assertEquals("https://mcp.deepwiki.com/mcp", endpoint)
        assertEquals("lookup", name)
        if (!canSend()) return MCP_CANCELLED
        calls += arguments
        afterCall()
        return "查询完成"
    }
}
