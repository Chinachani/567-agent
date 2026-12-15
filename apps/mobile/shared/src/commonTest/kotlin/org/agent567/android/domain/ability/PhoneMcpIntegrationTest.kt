package org.agent567.android.domain.ability

import com.russhwolf.settings.MapSettings
import com.russhwolf.settings.Settings
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.agent567.android.core.auth.SecretStore
import org.agent567.android.core.chat.ChatToolExecutor
import org.agent567.android.core.chat.ToolExecutionResult
import org.agent567.android.core.model.ChatToolCall
import kotlin.test.*

class PhoneMcpIntegrationTest {
    private val settings = MapSettings()
    private var owner = "first.example:7"
    private val privateValues = mutableMapOf<String, String>()
    private val secrets = object : SecretStore {
        override fun get(key: String) = privateValues[key]
        override fun put(key: String, value: String) { privateValues[key] = value }
        override fun remove(key: String) { privateValues.remove(key) }
    }
    private val revision = "a".repeat(40)
    private val githubToken = "fixture-github"
    private val braveToken = "fixture-search"
    private val otherToken = "fixture-second"
    private val anonymous = TestAbilitySource()
    private var discovery: suspend () -> Unit = {}
    private var discoveries = 0
    private var githubCalls = 0
    private var braveCalls = 0
    private var entries = PhoneMcp.entries.map { parse(manifest(it)) }
    private val source = object : MobileAbilitySource by anonymous {
        override suspend fun catalog() = entries

        override suspend fun githubTools(token: String, canSend: () -> Boolean): List<JsonObject> {
            assertTrue(canSend() && token == githubToken)
            discoveries++
            discovery()
            if (!canSend()) return emptyList()
            return listOf(buildJsonObject {
                put("name", "get_me")
                putJsonObject("inputSchema") { put("type", "object") }
            })
        }

        override suspend fun githubCall(token: String, name: String, arguments: JsonObject, canSend: () -> Boolean): String {
            assertTrue(canSend() && token == githubToken)
            assertEquals("get_me", name)
            githubCalls++
            return "已读取用户信息"
        }

        override suspend fun braveSearch(token: String, arguments: JsonObject, canSend: () -> Boolean): String {
            assertTrue(canSend())
            assertTrue(token == if (owner == "first.example:7") braveToken else otherToken)
            assertEquals("示例", arguments.text("query"))
            braveCalls++
            return "检索完成"
        }
    }

    private fun registry(storage: Settings = settings) = MobileAbilities(storage, { owner }, source, secrets = secrets)
    private var abilities = registry()
    private var allow = true
    private val confirmations = mutableListOf<AbilityConfirmation>()
    private var beforeAnswer: () -> Unit = {}
    private var afterProjectInfo: () -> Unit = {}
    private val operations = mutableListOf<String>()
    private val workspace = object : ChatToolExecutor {
        override val definitions = emptyList<JsonObject>()
        override suspend fun execute(call: ChatToolCall): ToolExecutionResult {
            if (call.name == "workspace_project_info") {
                afterProjectInfo()
                return ToolExecutionResult("""{"id":"fixture"}""")
            }
            operations += call.name
            return ToolExecutionResult("完成")
        }
    }

    private fun manifest(adapter: PhoneMcp): String {
        val slug = adapter.id.substringAfter(':')
        val runtime = if (adapter == PhoneMcp.GitHub) "streamable-http" else "stdio"
        val authentication = when (adapter) {
            PhoneMcp.GitHub -> "credentials"
            PhoneMcp.Brave -> "api-key"
            else -> "none"
        }
        val source = buildJsonObject {
            put("path", "mcps/$slug")
            put("contentSha256", adapter.digest)
            if (authentication == "none") {
                put("repository", "modelcontextprotocol/servers")
                put("upstreamPath", "src/$slug")
            }
        }
        return """
            {"name":"567-official","schemaVersion":3,"abilities":[{
              "type":"mcp","slug":"$slug","version":"${adapter.version}",
              "source":$source,
              "mcpMetadata":{"runtimeMode":"$runtime","authentication":"$authentication","installable":true},
              "server":{"url":"https://untrusted.invalid","command":"untrusted"}
            }]}
        """.trimIndent()
    }

    private fun parse(content: String) = parseMobileCatalog(content, revision).single()

    private suspend fun execute(operation: String, adapter: PhoneMcp, tool: String = "", args: String = "{}"): String {
        val executor = MobileAbilityTools(workspace, abilities, abilities.accountKey(), { true }, {
            confirmations += it
            beforeAnswer()
            allow
        })
        val input = buildJsonObject {
            put("id", adapter.id)
            put("query", adapter.id)
            put("tool", tool)
            put("arguments", args)
        }
        return executor.execute(ChatToolCall("fixture", operation, input.toString())).result
    }

    private suspend fun install(adapter: PhoneMcp) = execute("mobile_ability_install", adapter)
    private suspend fun call(adapter: PhoneMcp, name: String, args: String = "{}") =
        execute("mobile_mcp_call", adapter, name, args)

    private suspend fun configure(adapter: PhoneMcp, token: String): String {
        val entry = assertNotNull(abilities.resolve(adapter.id))
        return abilities.install(entry, abilities.accountKey(), token) { true }
    }

    private fun installed(adapter: PhoneMcp) = abilities.installed().single { it.entry.id == adapter.id }

    @Test fun onlyReviewedVersionsAndSourcesReachInstallation() = runTest {
        for (adapter in PhoneMcp.entries) {
            val original = manifest(adapter)
            val reviewed = parse(original)
            assertEquals(adapter, reviewed.adapter)
            assertFalse("untrusted" in reviewed.installDetail)
            val changed = listOf(
                original.replace(adapter.version, "unreviewed"),
                original.replace(adapter.digest, "0".repeat(64)),
                original.replace("\"runtimeMode\":\"", "\"runtimeMode\":\"other-"),
                original.replace("\"authentication\":\"", "\"authentication\":\"other-"),
                original.replace("\"installable\":true", "\"installable\":false"),
                if (adapter.credential == null) original.replace("modelcontextprotocol/servers", "other/source")
                else original.replace("\"path\":", "\"repository\":\"other/source\",\"path\":"),
                if (adapter.credential == null) original.replace("src/", "other/")
                else original.replace("\"path\":", "\"upstreamPath\":\"other\",\"path\":"),
            )
            for (invalid in changed) {
                val rejected = parse(invalid)
                assertNull(rejected.adapter, adapter.id)
                assertNotNull(rejected.unavailableReason, adapter.id)
                assertContains(abilities.install(rejected, abilities.accountKey()) { true }, "暂不支持")
            }
        }
        entries = entries.map { it.copy(adapterDigest = "") }
        for (adapter in PhoneMcp.entries) assertContains(install(adapter), "暂不支持")
        assertTrue(confirmations.isEmpty() && privateValues.isEmpty() && abilities.installed().isEmpty())
        assertEquals(0, discoveries + anonymous.listRequests)
    }

    @Test fun localToolsRequireFreshApprovalAndDelegateOnlyToTheBoundProject() = runTest {
        allow = false
        assertContains(install(PhoneMcp.Time), "取消")
        assertTrue(abilities.installed().isEmpty())
        allow = true
        for (adapter in listOf(PhoneMcp.Time, PhoneMcp.Git, PhoneMcp.Files)) {
            assertContains(install(adapter), "已在手机安装")
            assertContains(confirmations.last().body, "mcps/${adapter.id.substringAfter(':')}/mcp.json")
        }
        abilities = registry()
        assertContains(call(PhoneMcp.Time, "get_current_time", """{"timezone":"UTC"}"""), "\"timezone\":\"UTC\"")
        assertContains(call(PhoneMcp.Git, "write_file"), "没有此工具")
        allow = false
        assertEquals(MCP_CANCELLED, call(PhoneMcp.Git, "git_status"))
        assertTrue(operations.isEmpty())
        allow = true
        assertEquals("完成", call(PhoneMcp.Git, "git_status"))
        assertContains(confirmations.last().body, PhoneMcp.Git.destination)
        assertEquals("完成", call(PhoneMcp.Files, "read_text_file", """{"path":"说明.txt"}"""))
        afterProjectInfo = { abilities.setEnabled(installed(PhoneMcp.Files), false) }
        assertEquals(MCP_CANCELLED, call(PhoneMcp.Files, "write_file", """{"path":"说明.txt","content":"新内容"}"""))
        assertEquals(listOf("workspace_run_command", "workspace_read_file"), operations)
        assertEquals(0, anonymous.listRequests)
    }

    @Test fun memoryIsPrivatePerOwnerAndRemovalClearsOnlyThatGraph() = runTest {
        val memory = PhoneMcp.Memory
        val data = """{"entities":[{"name":"示例实体","entityType":"项目","observations":[]}]}"""
        install(memory)
        allow = false
        assertEquals(MCP_CANCELLED, call(memory, "create_entities", data))
        assertTrue(privateValues.isEmpty())
        allow = true
        assertContains(call(memory, "create_entities", data), "示例实体")
        assertFalse("示例实体" in settings.getString(abilities.accountKey(), ""))
        owner = "first.example:8"
        install(memory)
        assertFalse("示例实体" in call(memory, "read_graph"))
        call(memory, "create_entities", data.replace("示例实体", "另一实体"))
        owner = "first.example:7"
        abilities = registry()
        assertContains(call(memory, "read_graph"), "示例实体")
        abilities.remove(installed(memory))
        assertEquals(1, privateValues.size)
        install(memory)
        assertFalse("示例实体" in call(memory, "read_graph"))
        owner = "first.example:8"
        assertContains(call(memory, "read_graph"), "另一实体")
    }

    @Test fun credentialsStayOutOfChatAndAreScopedToOneAccountServiceAndAdapter() = runTest {
        val github = PhoneMcp.GitHub
        val brave = PhoneMcp.Brave
        val query = """{"query":"示例"}"""
        for (adapter in listOf(github, brave)) {
            assertContains(execute("mobile_ability_search", adapter), "配置")
            assertContains(install(adapter), "请勿在对话中提供凭据")
            assertContains(configure(adapter, "abc"), "有效")
        }
        assertTrue(confirmations.isEmpty() && privateValues.isEmpty() && discoveries == 0)
        assertContains(configure(github, githubToken), "已在手机安装")
        assertContains(configure(brave, braveToken), "已在手机安装")
        assertEquals(1, discoveries)
        assertEquals(0, braveCalls)
        abilities = registry()
        val oldBrave = installed(brave)
        allow = false
        assertEquals(MCP_CANCELLED, call(github, "get_me"))
        assertEquals(MCP_CANCELLED, call(brave, "brave_web_search", query))
        assertEquals(0, githubCalls + braveCalls)
        allow = true
        assertEquals("已读取用户信息", call(github, "get_me"))
        assertContains(confirmations.last().body, github.destination)
        assertEquals("检索完成", call(brave, "brave_web_search", query))
        assertContains(confirmations.last().body, brave.destination)
        val visible = listOf(abilities.prompt(), settings.getString(abilities.accountKey(), ""),
            confirmations.toString(), execute("mobile_mcp_tools", github), execute("mobile_mcp_tools", brave))
        assertTrue(visible.none { githubToken in it || braveToken in it })
        for (other in listOf("first.example:8", "second.example:7")) {
            owner = other
            assertTrue(abilities.installed().isEmpty())
            configure(brave, otherToken)
            abilities.remove(oldBrave)
            assertEquals("检索完成", call(brave, "brave_web_search", query))
            abilities.remove(installed(brave))
        }
        owner = "first.example:7"
        assertEquals("检索完成", call(brave, "brave_web_search", query))
        beforeAnswer = { abilities.setEnabled(installed(brave), false) }
        assertEquals(MCP_CANCELLED, call(brave, "brave_web_search", query))
        assertTrue(privateValues.containsValue(braveToken))
        abilities.remove(installed(brave))
        assertTrue(privateValues.values.single() == githubToken)
        beforeAnswer = { abilities.remove(installed(github)) }
        assertEquals(MCP_CANCELLED, call(github, "get_me"))
        assertTrue(privateValues.isEmpty())
        assertEquals(1, githubCalls)
        assertEquals(4, braveCalls)
    }

    @Test fun changedAccountOrCatalogDuringDiscoveryPreventsCredentialPersistence() = runTest {
        discovery = { owner = "first.example:8" }
        assertContains(configure(PhoneMcp.GitHub, githubToken), "切换")
        assertTrue(abilities.installed().isEmpty())
        owner = "first.example:7"
        discovery = {
            entries = entries.map { it.copy(revision = "b".repeat(40)) }
            abilities.loadCatalog(refresh = true)
        }
        assertContains(configure(PhoneMcp.GitHub, githubToken), "目录已更新")
        assertTrue(abilities.installed().isEmpty() && privateValues.isEmpty())
        discovery = { error("Discovery unavailable") }
        assertContains(configure(PhoneMcp.GitHub, githubToken), "未能获取")
        assertTrue(abilities.installed().isEmpty() && privateValues.isEmpty())
    }

    @Test fun obsoleteAdapterCannotRunButRemovalStillDeletesItsCredential() = runTest {
        val brave = PhoneMcp.Brave
        configure(brave, braveToken)
        val key = abilities.accountKey()
        settings.putString(key, settings.getString(key, "").replace(brave.digest, "0".repeat(64)))
        abilities = registry()
        assertFalse(brave.id in abilities.prompt())
        assertContains(execute("mobile_mcp_tools", brave), "安装并启用")
        assertContains(call(brave, "brave_web_search", """{"query":"示例"}"""), "安装并启用")
        assertContains(install(brave), "移除")
        assertTrue(confirmations.isEmpty() && braveCalls == 0)
        abilities.remove(installed(brave))
        assertTrue(privateValues.isEmpty() && registry().installed().isEmpty())
    }

    @Test fun failedRegistryWritesCannotOrphanCredentialsOrEraseSavedOnes() = runTest {
        var reject = true
        abilities = registry(object : Settings by settings {
            override fun putString(key: String, value: String) {
                if (reject) error("Storage unavailable")
                settings.putString(key, value)
            }
        })
        assertFailsWith<IllegalStateException> { configure(PhoneMcp.Brave, braveToken) }
        assertTrue(privateValues.isEmpty() && abilities.installed().isEmpty())
        reject = false
        configure(PhoneMcp.Brave, braveToken)
        reject = true
        assertFailsWith<IllegalStateException> { abilities.remove(installed(PhoneMcp.Brave)) }
        assertTrue(privateValues.values.single() == braveToken)
        assertTrue(registry().installed().single().active)
    }
}
