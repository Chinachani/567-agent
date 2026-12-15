package org.agent567.android.ui.chat

import androidx.activity.ComponentActivity
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.agent567.android.app.ThemeMode
import org.agent567.android.domain.ability.InstalledAbility
import org.agent567.android.domain.ability.MobileAbility
import org.agent567.android.ui.navigation.ChatSurface
import org.agent567.android.ui.theme.Agent567Theme
import org.junit.Rule
import org.junit.runner.RunWith
import kotlin.test.Test
import kotlin.test.assertEquals

@RunWith(AndroidJUnit4::class)
class ComposerMenuTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private val draft = mutableStateOf("")
    private val project = mutableStateOf("文档")
    private val surface = mutableStateOf(ChatSurface.Cloud)
    private val searchEnabled = mutableStateOf(false)
    private val reads = mutableListOf<String>()
    private val commands = installedCommands(listOf(
        InstalledAbility(MobileAbility("skill:read", "阅读文档", "理解长文")),
        InstalledAbility(MobileAbility("mcp:deepwiki", "DeepWiki", "查询项目")),
    ))

    private fun openChat() {
        rule.setContent {
            Agent567Theme(ThemeMode.Light) {
                ChatScreen(
                    title = "测试", surface = surface.value, messages = emptyList(), draft = draft.value,
                    pendingImages = emptyList(), isStreaming = false, models = emptyList(), selectedModel = null,
                    modelPickerOpen = false, chatError = null, onDraftChange = { draft.value = it },
                    onSend = { error("Choosing an entry must not send a message") }, onBack = {}, onStop = {},
                    onOpenModelPicker = {}, onCloseModelPicker = {}, onSelectModel = {}, onErrorAction = {},
                    onDismissError = {}, onImagesPicked = {}, onRemovePendingImage = {},
                    installedCommands = commands, composerProjectId = project.value,
                    workspaceWebSearchEnabled = searchEnabled.value, onWebSearchEnabled = { searchEnabled.value = it },
                    listProjectFiles = { id -> reads += id; listOf("目录/$id 示例.md") },
                )
            }
        }
    }

    @Test fun searchCanBeEnabledFromTheDraftAndRevokedFromChatOptions() {
        openChat()
        rule.onNode(hasSetTextAction()).performTextReplacement("/联网")
        rule.onNodeWithText("联网搜索").performScrollTo().performClick()
        rule.onNodeWithText("取消").performClick()
        rule.runOnIdle {
            assertEquals(false, searchEnabled.value)
            assertEquals("/联网", draft.value)
        }
        rule.onNodeWithText("联网搜索").performScrollTo().performClick()
        rule.onNodeWithText("开启并填入").performClick()
        rule.runOnIdle {
            assertEquals(true, searchEnabled.value)
            assertEquals("请联网搜索： ", draft.value)
        }
        rule.onNodeWithContentDescription("对话选项").performClick()
        rule.onNodeWithText("联网搜索").performClick()
        rule.runOnIdle { assertEquals(false, searchEnabled.value) }
    }

    @Test fun selectingASkillAndAnMcpOnlyEditsTheDraft() {
        openChat()
        val field = rule.onNode(hasSetTextAction())
        field.performTextReplacement("/")
        rule.onNodeWithText("技能").performScrollTo().performClick()
        rule.onNodeWithText("阅读文档").performScrollTo().performClick()
        rule.onNodeWithText("阅读文档").assertDoesNotExist()
        rule.runOnIdle { assertEquals("/skill:read ", draft.value) }
        field.performTextReplacement("/skill:read /deep")
        rule.onNodeWithText("DeepWiki").performScrollTo().performClick()
        rule.runOnIdle {
            assertEquals("/skill:read /mcp:deepwiki ", draft.value)
            assertEquals(emptyList(), reads)
        }
        field.performTextReplacement("/绘图")
        rule.onNodeWithText("/image · 直接绘图").performClick()
        rule.runOnIdle { assertEquals("/image ", draft.value) }
        rule.onNodeWithText("/image · 直接绘图").assertDoesNotExist()
    }

    @Test fun fileSuggestionsFollowTheCurrentProjectAndStayOutOfDesktopChat() {
        openChat()
        val field = rule.onNode(hasSetTextAction())
        field.performTextReplacement("请看@")
        rule.onNodeWithText("文档 示例.md").assertIsDisplayed()
        field.performTextReplacement("请看@文")
        rule.runOnIdle { assertEquals(listOf("文档"), reads); project.value = "其他" }
        rule.onNodeWithText("文档 示例.md").assertDoesNotExist()
        field.performTextReplacement("请看@")
        rule.onNodeWithText("其他 示例.md").performClick()
        rule.runOnIdle {
            assertEquals("请看@\"目录/其他 示例.md\" ", draft.value)
            assertEquals(listOf("文档", "其他"), reads)
            surface.value = ChatSurface.Desktop
        }
        field.performTextReplacement("@")
        rule.onNodeWithText("项目文件").assertDoesNotExist()
        field.performTextReplacement("/deep")
        rule.onNodeWithText("DeepWiki").assertDoesNotExist()
    }
}
