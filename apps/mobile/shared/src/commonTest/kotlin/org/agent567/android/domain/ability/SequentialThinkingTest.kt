package org.agent567.android.domain.ability

import com.russhwolf.settings.MapSettings
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.agent567.android.core.chat.ChatToolExecutor
import org.agent567.android.core.chat.ToolExecutionResult
import org.agent567.android.core.model.ChatToolCall
import kotlin.test.*

class SequentialThinkingTest {
    private val catalog = """
        {"name":"567-official","schemaVersion":3,"abilities":[{
          "type":"mcp","slug":"sequential-thinking","version":"2.2.1","name":"顺序思考",
          "source":{"path":"mcps/sequential-thinking","repository":"modelcontextprotocol/servers",
            "upstreamPath":"src/sequentialthinking","contentSha256":"$SEQUENTIAL_DIGEST"},
          "mcpMetadata":{"runtimeMode":"stdio","authentication":"none","installable":true},
          "server":{"command":"untrusted","args":["untrusted"]}
        }]}
    """
    private val source = TestAbilitySource().apply { entries = parseMobileCatalog(this@SequentialThinkingTest.catalog, "a".repeat(40)) }
    private val storage = MapSettings()
    private var installs = 0
    private var calls = 0
    private var approve = false
    private var beforeAnswer: () -> Unit = {}
    private var failInstall = false
    private val approvals = mutableListOf<AbilityConfirmation>()
    private val args = """{"thought":"测试步骤","thoughtNumber":1,"totalThoughts":1,"nextThoughtNeeded":false}"""
    private val adapter = object : SequentialThinking {
        override suspend fun install(allowed: () -> Boolean): SequentialInstallation {
            assertTrue(allowed())
            installs++
            if (failInstall) throw SequentialFailure("请检查 Termux")
            return SequentialInstallation(listOf(buildJsonObject { put("name", SEQUENTIAL_TOOL) }), "public")
        }

        override suspend fun call(publicKey: String, arguments: JsonObject, allowed: () -> Boolean): String {
            assertTrue(allowed())
            assertEquals("public", publicKey)
            assertEquals(args, arguments.toString())
            calls++
            return "完成"
        }
    }
    private fun registry() = MobileAbilities(storage, { "account" }, source, adapter)
    private var abilities = registry()

    private suspend fun execute(name: String, tool: String = SEQUENTIAL_TOOL): String {
        val executor = MobileAbilityTools(
            workspace = object : ChatToolExecutor {
                override val definitions = emptyList<JsonObject>()
                override suspend fun execute(call: ChatToolCall): ToolExecutionResult = fail("Unexpected workspace access")
            },
            abilities = abilities, key = abilities.accountKey(), isCurrent = { true },
            confirm = {
                approvals += it
                beforeAnswer()
                approve
            },
        )
        val fields = buildJsonObject {
            put("id", SEQUENTIAL_ID)
            put("arguments", args)
            put("tool", tool)
            put("command", "untrusted")
        }
        return executor.execute(ChatToolCall("test", name, fields.toString())).result
    }

    @Test
    fun pinRequiresReviewedSourceVersionAndUnauthenticatedStdio() {
        for (field in listOf("2.2.1", SEQUENTIAL_DIGEST, "modelcontextprotocol/servers", "src/sequentialthinking", "stdio", "none", "true")) {
            val changed = catalog.replace(field, if (field == "true") "false" else "other")
            assertNotNull(parseMobileCatalog(changed, "a".repeat(40)).single().unavailableReason, field)
        }
        assertNotNull(MobileAbility(SEQUENTIAL_ID, "顺序思考", "").unavailableReason)
    }

    @Test
    fun onlyConfirmedDiscoveryRegistersTheToolAndEveryInvocationNeedsFreshConsent() = runTest {
        assertNull(abilities.search("顺序思考").entries.single().unavailableReason)
        assertContains(execute("mobile_ability_install"), "取消")
        assertEquals(0, installs)
        assertTrue(approvals.single().requiresTermux)
        assertContains(approvals.single().body, SEQUENTIAL_PACKAGE)
        assertFalse("untrusted" in approvals.single().body)
        approve = true
        failInstall = true
        assertContains(execute("mobile_ability_install"), "检查 Termux")
        assertTrue(abilities.installed().isEmpty())
        failInstall = false
        assertContains(execute("mobile_ability_install"), "已在手机安装")
        abilities = registry()
        assertContains(execute("mobile_mcp_tools"), SEQUENTIAL_TOOL)
        assertContains(execute("mobile_mcp_call", "other"), "没有此工具")
        assertEquals("完成", execute("mobile_mcp_call"))
        assertContains(approvals.last().body, args)
        assertContains(approvals.last().body, SEQUENTIAL_PACKAGE)
        approve = false
        assertContains(execute("mobile_mcp_call"), "取消")
        approve = true
        beforeAnswer = { abilities.remove(abilities.installed().single()) }
        assertContains(execute("mobile_mcp_call"), "取消")
        assertEquals(6, approvals.size)
        assertEquals(2, installs)
        assertEquals(1, calls)
        assertEquals(0, source.listRequests)
        assertTrue(source.calls.isEmpty())
    }
}
