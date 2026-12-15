package org.agent567.android.ui.preview

import android.content.res.Configuration
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.remember
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.tooling.preview.Preview
import org.agent567.android.app.ThemeMode
import org.agent567.android.core.api.ApiGroupInfoDto
import org.agent567.android.core.model.ChatRole
import org.agent567.android.core.model.User
import org.agent567.android.core.model.LlmModel
import org.agent567.android.domain.device.DesktopDevice
import org.agent567.android.domain.device.DeviceStatus
import org.agent567.android.domain.device.SessionListItem
import org.agent567.android.domain.session.LocalMessage
import org.agent567.android.domain.session.MessageStatus
import org.agent567.android.domain.session.ToolTrace
import org.agent567.android.ui.auth.LoginScreen
import org.agent567.android.ui.chat.ChatScreen
import org.agent567.android.ui.components.ModelGroupsScreen
import org.agent567.android.ui.MobileNavigationFrame
import org.agent567.android.ui.programming.ProgrammingScreen
import org.agent567.android.ui.workspace.WorkspaceScreen
import org.agent567.android.domain.workspace.*
import org.agent567.android.ui.connect.DeviceDetailScreen
import org.agent567.android.ui.connect.DiscoverConnectScreen
import org.agent567.android.ui.connect.NewConversationScreen
import org.agent567.android.ui.me.MeScreen
import org.agent567.android.ui.navigation.ChatSurface
import org.agent567.android.ui.navigation.MainTab
import org.agent567.android.ui.sessions.SessionsScreen
import org.agent567.android.ui.theme.Agent567Theme

// Production Compose screens with inert callbacks; previews never create a client or ViewModel.
@Preview(name = "Small · light", widthDp = 320, heightDp = 740, showBackground = true)
@Preview(name = "Phone · dark", widthDp = 390, heightDp = 844, uiMode = Configuration.UI_MODE_NIGHT_YES, showBackground = true)
@Preview(name = "Large text", widthDp = 320, heightDp = 740, fontScale = 1.5f, showBackground = true)
@Preview(name = "Landscape", widthDp = 740, heightDp = 360, showBackground = true)
private annotation class WorkspacePreviews

private val previewModel = LlmModel("preview-model", "preview-model", "Gemini 3 Flash", "preview")

private val previewDevice = DesktopDevice("preview", "工作电脑", "Linux", "wss://relay.example.test/v1/relay/abcdefghijklmnopqrstuvwxyz012345/mobile#resume=fixture", status = DeviceStatus.Online, latencyMs = 40, connectedDuration = "5秒", cpu = "12th Gen Intel Core i5-12400", ram = "61.4 GB")
private val previewSessions = (1..3).map {
    SessionListItem("preview-$it", listOf("整理今天的项目进展", "设计一个更清晰的工作流程", "分析文档并列出下一步")[it - 1], "", if (it == 1) "电脑会话" else "手机会话", "刚刚", it != 1)
}

private val previewProjects = listOf(
    LocalWorkspaceProject("project1", "周末旅行手记", WorkspaceTemplate.Html, 0, 0),
    LocalWorkspaceProject("project2", "城市漫步地图", WorkspaceTemplate.H5, 0, 0),
    LocalWorkspaceProject("project3", "每日简报", WorkspaceTemplate.Node, 0, 0),
)

@WorkspacePreviews @Composable internal fun SessionsPreview(theme: ThemeMode = ThemeMode.System) {
    Agent567Theme(theme) { SessionsScreen(previewSessions, "", 0, {}, {}, {}, {}, { _, _ -> }, {}, onBack = {}) }
}

@WorkspacePreviews @Composable internal fun ProfilePreview(theme: ThemeMode = ThemeMode.System) {
    Agent567Theme(theme) {
        MeScreen(User(id = 1, username = "preview", nickname = "一个比较长的名字也能完整管理账号", quota = 34105000), null, ThemeMode.System, onlineDeviceCount = 1, onBack = {})
    }
}

@WorkspacePreviews @Composable internal fun ModelGroupsPreview(theme: ThemeMode = ThemeMode.System) {
    Agent567Theme(theme) {
        ModelGroupsScreen(
            loggedIn = true,
            availableGroups = linkedMapOf(
                "" to ApiGroupInfoDto("日常对话"),
                "开发" to ApiGroupInfoDto("编程与项目分析"),
                "创作" to ApiGroupInfoDto("图像生成"),
            ),
            activeChatGroup = "开发",
            activeImageGroup = "创作",
            imageGenEnabled = true,
            catalogLoading = false,
            directoryUnavailable = false,
            onRetryCatalog = {}, onSignIn = {}, onApply = { _, _, _ -> }, onBack = {},
        )
    }
}

private val previewDesktops = listOf(
    DesktopDevice("desktop-12a345", "工作电脑", "Windows 11", "", DeviceStatus.Online),
    DesktopDevice("desktop-98b765", "工作电脑", "Windows 11", "", DeviceStatus.Offline),
    DesktopDevice("laptop", "笔记本电脑", "macOS", "", DeviceStatus.Connecting),
    DesktopDevice("studio", "工作室的开发与测试主机", "Ubuntu 24.04", "", DeviceStatus.Online),
)

@WorkspacePreviews @Composable internal fun ConnectionsPreview(theme: ThemeMode = ThemeMode.System) {
    Agent567Theme(theme) {
        MobileNavigationFrame(MainTab.Devices, {}) { drawer ->
            DiscoverConnectScreen(previewDesktops, 1, {}, {}, {}, {}, onOpenDrawer = drawer)
        }
    }
}

@WorkspacePreviews @Composable internal fun DesktopPickerPreview(theme: ThemeMode = ThemeMode.System) {
    Agent567Theme(theme) { NewConversationScreen(previewDesktops, 0, {}, {}, {}, {}, {}) }
}

@WorkspacePreviews @Composable internal fun ProgrammingPreview(theme: ThemeMode = ThemeMode.System) {
    Agent567Theme(theme) {
        MobileNavigationFrame(MainTab.Programming, {}) { drawer ->
            ProgrammingScreen(previewProjects, "project1", {}, onCreateProject = { _, _ -> }, onOpenDrawer = drawer)
        }
    }
}

@WorkspacePreviews @Composable internal fun LocalEditorPreview(theme: ThemeMode = ThemeMode.System) {
    Agent567Theme(theme) {
        WorkspaceScreen(
            projects = previewProjects,
            files = listOf(LocalWorkspaceFile("index.html", 120), LocalWorkspaceFile("assets/styles.css", 84)),
            selectedProjectId = "project1", selectedFilePath = "index.html",
            fileContent = "<main>\n  <h1>周末旅行手记</h1>\n  <p>第一站，海边。</p>\n</main>",
            loading = false, saving = false, error = null, repository = remember { InMemoryLocalWorkspaceRepository() },
            onBack = {}, onRefresh = {}, onCreateProject = { _, _ -> }, onSelectProject = {}, onSelectFile = {},
            onContentChange = {}, onSave = {}, onDeleteProject = {}, onPreviewChange = {}, previewOpen = false,
            aiWriteEnabled = false, onAiWriteEnabled = {}, externalRootUri = "content://example.test/tree/fixture",
            termuxEnvironment = TermuxEnvironment(true, false, "可以在 Termux 手动运行。若系统支持授权，也可以申请直接执行。", permissionRequired = true),
            termuxFallbackCommand = "git status --short",
        )
    }
}

@WorkspacePreviews @Composable internal fun AssistantPreview(theme: ThemeMode = ThemeMode.System, empty: Boolean = true, assistant: Boolean = true) {
    Agent567Theme(theme) {
        MobileNavigationFrame(if (assistant) MainTab.Assistant else MainTab.Sessions, {}) { drawer ->
            ChatScreen(
                title = if (assistant) "周末的旅行计划" else "新建对话", surface = ChatSurface.Cloud, onOpenDrawer = drawer, activeGroup = "default",
                messages = if (empty) emptyList() else listOf(
                    LocalMessage("question", "local", ChatRole.User, "想把这次旅行做成一个小网页。", MessageStatus.Complete, 1),
                    LocalMessage(
                        "answer", "local", ChatRole.Assistant, "已生成旅行手记。打开 index.html 就能预览第一页。",
                        MessageStatus.Complete, 2,
                        toolEvents = listOf(
                            ToolTrace("completed", "preview-write", "workspace_write_file", result = """{"path":"index.html"}"""),
                        ),
                    ),
                ), draft = "", pendingImages = emptyList(), isStreaming = false,
                models = listOf(previewModel), selectedModel = previewModel, modelPickerOpen = false, chatError = null,
                onDraftChange = {}, onSend = {}, onStop = {}, onBack = {}, onOpenModelPicker = {}, onCloseModelPicker = {},
                onSelectModel = {}, onErrorAction = {}, onDismissError = {}, onImagesPicked = {}, onRemovePendingImage = {},
                onDictated = { _, _, _ -> org.agent567.android.ui.chat.DictationApplyResult.Ignored },
            )
        }
    }
}

@WorkspacePreviews @Composable internal fun ChatPreview(theme: ThemeMode = ThemeMode.System) {
    Agent567Theme(theme) {
        ChatScreen(
            title = "整理今天的工作", surface = ChatSurface.Desktop,
            messages = listOf(
                LocalMessage("user", "preview", ChatRole.User, "帮我整理这份计划，并给出具体的下一步。", MessageStatus.Complete, 1),
                LocalMessage("assistant", "preview", ChatRole.Assistant, "## 可以从这三步开始\n\n1. 明确目标与范围。\n2. 列出优先完成的事项。\n3. 完成后检查结果。", MessageStatus.Complete, 2),
            ), draft = "补充一下时间安排", pendingImages = emptyList(), isStreaming = false,
            models = listOf(previewModel), selectedModel = previewModel, modelPickerOpen = false, chatError = null,
            onDraftChange = {}, onSend = {}, onStop = {}, onBack = {}, onOpenModelPicker = {}, onCloseModelPicker = {},
            onSelectModel = {}, onErrorAction = {}, onDismissError = {}, onImagesPicked = {}, onRemovePendingImage = {},
        )
    }
}

@WorkspacePreviews @Composable internal fun WelcomePreview(theme: ThemeMode = ThemeMode.System) {
    Agent567Theme(theme) {
        LoginScreen(false, null, false, false, {}, {}, { _, _ -> }, {}, null)
    }
}

@WorkspacePreviews @Composable internal fun DevicePreview(theme: ThemeMode = ThemeMode.System) {
    Agent567Theme(theme) { DeviceDetailScreen(previewDevice, false, {}, {}, {}, {}) }
}
