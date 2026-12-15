package org.agent567.android.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.unit.dp
import androidx.compose.ui.test.assertWidthIsAtLeast
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performScrollTo
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.runner.RunWith
import org.agent567.android.app.ThemeMode
import org.agent567.android.core.model.LlmModel
import org.agent567.android.core.model.ChatRole
import org.agent567.android.core.model.ChatQuestion
import org.agent567.android.core.model.ChatQuestionOption
import org.agent567.android.domain.device.ConnectChannel
import org.agent567.android.domain.device.DesktopDevice
import org.agent567.android.domain.device.DeviceStatus
import org.agent567.android.domain.error.UiError
import org.agent567.android.domain.error.UiErrorAction
import org.agent567.android.domain.session.LocalMessage
import org.agent567.android.domain.session.MessageImage
import org.agent567.android.domain.session.MessageStatus
import org.agent567.android.domain.session.PendingQuestion
import org.agent567.android.domain.session.ToolTrace
import org.agent567.android.ui.chat.ChatScreen
import org.agent567.android.ui.chat.MarkdownContent
import org.agent567.android.ui.connect.DeviceDetailScreen
import org.agent567.android.ui.connect.NewConversationScreen
import org.agent567.android.ui.i18n.Str
import org.agent567.android.ui.navigation.ChatSurface
import org.agent567.android.ui.theme.Agent567Theme
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

@RunWith(AndroidJUnit4::class)
class DesktopConversationScreenTest {
    @get:Rule
    val composeRule = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun desktopChatRendersMarkdownToolsAndPendingQuestion() {
        var submitted = false
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                ChatScreen(
                    title = "TEST-DESKTOP",
                    surface = ChatSurface.Desktop,
                    messages = listOf(
                        LocalMessage(
                            id = "assistant-1",
                            sessionId = "session-1",
                            role = ChatRole.Assistant,
                            content =
                                """
                                ## 结果

                                ```kotlin
                                val answer = 42
                                ```

                                | 字段 | 值 |
                                | --- | --- |
                                | 状态 | 完成 |

                                [查看文档](https://example.com)
                                """.trimIndent(),
                            status = MessageStatus.Complete,
                            createdAtEpochMs = 1,
                            toolEvents = listOf(
                                ToolTrace(
                                    phase = "completed",
                                    toolCallId = "call-1",
                                    toolName = "read_file",
                                    arguments = "{\"path\":\"README.md\"}",
                                    phaseLabel = "读取文件内容",
                                ),
                            ),
                        ),
                    ),
                    draft = "",
                    pendingImages = emptyList(),
                    isStreaming = true,
                    models = emptyList(),
                    selectedModel = null,
                    modelPickerOpen = false,
                    chatError = null,
                    onDraftChange = {},
                    onSend = {},
                    onStop = {},
                    onBack = {},
                    onOpenModelPicker = {},
                    onCloseModelPicker = {},
                    onSelectModel = {},
                    onErrorAction = {},
                    onDismissError = {},
                    onImagesPicked = {},
                    onRemovePendingImage = {},
                    pendingQuestion = PendingQuestion(
                        requestId = "request-1",
                        questions = listOf(ChatQuestion("继续执行吗？", "确认", listOf(ChatQuestionOption("继续")))),
                        selections = mapOf("继续执行吗？" to listOf("继续")),
                    ),
                    onToggleQuestionOption = { _, _ -> },
                    onSubmitQuestion = { submitted = true },
                )
            }
        }

        composeRule.onNodeWithContentDescription(Str.copyContent).assertWidthIsAtLeast(48.dp).assertHeightIsAtLeast(48.dp)
        composeRule.onNodeWithText("val answer = 42").performScrollTo().assertIsDisplayed()
        composeRule.waitUntil(5_000) {
            composeRule.onAllNodesWithText("状态", substring = true).fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithText("状态", substring = true).assertExists()
        composeRule.onNodeWithText("查看文档").assertExists()
        composeRule.onNodeWithContentDescription(Str.copy).performScrollTo().performClick()
        composeRule.onNodeWithContentDescription(Str.copied).assertIsDisplayed()
        composeRule.onNode(SemanticsMatcher.keyIsDefined(SemanticsActions.ScrollToIndex)).performScrollToNode(hasText(Str.toolActivity))
        composeRule.onNodeWithText(Str.toolActivity).performClick()
        val fileRow = hasText("读取文件 · README.md · 已完成 · 读取文件内容")
        composeRule.onNode(fileRow and hasContentDescription(Str.showToolDetails))
            .performScrollTo().assertIsDisplayed().performTouchInput { click() }
        composeRule.onNode(fileRow and hasContentDescription(Str.hideToolDetails)).assertIsDisplayed()
        composeRule.onNodeWithText("{\"path\":\"README.md\"}").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("需要你的确认").assertIsDisplayed()
        composeRule.onNodeWithText("继续执行吗？").assertIsDisplayed()
        composeRule.onNodeWithText("提交").assertIsDisplayed().assertIsEnabled()
        composeRule.onNodeWithText("提交").performClick()
        assertTrue(submitted)
    }

    @Test
    fun desktopDetailShowsConnectedStateAndStartsConversation() {
        var started = false
        var removals = 0
        var backed = false
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                DeviceDetailScreen(
                    device =
                        DesktopDevice(
                            id = "desktop-test",
                            name = "TEST-DESKTOP",
                            osLabel = "Android Emulator Relay",
                            host = "wss://relay.example.test/v1/relay/abcdefghijklmnopqrstuvwxyz012345/mobile#resume=fixture",
                            status = DeviceStatus.Online,
                            channel = ConnectChannel.Remote,
                            latencyMs = 12,
                        ),
                    onBack = { backed = true },
                    onDisconnect = { removals++ },
                    onNewChat = { started = true },
                    autoRequestDesktopScreen = false,
                    onOpenCapabilities = {},
                )
            }
        }

        composeRule.onNodeWithText("TEST-DESKTOP").assertIsDisplayed()
        composeRule.onNodeWithText(Str.deviceConnected).assertIsDisplayed()
        composeRule.onNodeWithText(Str.mobileRequestPreview).performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText(Str.startConversation).performScrollTo().performClick()
        assertTrue(started)
        composeRule.onNodeWithText("移除设备").performScrollTo().performClick()
        composeRule.onNodeWithText("删除本机上的配对记录", substring = true).assertIsDisplayed()
        composeRule.runOnIdle { assertEquals(0, removals) }
        composeRule.onNodeWithText(Str.cancel).performClick()
        composeRule.onNodeWithText("确认移除").assertDoesNotExist()
        composeRule.runOnIdle { assertEquals(0, removals) }
        composeRule.onNodeWithText("移除设备").performScrollTo().performClick()
        composeRule.onNodeWithText("确认移除").performClick()
        composeRule.onNodeWithText("确认移除").assertDoesNotExist()
        composeRule.runOnIdle { assertEquals(1, removals) }
        composeRule.onNodeWithContentDescription(Str.back).performClick()
        assertTrue(backed)
    }

    @Test
    fun deviceDetailOffersReconnectOnlyForAnOfflineDeviceWithACallback() {
        val device = mutableStateOf(DesktopDevice("pc", "工作电脑", "Linux", "", DeviceStatus.Offline))
        val canReconnect = mutableStateOf(false)
        var attempts = 0
        val reconnect: () -> Unit = {
            attempts++
            device.value = device.value.copy(status = DeviceStatus.Connecting)
        }
        composeRule.setContent {
            Agent567Theme(ThemeMode.Dark) {
                DeviceDetailScreen(
                    device = device.value,
                    autoRequestDesktopScreen = false,
                    onBack = {},
                    onDisconnect = {},
                    onNewChat = {},
                    onOpenCapabilities = {},
                    onReconnect = if (canReconnect.value) reconnect else null,
                )
            }
        }

        composeRule.onNodeWithText(Str.remoteReconnect).assertDoesNotExist()
        composeRule.runOnIdle {
            canReconnect.value = true
            device.value = device.value.copy(temporary = true)
        }
        composeRule.onNodeWithText(Str.remoteReconnect).assertDoesNotExist()
        composeRule.onNodeWithText(Str.temporaryDesktopHint).assertIsDisplayed()
        composeRule.runOnIdle { device.value = device.value.copy(temporary = false) }
        composeRule.onNodeWithText(Str.remoteReconnect).assertIsDisplayed().performClick()
        composeRule.onNodeWithText(Str.connectingDesktop).assertIsDisplayed()
        composeRule.onNodeWithText(Str.remoteReconnect).assertDoesNotExist()
        composeRule.runOnIdle {
            assertEquals(1, attempts)
            device.value = device.value.copy(status = DeviceStatus.Online)
        }
        composeRule.onNodeWithText(Str.deviceConnected).assertIsDisplayed()
        composeRule.onNodeWithText(Str.remoteReconnect).assertDoesNotExist()
    }

    @Test
    fun desktopChatEnablesSendWithoutCloudModel() {
        var sent = false
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                ChatScreen(
                    title = "TEST-DESKTOP",
                    surface = ChatSurface.Desktop,
                    messages = emptyList(),
                    draft = "hello",
                    pendingImages = emptyList(),
                    isStreaming = false,
                    models = emptyList(),
                    selectedModel = null,
                    modelPickerOpen = false,
                    chatError = null,
                    onDraftChange = {},
                    onSend = { sent = true },
                    onStop = {},
                    onBack = {},
                    onOpenModelPicker = {},
                    onCloseModelPicker = {},
                    onSelectModel = {},
                    onErrorAction = {},
                    onDismissError = {},
                    onImagesPicked = {},
                    onRemovePendingImage = {},
                )
            }
        }

        composeRule.onNodeWithContentDescription(Str.send).assertIsEnabled().performClick()
        assertTrue(sent)
    }

    @Test
    fun desktopChatShowsAttributionOnceWithoutBottomDuplication() {
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                ChatScreen(
                    title = "TEST-DESKTOP",
                    surface = ChatSurface.Desktop,
                    messages = emptyList(),
                    draft = "",
                    pendingImages = emptyList(),
                    isStreaming = false,
                    models = emptyList(),
                    selectedModel = null,
                    modelPickerOpen = false,
                    chatError = null,
                    onDraftChange = {},
                    onSend = {},
                    onStop = {},
                    onBack = {},
                    onOpenModelPicker = {},
                    onCloseModelPicker = {},
                    onSelectModel = {},
                    onErrorAction = {},
                    onDismissError = {},
                    onImagesPicked = {},
                    onRemovePendingImage = {},
                )
            }
        }

        composeRule.onAllNodesWithText(Str.generatedByDesktop).assertCountEquals(1)
    }

    @Test
    fun streamingChatShowsStopAction() {
        var stopped = false
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                ChatScreen(
                    title = "TEST-DESKTOP",
                    surface = ChatSurface.Desktop,
                    messages = emptyList(),
                    draft = "",
                    pendingImages = emptyList(),
                    isStreaming = true,
                    models = emptyList(),
                    selectedModel = null,
                    modelPickerOpen = false,
                    chatError = null,
                    onDraftChange = {},
                    onSend = {},
                    onStop = { stopped = true },
                    onBack = {},
                    onOpenModelPicker = {},
                    onCloseModelPicker = {},
                    onSelectModel = {},
                    onErrorAction = {},
                    onDismissError = {},
                    onImagesPicked = {},
                    onRemovePendingImage = {},
                )
            }
        }

        composeRule.onNodeWithContentDescription(Str.stop).performClick()
        assertTrue(stopped)
    }

    @Test
    fun streamingChatShowsHumanReadableRuntimeStatus() {
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                ChatScreen(
                    title = "TEST-DESKTOP",
                    surface = ChatSurface.Desktop,
                    messages = emptyList(),
                    draft = "",
                    pendingImages = emptyList(),
                    isStreaming = true,
                    streamingStatus = "thinking",
                    models = emptyList(),
                    selectedModel = null,
                    modelPickerOpen = false,
                    chatError = null,
                    onDraftChange = {},
                    onSend = {},
                    onStop = {},
                    onBack = {},
                    onOpenModelPicker = {},
                    onCloseModelPicker = {},
                    onSelectModel = {},
                    onErrorAction = {},
                    onDismissError = {},
                    onImagesPicked = {},
                    onRemovePendingImage = {},
                )
            }
        }

        composeRule.onNodeWithText(Str.thinking).assertIsDisplayed()
    }

    @Test
    fun pendingAttachmentCanBeRemoved() {
        var removedId: String? = null
        val image = MessageImage(id = "pending-1", mimeType = "image/png", base64Data = "")
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                ChatScreen(
                    title = "TEST-DESKTOP",
                    surface = ChatSurface.Desktop,
                    messages = listOf(
                        LocalMessage(
                            id = "message-1",
                            sessionId = "session-1",
                            role = ChatRole.User,
                            content = "hello",
                            status = MessageStatus.Complete,
                            createdAtEpochMs = 0L,
                        ),
                    ),
                    draft = "",
                    pendingImages = listOf(image),
                    isStreaming = false,
                    models = emptyList(),
                    selectedModel = null,
                    modelPickerOpen = false,
                    chatError = null,
                    onDraftChange = {},
                    onSend = {},
                    onStop = {},
                    onBack = {},
                    onOpenModelPicker = {},
                    onCloseModelPicker = {},
                    onSelectModel = {},
                    onErrorAction = {},
                    onDismissError = {},
                    onImagesPicked = {},
                    onRemovePendingImage = { removedId = it },
                )
            }
        }

        composeRule.onNodeWithContentDescription(Str.removeAttachment).performClick()
        assertEquals(image.id, removedId)
    }

    @Test
    fun partialChatFailureUsesCompactStatusInsteadOfRepeatingDetails() {
        val friendlyError = "连接已断开，请重试"
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                ChatScreen(
                    title = "TEST-DESKTOP",
                    surface = ChatSurface.Desktop,
                    messages = listOf(
                        LocalMessage(
                            id = "message-error",
                            sessionId = "session-1",
                            role = ChatRole.Assistant,
                            content = "已生成部分内容",
                            status = MessageStatus.Error,
                            errorMessage = friendlyError,
                            createdAtEpochMs = 0L,
                        ),
                    ),
                    draft = "",
                    pendingImages = emptyList(),
                    isStreaming = false,
                    models = emptyList(),
                    selectedModel = null,
                    modelPickerOpen = false,
                    chatError = null,
                    onDraftChange = {},
                    onSend = {},
                    onStop = {},
                    onBack = {},
                    onOpenModelPicker = {},
                    onCloseModelPicker = {},
                    onSelectModel = {},
                    onErrorAction = {},
                    onDismissError = {},
                    onImagesPicked = {},
                    onRemovePendingImage = {},
                )
            }
        }

        composeRule.onAllNodesWithText(friendlyError).assertCountEquals(0)
        composeRule.onNodeWithText(Str.responseInterrupted).assertIsDisplayed()
    }

    @Test
    fun emptyChatFailureShowsDetailsOnlyInRetryBanner() {
        val friendlyError = "请在电脑端检查模型配置和运行日志后重试"
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                ChatScreen(
                    title = "TEST-DESKTOP",
                    surface = ChatSurface.Desktop,
                    messages = listOf(
                        LocalMessage(
                            id = "message-error",
                            sessionId = "session-1",
                            role = ChatRole.Assistant,
                            content = "",
                            status = MessageStatus.Error,
                            errorMessage = friendlyError,
                            createdAtEpochMs = 0L,
                        ),
                    ),
                    draft = "",
                    pendingImages = emptyList(),
                    isStreaming = false,
                    models = emptyList(),
                    selectedModel = null,
                    modelPickerOpen = false,
                    chatError =
                        UiError(
                            title = "桌面执行失败",
                            message = friendlyError,
                            action = UiErrorAction.Retry,
                        ),
                    onDraftChange = {},
                    onSend = {},
                    onStop = {},
                    onBack = {},
                    onOpenModelPicker = {},
                    onCloseModelPicker = {},
                    onSelectModel = {},
                    onErrorAction = {},
                    onDismissError = {},
                    onImagesPicked = {},
                    onRemovePendingImage = {},
                )
            }
        }

        composeRule.onNodeWithText(Str.responseFailed).assertIsDisplayed()
        composeRule.onAllNodesWithText(friendlyError).assertCountEquals(1)
    }

    @Test
    fun newConversationKeepsHostDetailsOutOfUserFacingList() {
        var startedDevice: String? = null
        val device =
            DesktopDevice(
                id = "desktop-test",
                name = "TEST-DESKTOP",
                osLabel = "Windows",
                host = "10.0.2.2",
                status = DeviceStatus.Online,
            )
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                NewConversationScreen(
                    devices = listOf(device),
                    channelIndex = 0,
                    onChannelChange = {},
                    onBack = {},
                    onStartDesktop = { startedDevice = it },
                    onStartCloud = {},
                    onConnectDesktop = {},
                )
            }
        }

        composeRule.onNodeWithText(Str.desktopToolsTitle).assertIsDisplayed()
        composeRule.onNodeWithText(Str.desktopToolsDesc).assertIsDisplayed()
        assertEquals(0, composeRule.onAllNodesWithText(device.host).fetchSemanticsNodes().size)
        composeRule.onNodeWithText(Str.startConversation).performScrollTo().performClick()
        assertTrue(startedDevice == device.id)
    }

    @Test
    fun newConversationWithoutOnlineDesktopOffersConnectionPath() {
        var connectRequested = false
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                NewConversationScreen(
                    devices = emptyList(),
                    channelIndex = 0,
                    onChannelChange = {},
                    onBack = {},
                    onStartDesktop = {},
                    onStartCloud = {},
                    onConnectDesktop = { connectRequested = true },
                )
            }
        }

        composeRule.onNodeWithText(Str.noAvailableDesktop).assertIsDisplayed()
        composeRule.onNodeWithText(Str.connectDesktop).performClick()
        assertTrue(connectRequested)
    }

    @Test
    fun desktopReplyShowsQuotedTextAndIndividualTableCellsWhileStreamingAndAfterwards() {
        val streaming = mutableStateOf(true)
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                MarkdownContent("> **请确认**\r\n| 名称 | 状态 |\r\n| --- | --- |\r\n| 模型 | 可用 |", streaming = streaming.value)
            }
        }
        for (live in listOf(true, false)) {
            composeRule.runOnIdle { streaming.value = live }
            composeRule.waitUntil(5_000) { composeRule.onAllNodesWithText("可用", substring = true).fetchSemanticsNodes().isNotEmpty() }
            composeRule.onNodeWithText("请确认", substring = true).assertIsDisplayed()
            composeRule.onNodeWithText("名称", substring = true).assertIsDisplayed()
            composeRule.onNodeWithText("可用", substring = true).assertIsDisplayed()
            composeRule.onAllNodesWithText("---", substring = true).assertCountEquals(0)
        }
    }

    @Test
    fun desktopModelPickerDisambiguatesMatchingNamesByGroup() {
        val first = LlmModel("main/route", "route", "同名模型", "567", groupName = "主力")
        val second = first.copy(id = "backup/route", groupName = "备用")
        var selected: String? = null
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                ChatScreen(title = "电脑", surface = ChatSurface.Desktop, messages = emptyList(), draft = "",
                    pendingImages = emptyList(), isStreaming = false, models = listOf(first, second), selectedModel = first,
                    modelPickerOpen = true, chatError = null, onDraftChange = {}, onSend = {}, onStop = {}, onBack = {},
                    onOpenModelPicker = {}, onCloseModelPicker = {}, onSelectModel = { selected = it.id },
                    onErrorAction = {}, onDismissError = {}, onImagesPicked = {}, onRemovePendingImage = {})
            }
        }
        composeRule.onNodeWithText("主力").assertIsDisplayed()
        composeRule.onNodeWithText("备用").performScrollTo().assertIsDisplayed()
        composeRule.onAllNodesWithText("同名模型")[1].performScrollTo().performClick()
        assertEquals(second.id, selected)
    }

    @Test
    fun pickerShowsCapabilitiesAndOnlySupportedEffortsAndResetsToDefault() {
        val model = mutableStateOf(LlmModel("route", "model", "对话模型", "分组", reasoning = true,
            reasoningLevels = listOf("none", "low", "high", "native"), input = listOf("text", "image"),
            tools = true, contextWindow = 128000))
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                ChatScreen(title = "会话", surface = ChatSurface.Cloud, messages = emptyList(), draft = "",
                    pendingImages = emptyList(), isStreaming = false, models = listOf(model.value), selectedModel = model.value,
                    modelPickerOpen = true, chatError = null, onDraftChange = {}, onSend = {}, onStop = {}, onBack = {},
                    onOpenModelPicker = {}, onCloseModelPicker = {}, onSelectModel = {},
                    onSelectReasoning = { target, choice -> model.value = target.copy(selectedReasoningLevel = choice) },
                    onErrorAction = {}, onDismissError = {}, onImagesPicked = {}, onRemovePendingImage = {})
            }
        }
        composeRule.onNodeWithText("跟随模型默认").performScrollTo().assertIsSelected()
        composeRule.onNodeWithText("高").performScrollTo().performClick().assertIsSelected()
        assertEquals("high", model.value.selectedReasoningLevel)
        composeRule.onNodeWithText("native").performScrollTo().performClick().assertIsSelected()
        composeRule.onAllNodesWithText("极高").assertCountEquals(0)
        composeRule.onNodeWithText("跟随模型默认").performScrollTo().performClick().assertIsSelected()
        assertEquals(null, model.value.selectedReasoningLevel)
        composeRule.onNode(SemanticsMatcher.keyIsDefined(SemanticsActions.ScrollToIndex) and
            androidx.compose.ui.test.hasAnyDescendant(hasText("跟随模型默认")))
            .performScrollToNode(hasText("上下文 128,000 · 可调思考 · 识图 · 工具调用"))
        composeRule.onNodeWithText("上下文 128,000 · 可调思考 · 识图 · 工具调用").assertIsDisplayed()
    }

    @Test
    fun cloudChatModelPickerSelectsModel() {
        val first = LlmModel("first", "first", "Model A", "Provider")
        val second = LlmModel("second", "second", "Model B", "Provider")
        var selected: LlmModel? = null
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                ChatScreen(
                    title = Str.channelCloud,
                    surface = ChatSurface.Cloud,
                    messages = emptyList(),
                    draft = "",
                    pendingImages = emptyList(),
                    isStreaming = false,
                    models = listOf(first, second),
                    selectedModel = first,
                    modelPickerOpen = true,
                    chatError = null,
                    onDraftChange = {},
                    onSend = {},
                    onStop = {},
                    onBack = {},
                    onOpenModelPicker = {},
                    onCloseModelPicker = {},
                    onSelectModel = { selected = it },
                    onErrorAction = {},
                    onDismissError = {},
                    onImagesPicked = {},
                    onRemovePendingImage = {},
                )
            }
        }

        composeRule.onNodeWithText(second.name).performClick()
        assertEquals(second, selected)
    }
}
