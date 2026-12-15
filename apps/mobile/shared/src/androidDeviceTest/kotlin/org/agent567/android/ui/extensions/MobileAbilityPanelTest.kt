package org.agent567.android.ui.extensions

import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.russhwolf.settings.MapSettings
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.agent567.android.app.ThemeMode
import org.agent567.android.core.auth.SettingsSecretStore
import org.agent567.android.domain.ability.BundledSkill
import org.agent567.android.domain.ability.MobileAbilities
import org.agent567.android.domain.ability.MobileAbility
import org.agent567.android.domain.ability.MobileAbilitySource
import org.agent567.android.domain.ability.PhoneMcp
import org.agent567.android.domain.ability.SKILL_LIMIT
import org.agent567.android.domain.ability.TestAbilitySource
import org.agent567.android.ui.theme.Agent567Theme
import org.junit.Rule
import org.junit.runner.RunWith
import kotlin.test.*

@RunWith(AndroidJUnit4::class)
class MobileAbilityPanelTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private var owner by mutableStateOf("first")
    private val source = TestAbilitySource()
    private val settings = MapSettings()
    private val privateData = MapSettings()
    private var githubRequests = 0
    private var beforeGithub: suspend () -> Unit = {}
    private val services = object : MobileAbilitySource by source {
        override suspend fun githubTools(token: String, canSend: () -> Boolean): List<JsonObject> {
            check(canSend())
            githubRequests++
            beforeGithub()
            if (!canSend() || token != "mock-github-token") return emptyList()
            return listOf(buildJsonObject {
                put("name", "get_me")
                put("description", "读取当前账号")
                putJsonObject("inputSchema") { put("type", "object") }
            })
        }
    }
    private val registry = MobileAbilities(settings, { owner }, services, secrets = SettingsSecretStore(privateData))

    private fun openAdapter(adapter: PhoneMcp) {
        source.entries = listOf(MobileAbility(
            adapter.id, adapter.name, "桌面版服务说明", revision = "a".repeat(40), adapterDigest = adapter.digest,
        ))
        openPanel()
        rule.onNodeWithText("MCP").performScrollTo().performClick()
    }

    private fun enterCredential(value: String) {
        val field = rule.onNode(hasSetTextAction() and hasAnyAncestor(isDialog()))
        field.assert(SemanticsMatcher.keyIsDefined(SemanticsProperties.Password))
        field.performScrollTo().assertIsDisplayed().performTextInput(value)
        field.performImeAction()
        rule.onNodeWithText("保存并启用").assertIsDisplayed().assertIsEnabled()
        rule.onNodeWithText("取消").assertIsDisplayed()
    }

    private fun openPanel() {
        rule.setContent {
            Agent567Theme(ThemeMode.Light) {
                ExtensionsScreen(
                    registry = registry, projectCount = 0, webSearchEnabled = false, onWebSearchEnabled = {}, aiWriteEnabled = false,
                    aiExecuteEnabled = false, onlineDeviceCount = 0, onBack = {}, onOpenWorkspace = {},
                    onOpenDevices = {}, onOpenSettings = {},
                )
            }
        }
        rule.onNodeWithText("添加").performClick()
    }

    @Test
    fun browseMcpShowsPhoneRestrictionsAndChineseSearchFindsInstallableSkills() {
        openPanel()
        rule.onNodeWithText("MCP").performScrollTo().performClick()
        rule.onNodeWithText("本地受控文件系统").performScrollTo().assertIsDisplayed()
        rule.onNodeWithText("仅浏览 · 此版本尚未通过手机适配校验").performScrollTo().assertIsDisplayed()
        rule.onNodeWithText("手机暂未接入网页抓取", substring = true).performScrollTo().assertIsDisplayed()
        rule.onNodeWithText("此版本尚未通过手机适配校验，需要凭据", substring = true).performScrollTo().assertIsDisplayed()
        rule.onNodeWithContentDescription("配置 GitHub 协同工具").assertDoesNotExist()
        rule.onNodeWithContentDescription("安装 GitHub 协同工具").assertDoesNotExist()
        rule.onNodeWithContentDescription("安装 本地受控文件系统").assertDoesNotExist()
        rule.onNodeWithContentDescription("安装 DeepWiki").assertExists()
        rule.onNodeWithText("仅看手机可用").performScrollTo().assertIsOff().performClick()
        rule.onNodeWithText("仅浏览", substring = true).assertDoesNotExist()
        rule.onNodeWithContentDescription("安装 DeepWiki").assertExists()
        rule.onNodeWithText("技能").performScrollTo().performClick()
        rule.onNode(hasSetTextAction()).performScrollTo().performTextInput("办公文档 中文指南")
        rule.onNode(hasSetTextAction()).performImeAction()
        rule.onNodeWithContentDescription("安装 教程").performScrollTo().performClick()
        rule.onNode(hasText("567 官方能力库", substring = true) and hasAnyAncestor(isDialog())).assertExists()
        rule.runOnIdle {
            assertTrue(registry.installed().isEmpty())
            assertEquals(0, source.listRequests)
            assertEquals(0, source.skillDownloads)
        }
        rule.onNode(hasText("安装") and hasAnyAncestor(isDialog())).performClick()
        rule.onNodeWithContentDescription("启用 教程").assertIsOn()
        rule.runOnIdle { assertEquals(1, source.skillDownloads) }
    }

    @Test
    fun anOversizedSkillExplainsTheLimitWithoutOfferingInstallation() {
        val pin = BundledSkill("a".repeat(64), "b".repeat(40), SKILL_LIMIT + 1)
        val guide = source.entries.single { it.id == "skill:deepwiki" }
        source.entries = listOf(guide.copy(bundledSkill = pin))
        openPanel()
        rule.onNodeWithText("技能").performScrollTo().performClick()
        rule.onNodeWithText("教程").performScrollTo().assertIsDisplayed()
        rule.onNodeWithText("仅浏览 · SKILL.md 超过手机端 48 KiB 上限").performScrollTo().assertIsDisplayed()
        rule.onNodeWithContentDescription("安装 教程").assertDoesNotExist()
    }

    @Test
    fun phoneFilterResetsPaginationAndKeepsTheQueryAndKind() {
        val guide = source.entries.single { it.id == "skill:deepwiki" }
        val oversized = BundledSkill("a".repeat(64), "b".repeat(40), SKILL_LIMIT + 1)
        source.entries = (1..14).map { guide.copy(id = "skill:guide-$it", title = "指南 $it") } +
            guide.copy(title = "指南大文件", bundledSkill = oversized) + guide.copy(id = "skill:unrelated", title = "其他", keywords = "")
        openPanel()
        rule.onNodeWithText("技能").performScrollTo().performClick()
        val search = rule.onNode(hasSetTextAction())
        search.performScrollTo().performTextInput("指南")
        search.performImeAction()
        rule.onNodeWithContentDescription("下一页").performScrollTo().performClick()
        rule.onNodeWithText("2 / 2 页 · 15 项").assertExists()
        rule.onNodeWithText("指南大文件").assertExists()
        rule.onNodeWithText("仅看手机可用").performScrollTo().performClick()
        rule.onNodeWithText("1 / 2 页 · 14 项").assertExists()
        rule.onNodeWithText("技能").assertIsSelected()
        rule.onNodeWithContentDescription("下一页").performScrollTo().performClick()
        rule.onNodeWithText("指南 14").assertExists()
        rule.onNodeWithText("指南大文件").assertDoesNotExist()
        rule.onNodeWithText("仅看手机可用").performScrollTo().assertIsOn().performClick()
        rule.onNodeWithText("1 / 2 页 · 15 项").assertExists()
        rule.runOnIdle { assertEquals(1, source.catalogReads) }
    }

    @Test
    fun gitShowsThePhoneProjectAndTermuxRequirementsBeforeInstallation() {
        openAdapter(PhoneMcp.Git)
        rule.onNodeWithText("桌面版服务说明", substring = true).assertDoesNotExist()
        rule.onNodeWithContentDescription("安装 Git").performScrollTo().performClick()
        val inDialog = hasAnyAncestor(isDialog())
        rule.onNode(inDialog and hasText("查看项目的 Git 状态", substring = true)).assertExists()
        rule.onNode(inDialog and hasText("共享目录", substring = true)).assertExists()
        rule.onNode(inDialog and hasText("在 Termux 安装 Git", substring = true)).assertExists()
        rule.onNode(inDialog and hasText("允许 AI 执行项目命令", substring = true)).assertExists()
        rule.onNode(inDialog and hasText("每次调用都需要你确认", substring = true)).assertExists()
        rule.onNodeWithText("取消").performClick()
        rule.runOnIdle { assertTrue(registry.installed().isEmpty()) }
    }

    @Test
    fun githubVerifiesBeforeSavingAndClearsRejectedAndCancelledInput() {
        openAdapter(PhoneMcp.GitHub)
        val configure = rule.onNodeWithContentDescription("配置 GitHub")
        configure.performScrollTo().performClick()
        rule.onNode(hasText("获取只读工具", substring = true) and hasAnyAncestor(isDialog())).assertExists()
        rule.onNodeWithText(PhoneMcp.GitHub.destination, substring = true).assertExists()
        enterCredential("discard-this-token")
        rule.onNodeWithText("取消").performClick()
        rule.runOnIdle {
            assertEquals(0, githubRequests)
            assertTrue(privateData.keys.isEmpty())
        }
        configure.performScrollTo().performClick()
        rule.onNodeWithText("保存并启用").assertIsNotEnabled()
        enterCredential("rejected-token")
        rule.onNodeWithText("保存并启用").performClick()
        rule.onNodeWithText("未能获取只读工具", substring = true).performScrollTo().assertIsDisplayed()
        rule.onNodeWithText("保存并启用").assertIsNotEnabled()
        rule.runOnIdle {
            assertEquals(1, githubRequests)
            assertTrue(privateData.keys.isEmpty())
            assertTrue(registry.installed().isEmpty())
        }
        enterCredential("mock-github-token")
        rule.onNodeWithText("保存并启用").performClick()
        rule.onNodeWithContentDescription("启用 GitHub").assertIsOn()
        rule.onNodeWithText("mock-github-token", substring = true).assertDoesNotExist()
        rule.runOnIdle {
            assertEquals(2, githubRequests)
            assertEquals("mock-github-token", privateData.getStringOrNull(privateData.keys.single()))
            assertFalse("mock-github-token" in settings.getString(registry.accountKey(), ""))
        }
    }

    @Test
    fun cancellingGithubVerificationDiscardsThePendingResult() {
        val response = CompletableDeferred<Unit>()
        val cancelled = CompletableDeferred<Unit>()
        beforeGithub = {
            try {
                response.await()
            } finally {
                cancelled.complete(Unit)
            }
        }
        openAdapter(PhoneMcp.GitHub)
        rule.onNodeWithContentDescription("配置 GitHub").performScrollTo().performClick()
        enterCredential("mock-github-token")
        rule.onNodeWithText("保存并启用").performClick()
        rule.onNodeWithText("正在配置…").assertIsNotEnabled()
        rule.onNodeWithText("取消").performClick()
        rule.onNode(isDialog()).assertDoesNotExist()
        rule.runOnIdle {
            assertEquals(1, githubRequests)
            assertTrue(cancelled.isCompleted)
            response.complete(Unit)
            assertTrue(privateData.keys.isEmpty())
            assertTrue(registry.installed().isEmpty())
        }
    }

    @Test
    fun braveInputIsAccountScopedAndOnlyRemovalDeletesTheSavedKey() {
        openAdapter(PhoneMcp.Brave)
        val configure = rule.onNodeWithContentDescription("配置 Brave")
        configure.performScrollTo().performClick()
        rule.onNode(hasText("首次搜索时验证", substring = true) and hasAnyAncestor(isDialog())).assertExists()
        enterCredential("first-account-key")
        rule.runOnIdle { owner = "second" }
        rule.onNode(isDialog()).assertDoesNotExist()
        rule.onNodeWithText("添加").performScrollTo().performClick()
        configure.performScrollTo().performClick()
        rule.onNodeWithText("保存并启用").assertIsNotEnabled()
        enterCredential("short")
        rule.onNodeWithText("保存并启用").performClick()
        rule.onNodeWithText("填写有效的Brave Search API Key", substring = true).performScrollTo().assertIsDisplayed()
        rule.runOnIdle { assertTrue(privateData.keys.isEmpty()) }
        enterCredential("second-account-key")
        rule.onNodeWithText("保存并启用").performClick()
        rule.onNodeWithContentDescription("启用 Brave").assertIsDisplayed().assertIsOn().performClick()
        rule.onNodeWithContentDescription("启用 Brave").assertIsOff()
        rule.onNodeWithText("Brave").performScrollTo().performClick()
        rule.onNodeWithText("移除会删除当前账号保存在这台手机上的 Brave Search API Key", substring = true).assertExists()
        rule.onNodeWithText("second-account-key", substring = true).assertDoesNotExist()
        rule.onNodeWithText("取消").performClick()
        rule.runOnIdle {
            assertEquals(0, githubRequests)
            assertEquals(0, source.listRequests)
            assertEquals("second-account-key", privateData.getStringOrNull(privateData.keys.single()))
            owner = "first"
        }
        rule.onNodeWithContentDescription("启用 Brave").assertDoesNotExist()
        rule.runOnIdle { owner = "second" }
        rule.onNodeWithText("Brave").performScrollTo().performClick()
        rule.onNodeWithText("从手机移除").performClick()
        rule.runOnIdle {
            assertTrue(privateData.keys.isEmpty())
            assertTrue(registry.installed().isEmpty())
        }
    }

    @Test
    fun removingMemoryWarnsBeforeDeletingTheLocalGraph() {
        openAdapter(PhoneMcp.Memory)
        rule.onNodeWithContentDescription("安装 Memory").performScrollTo().performClick()
        rule.onNode(hasText("同一账号的对话共享", substring = true) and hasAnyAncestor(isDialog())).assertExists()
        rule.onNode(hasText("安装") and hasAnyAncestor(isDialog())).performClick()
        rule.runOnIdle {
            val args = Json.parseToJsonElement(
                """{"entities":[{"name":"示例","entityType":"项目","observations":[]}]}""",
            ).jsonObject
            runBlocking { registry.callMcp(registry.installed().single(), "create_entities", args) { true } }
        }
        rule.onNodeWithContentDescription("启用 Memory").performClick()
        rule.onNodeWithText("Memory").performScrollTo().performClick()
        rule.onNodeWithText("永久删除当前账号在这台手机上的全部知识图谱记忆", substring = true).assertIsDisplayed()
        rule.onNodeWithText("取消").performClick()
        rule.runOnIdle { assertContains(privateData.getString(privateData.keys.single(), ""), "示例") }
        rule.onNodeWithText("Memory").performClick()
        rule.onNodeWithText("从手机移除").performClick()
        rule.runOnIdle {
            assertTrue(privateData.keys.isEmpty())
            assertTrue(registry.installed().isEmpty())
        }
    }

    @Test
    fun skillSearchShowsTheExactEntryAndOnlyDownloadsAfterApproval() {
        openPanel()
        rule.onNode(hasSetTextAction()).performScrollTo().performTextInput("skill:deepwiki")
        rule.onNode(hasSetTextAction()).performImeAction()
        val install = rule.onNodeWithContentDescription("安装 教程")
        install.performScrollTo().performClick()
        rule.onNodeWithText("skills/deepwiki/SKILL.md", substring = true).assertExists()
        rule.onNodeWithText("取消").performClick()
        rule.runOnIdle {
            assertEquals(0, source.skillDownloads)
            assertTrue(registry.installed().isEmpty())
        }
        install.performScrollTo().performClick()
        rule.onNode(hasText("安装") and hasAnyAncestor(isDialog())).performClick()
        rule.onNodeWithContentDescription("启用 教程").assertIsDisplayed().assertIsOn().performClick()
        rule.onNodeWithContentDescription("启用 教程").assertIsOff()
        rule.onNodeWithText("教程").performClick()
        rule.onNodeWithText("参考材料", substring = true).assertExists()
        rule.onNodeWithText("从手机移除").performClick()
        rule.runOnIdle {
            assertEquals(1, source.skillDownloads)
            assertTrue(registry.installed().isEmpty())
        }
    }

    @Test
    fun localSearchAndPaginationWorkDuringRefreshAndRetryKeepsTheFilter() {
        val network = CompletableDeferred<Unit>()
        source.bundled = (1..16).map { source.entries.first().copy(id = "skill:local-$it", title = "本地教程 $it") }
        source.beforeCatalog = { network.await() }
        source.offline = true
        openPanel()
        rule.onNodeWithText("技能").performScrollTo().performClick()
        rule.onNode(hasSetTextAction()).performScrollTo().performTextInput("本地教程")
        rule.onNode(hasSetTextAction()).performImeAction()
        rule.onNodeWithContentDescription("下一页").performScrollTo().performClick()
        rule.onNodeWithText("本地教程 13").performScrollTo().assertIsDisplayed()
        rule.runOnIdle {
            assertEquals(1, source.catalogReads)
            network.complete(Unit)
        }
        rule.onNodeWithText("本地目录", substring = true).performScrollTo().assertIsDisplayed()
        rule.runOnIdle {
            source.offline = false
            source.entries = source.bundled + source.entries
        }
        rule.onNodeWithText("重试").performScrollTo().performClick()
        rule.onNodeWithText("本地目录", substring = true).assertDoesNotExist()
        rule.onNodeWithText("2 / 2 页 · 16 项").assertExists()
        rule.onNodeWithContentDescription("清空搜索").performScrollTo().performClick()
        rule.onNodeWithText("1 / 2 页 · 18 项").assertExists()
        rule.onNodeWithContentDescription("上一页").assertIsNotEnabled()
        rule.runOnIdle { assertEquals(2, source.catalogReads) }
    }

    @Test
    fun changingAccountDismissesPendingConsentAndHidesTheOtherAccountsServices() {
        openPanel()
        rule.onNodeWithContentDescription("安装 DeepWiki").performScrollTo().performClick()
        rule.onNodeWithText("https://mcp.deepwiki.com/mcp", substring = true).assertExists()
        rule.runOnIdle { owner = "second" }
        rule.onNode(isDialog()).assertDoesNotExist()
        rule.runOnIdle { assertEquals(0, source.listRequests) }
        rule.onNodeWithText("添加").assertIsDisplayed().performClick()
        rule.onNodeWithContentDescription("安装 DeepWiki").performScrollTo().performClick()
        rule.onNode(hasText("安装") and hasAnyAncestor(isDialog())).performClick()
        rule.onNodeWithContentDescription("启用 DeepWiki").assertIsOn()
        rule.runOnIdle { owner = "first" }
        rule.onNodeWithContentDescription("启用 DeepWiki").assertDoesNotExist()
        rule.runOnIdle { owner = "second" }
        rule.onNodeWithContentDescription("启用 DeepWiki").assertIsOn()
    }
}
