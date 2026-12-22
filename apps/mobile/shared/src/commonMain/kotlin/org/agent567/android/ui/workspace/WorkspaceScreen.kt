package org.agent567.android.ui.workspace

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Code
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.DeleteOutline
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Save
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.input.InputMode
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalInputModeManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import org.agent567.android.domain.workspace.APK_BUILD_COMMAND
import org.agent567.android.domain.workspace.APK_BUILD_SCRIPT
import org.agent567.android.domain.workspace.APK_OUTPUT
import org.agent567.android.domain.workspace.LocalWorkspaceFile
import org.agent567.android.domain.workspace.LocalWorkspaceProject
import org.agent567.android.domain.workspace.LocalWorkspaceRepository
import org.agent567.android.domain.workspace.DEFAULT_TERMUX_COMMAND
import org.agent567.android.domain.workspace.TERMUX_EXTERNAL_APPS_SETUP_HINT
import org.agent567.android.domain.workspace.TERMUX_STORAGE_COMMAND
import org.agent567.android.domain.workspace.TermuxEnvironment
import org.agent567.android.domain.workspace.WorkspaceFileKind
import org.agent567.android.domain.workspace.WorkspaceTemplate
import org.agent567.android.domain.workspace.exceedsEditorLimit
import org.agent567.android.domain.workspace.isText
import org.agent567.android.domain.workspace.previewTextBlocks
import org.agent567.android.domain.workspace.workspaceFileKind
import org.agent567.android.domain.workspace.TermuxFeedback
import org.agent567.android.domain.workspace.TermuxInstallProgress
import org.agent567.android.domain.workspace.TermuxInstallSource
import org.agent567.android.domain.workspace.interactiveProjectCommand
import org.agent567.android.domain.workspace.termuxTemplateInstallCommand
import org.agent567.android.ui.components.Agent567Card
import org.agent567.android.ui.components.FilterChipRow
import org.agent567.android.ui.components.MobileIconTile
import org.agent567.android.ui.theme.agent567Extra

@Composable
internal expect fun rememberTermuxPermissionRequest(onResult: (Boolean) -> Unit): () -> Unit

@Composable
internal expect fun LocalServicePreview(port: Int, bindTermux: Boolean, onClose: () -> Unit)

internal enum class ApkBuildState { Idle, Running, Failed, Unknown, Succeeded }

@Composable
internal expect fun WorkspaceApkPanel(
    repository: LocalWorkspaceRepository,
    treeUri: String,
    project: LocalWorkspaceProject,
    build: ApkBuildState,
    loading: Boolean,
)

private val loopbackPort = Regex("""\bhttp://(?:127\.0\.0\.1|localhost|0\.0\.0\.0):(\d{1,5})(?=[/\s]|$)""")

internal fun suggestedServicePort(output: String, template: WorkspaceTemplate): Int =
    loopbackPort.findAll(output).mapNotNull { it.groupValues[1].toIntOrNull() }
        .lastOrNull { it in 1..65535 } ?: if (template == WorkspaceTemplate.Php) 8080 else 3000

private enum class WorkspacePanel(val label: String) { Editor("编辑"), Run("运行"), Settings("设置") }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun WorkspaceScreen(
    projects: List<LocalWorkspaceProject>,
    files: List<LocalWorkspaceFile>,
    selectedProjectId: String?,
    selectedFilePath: String?,
    fileContent: String,
    loading: Boolean,
    saving: Boolean,
    error: String?,
    repository: LocalWorkspaceRepository,
    onBack: () -> Unit,
    onRefresh: () -> Unit,
    onCreateProject: (String, WorkspaceTemplate) -> Unit,
    onSelectProject: (String) -> Unit,
    onSelectFile: (String) -> Unit,
    onContentChange: (String) -> Unit,
    onSave: () -> Unit,
    onDeleteProject: (String) -> Unit,
    onPreviewChange: (Boolean) -> Unit,
    previewOpen: Boolean,
    aiWriteEnabled: Boolean,
    onAiWriteEnabled: (Boolean) -> Unit,
    aiExecuteEnabled: Boolean = false,
    onAiExecuteEnabled: (Boolean) -> Unit = {},
    webSearchEnabled: Boolean = false,
    onWebSearchEnabled: (Boolean) -> Unit = {},
    externalRootUri: String? = null,
    onChooseExternalRoot: () -> Unit = {},
    onClearExternalRoot: () -> Unit = {},
    termuxEnvironment: TermuxEnvironment = TermuxEnvironment(false, false, "尚未检查 Termux"),
    termuxCommand: String = DEFAULT_TERMUX_COMMAND,
    termuxFallbackCommand: String = "",
    termuxRunning: Boolean = false,
    hasTermuxRun: Boolean = false,
    termuxOutput: TermuxFeedback = TermuxFeedback(),
    onInspectTermux: () -> Unit = {},
    onCheckTermuxCommand: suspend () -> TermuxFeedback = { TermuxFeedback() },
    onTermuxCommandChange: (String) -> Unit = {},
    onRunTermux: () -> Unit = {},
    onPrepareTermuxFallback: () -> Unit = {},
    onCopyTermuxCommand: (String) -> Unit = {},
    onOpenTermux: () -> Unit = {},
    onReadTermuxOutput: () -> Unit = {},
    termuxInstallSource: TermuxInstallSource = TermuxInstallSource.Current,
    onTermuxInstallSourceChange: (TermuxInstallSource) -> Unit = {},
    termuxInstallProgress: TermuxInstallProgress? = null,
    onRefreshTermuxInstall: () -> Unit = {},
    onDismissTermuxInstall: (String) -> Unit = {},
    readOnlyReason: String? = null,
    readingFile: Boolean = false,
) {
    var panel by rememberSaveable { mutableStateOf(WorkspacePanel.Editor) }
    var createOpen by rememberSaveable { mutableStateOf(false) }
    var switchOpen by remember { mutableStateOf(false) }
    var deleteTarget by remember { mutableStateOf<LocalWorkspaceProject?>(null) }
    val selectedProject = projects.firstOrNull { it.id == selectedProjectId }
    var termuxConfirmOpen by remember(selectedProjectId, selectedProject?.directoryName, termuxCommand, externalRootUri) {
        mutableStateOf(false)
    }
    var previewPort by remember(selectedProjectId, externalRootUri) { mutableStateOf<Int?>(null) }
    var returningFromPreview by remember { mutableStateOf(false) }
    val canRun = termuxEnvironment.usable && selectedProject != null && !termuxRunning && externalRootUri != null
    val previewReason = readOnlyReason ?: remember(fileContent) {
        if (fileContent.exceedsEditorLimit()) "长文本已切换为分段只读预览。" else null
    }
    val runCopy = remember(termuxEnvironment.workdir, termuxCommand, selectedProject?.directoryName) {
        val directory = termuxEnvironment.workdir?.takeIf { it.substringAfterLast('/') == selectedProject?.directoryName }
        directory?.let { runCatching { interactiveProjectCommand(it, termuxCommand) }.getOrNull() }
    }
    val focusManager = LocalFocusManager.current
    val inputMode = LocalInputModeManager.current
    val confirmCommandFocus = remember { FocusRequester() }
    val keyboardOpen = WindowInsets.ime.getBottom(LocalDensity.current) > 0

    val config = LocalConfiguration.current
    val shortLandscape = config.screenHeightDp < 420 && config.screenWidthDp >= 520
    val panels: @Composable () -> Unit = {
        FilterChipRow(
            options = WorkspacePanel.entries.map { it.label },
            selectedIndex = panel.ordinal,
            onSelect = { panel = WorkspacePanel.entries[it] },
            modifier = Modifier.widthIn(max = 560.dp),
        )
    }
    Scaffold(
        containerColor = MaterialTheme.agent567Extra.pageBackground,
        topBar = {
            if (!keyboardOpen) TopAppBar(
                title = {
                    if (shortLandscape) panels()
                    else Text("本地开发", maxLines = 1, overflow = TextOverflow.Ellipsis)
                },
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "返回") } },
                actions = {
                    IconButton(onClick = onRefresh, enabled = !loading) { Icon(Icons.Default.Refresh, "刷新") }
                    IconButton(onClick = { createOpen = true }) { Icon(Icons.Default.Add, "新建项目") }
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.agent567Extra.pageBackground),
            )
        },
    ) { padding ->
        Column(
            Modifier.fillMaxSize().padding(padding).consumeWindowInsets(padding).imePadding()
                .padding(horizontal = 16.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            if (!keyboardOpen && !shortLandscape) {
                panels()
                Spacer(Modifier.height(8.dp))
            }
            error?.let {
                Text(it, Modifier.fillMaxWidth().heightIn(max = 72.dp).verticalScroll(rememberScrollState()),
                    color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
            }
            when (panel) {
                WorkspacePanel.Settings -> Column(
                    Modifier.widthIn(max = 600.dp).fillMaxWidth().weight(1f).verticalScroll(rememberScrollState()).padding(vertical = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(16.dp),
                ) {
                    Agent567Card {
                        Text("项目目录", style = MaterialTheme.typography.titleMedium)
                        WorkspaceHint(if (externalRootUri == null) "项目保存在应用内。选择共享目录后，Termux 可以访问该目录中的项目。"
                            else "正在使用共享目录。切回应用内目录后，共享目录中的项目仍保留在原处。")
                        selectedProject?.let { WorkspaceHint("当前文件夹：${it.directoryName}") }
                        if (externalRootUri == null) TextButton(onClick = onChooseExternalRoot) { Text("选择目录") }
                        else TextButton(onClick = onClearExternalRoot) { Text("切回应用内") }
                    }
                    Agent567Card {
                        WorkspacePermission("允许 AI 写入当前项目", "允许助理修改项目文件。", aiWriteEnabled, onAiWriteEnabled)
                        WorkspacePermission("允许 AI 执行项目命令", "允许助理通过 Termux 运行许可列表中的命令。", aiExecuteEnabled, onAiExecuteEnabled)
                        WorkspacePermission("允许 AI 联网搜索", "适用于所有手机对话。搜索词将发给必应，必要时改用 DuckDuckGo。", webSearchEnabled, onWebSearchEnabled)
                    }
                    Agent567Card {
                        Text("Termux 安装源", style = MaterialTheme.typography.titleMedium)
                        WorkspaceHint("用于助理安装工具、缺少工具时的修复命令和 Android 模板安装。CERNET 仅在每次安装期间生效，保留 Termux 原有源配置和签名验证。")
                        Column(Modifier.selectableGroup()) {
                            TermuxInstallSource.entries.forEach { source ->
                                val selected = source == termuxInstallSource
                                Row(
                                    Modifier.fillMaxWidth().heightIn(min = 48.dp).selectable(
                                        selected = selected, role = Role.RadioButton,
                                        onClick = { onTermuxInstallSourceChange(source) },
                                    ),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                                ) {
                                    RadioButton(selected = selected, onClick = null)
                                    Text(source.label)
                                }
                            }
                        }
                    }
                }
                WorkspacePanel.Run -> Column(
                    Modifier.widthIn(max = 680.dp).fillMaxWidth().weight(1f).verticalScroll(rememberScrollState()).padding(vertical = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    termuxInstallProgress?.let {
                        TermuxInstallPanel(it, onRefreshTermuxInstall, onDismissTermuxInstall, onOpenTermux)
                    }
                    if (externalRootUri == null) {
                        Text("使用 Termux 运行项目", style = MaterialTheme.typography.titleLarge)
                        WorkspaceHint("选择手机上的共享目录，再在该目录中创建或打开项目。应用内项目可在编辑页预览 HTML。")
                        FilledTonalButton(onClick = onChooseExternalRoot, modifier = Modifier.fillMaxWidth()) { Text("选择目录") }
                    } else {
                        Text(selectedProject?.name ?: "请先在编辑页选择项目", style = MaterialTheme.typography.titleMedium)
                        termuxEnvironment.workdir?.let { directory ->
                            CopyableTermuxHint("工作目录：$directory", directory, onCopyTermuxCommand, "复制工作目录路径")
                        }
                        WorkspaceHint(termuxEnvironment.message)
                        var checking by remember(selectedProjectId, externalRootUri, termuxCommand, canRun) { mutableStateOf(false) }
                        var checkResult by remember(selectedProjectId, externalRootUri, termuxCommand, canRun) {
                            mutableStateOf(TermuxFeedback())
                        }
                        if (checking) {
                            LaunchedEffect(selectedProjectId, externalRootUri, termuxCommand) {
                                checkResult = onCheckTermuxCommand()
                                checking = false
                            }
                        }
                        if (selectedProject?.template == WorkspaceTemplate.Android && files.any { it.path == APK_BUILD_SCRIPT }) {
                            WorkspaceHint("适用于纯 Kotlin 模板。首次构建下载约 68 MB 的 Android 和 Kotlin 依赖。")
                            WorkspaceHint("工具安装源：${termuxInstallSource.label}")
                            TextButton(onClick = { onCopyTermuxCommand(termuxTemplateInstallCommand(termuxInstallSource)) }) {
                                Text("复制 Termux 工具安装命令")
                            }
                            if (termuxCommand != APK_BUILD_COMMAND) {
                                FilledTonalButton(
                                    onClick = { onTermuxCommandChange(APK_BUILD_COMMAND) },
                                    enabled = !termuxRunning && !checking,
                                    modifier = Modifier.fillMaxWidth(),
                                ) { Text("填入调试 APK 构建命令") }
                            }
                        }
                        OutlinedTextField(
                            value = termuxCommand, onValueChange = onTermuxCommandChange,
                            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                            keyboardActions = KeyboardActions(onDone = { focusManager.clearFocus() }),
                            modifier = Modifier.fillMaxWidth(), singleLine = true, enabled = selectedProject != null && !termuxRunning && !checking,
                            label = { Text("运行命令") },
                            supportingText = {
                                if (runCopy != null) Text("复制后可在 Termux 直接运行，已包含项目路径。")
                                else if (termuxCommand.isNotBlank()) Text("当前仅复制输入内容，请先核对目录和命令。")
                            },
                            trailingIcon = {
                                if (runCopy != null) CopyButton("复制运行命令", runCopy, onCopyTermuxCommand)
                                else if (termuxCommand.isNotBlank()) CopyButton("复制输入内容", termuxCommand, onCopyTermuxCommand)
                            },
                        )
                        if (canRun || termuxRunning) {
                            TextButton(
                                onClick = {
                                    focusManager.clearFocus()
                                    checkResult = TermuxFeedback()
                                    checking = true
                                },
                                enabled = canRun && !checking && termuxCommand.isNotBlank(),
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Text(if (checking) "正在检测…" else "检测 Termux、目录和命令")
                            }
                            if (checkResult.text.isNotEmpty()) {
                                val repair = checkResult.interactiveCommand(termuxInstallSource)
                                val label = if (repair != checkResult.copyCommand) "复制 CERNET 安装命令" else "复制 $repair"
                                CopyableTermuxHint(checkResult.text, repair, onCopyTermuxCommand, label)
                                if (repair != checkResult.copyCommand) WorkspaceHint("复制的安装命令会使用 CERNET 镜像。")
                            }
                            FilledTonalButton(
                                onClick = {
                                    // In keyboard mode clearing focus selects the first field again on dismissal.
                                    if (inputMode.inputMode == InputMode.Keyboard) confirmCommandFocus.requestFocus()
                                    else focusManager.clearFocus()
                                    termuxConfirmOpen = true
                                },
                                enabled = canRun && !checking && termuxCommand.isNotBlank(),
                                modifier = Modifier.focusRequester(confirmCommandFocus).fillMaxWidth().heightIn(min = 48.dp),
                            ) {
                                Text(if (termuxRunning) "Termux 执行中…" else "确认并执行")
                            }
                        }
                        if (termuxOutput.text.isNotBlank()) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(if (termuxRunning) "运行输出" else "上次运行结果",
                                    Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
                                CopyButton("复制运行输出", termuxOutput.text, onCopyTermuxCommand)
                            }
                            CommandText(termuxOutput.text)
                            termuxOutput.interactiveCommand(termuxInstallSource)?.let { command ->
                                TextButton(onClick = { onCopyTermuxCommand(command) }) {
                                    Text(if (command == termuxOutput.copyCommand) "复制 $command" else "复制 CERNET 安装命令")
                                }
                            }
                        }
                        if (hasTermuxRun && !termuxRunning && termuxFallbackCommand.isEmpty()) {
                            TextButton(onClick = onReadTermuxOutput, modifier = Modifier.fillMaxWidth()) { Text("读取运行结果") }
                        }
                        if (selectedProject?.template == WorkspaceTemplate.Android) {
                            val apkPath = termuxEnvironment.workdir?.let { "$it/$APK_OUTPUT" } ?: APK_OUTPUT
                            CopyableTermuxHint("调试 APK 输出位置：$apkPath", apkPath, onCopyTermuxCommand, "复制 APK 文件路径")
                            val build = when {
                                termuxRunning -> ApkBuildState.Running
                                termuxCommand.trim() != APK_BUILD_COMMAND -> ApkBuildState.Idle
                                termuxOutput.exitCode == 0 -> ApkBuildState.Succeeded
                                termuxOutput.exitCode != null -> ApkBuildState.Failed
                                hasTermuxRun || termuxOutput.text.isNotBlank() -> ApkBuildState.Unknown
                                else -> ApkBuildState.Idle
                            }
                            key(repository, externalRootUri, selectedProject) {
                                WorkspaceApkPanel(repository, externalRootUri, selectedProject, build, loading)
                            }
                        } else if (selectedProject != null) {
                            val port = suggestedServicePort(termuxOutput.text, selectedProject.template)
                            TextButton(
                                onClick = {
                                    focusManager.clearFocus()
                                    previewPort = port
                                },
                                modifier = Modifier.fillMaxWidth(),
                            ) { Text("预览本机服务 · $port") }
                            WorkspaceHint("切换应用后网页打不开？在系统设置中打开 Termux 的应用信息，将省电策略设为「无限制」。如果服务已退出，请重新启动项目。")
                        }
                        TermuxOptions(
                            environment = termuxEnvironment,
                            canPrepare = selectedProject != null && !termuxRunning && !checking && termuxCommand.isNotBlank(),
                            manualCommand = termuxFallbackCommand,
                            onInspect = onInspectTermux,
                            onPrepare = onPrepareTermuxFallback,
                            onCopy = onCopyTermuxCommand,
                            onOpen = onOpenTermux,
                            onReadResult = onReadTermuxOutput,
                        )
                    }
                }
                WorkspacePanel.Editor -> BoxWithConstraints(Modifier.weight(1f).fillMaxWidth()) {
                    val twoPane = maxWidth >= 600.dp && maxHeight >= 240.dp
                    if (projects.isEmpty()) {
                        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(vertical = 24.dp),
                            horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterVertically)) {
                            if (loading) CircularProgressIndicator() else {
                                Icon(Icons.Default.FolderOpen, null, Modifier.size(36.dp))
                                Text("还没有本地项目", style = MaterialTheme.typography.titleLarge)
                                FilledTonalButton(onClick = { createOpen = true }) { Text("新建项目") }
                            }
                        }
                    } else Row(Modifier.fillMaxSize(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        if (twoPane || selectedProject == null) {
                            ProjectList(projects, selectedProjectId, loading, onSelectProject, { deleteTarget = selectedProject },
                                if (twoPane) Modifier.width(224.dp) else Modifier.fillMaxWidth())
                        }
                        if (selectedProject != null) {
                            val switchProject: (() -> Unit)? = if (twoPane) null else ({ switchOpen = true })
                            WorkspaceEditorPane(
                                selectedProject, files, selectedFilePath, fileContent, saving, onPreviewChange,
                                onSave, onSelectFile, onContentChange, onSwitch = switchProject,
                                keyboardOpen = keyboardOpen, modifier = Modifier.weight(1f).fillMaxHeight(),
                                repository = repository, readOnlyReason = previewReason,
                                readingFile = readingFile, previewOpen = previewOpen,
                            )
                        }
                    }
                }
            }
        }
    }
    if (switchOpen) Dialog(onDismissRequest = { switchOpen = false }) {
        ProjectList(projects, selectedProjectId, loading,
            onSelect = { switchOpen = false; onSelectProject(it) },
            onDelete = { switchOpen = false; deleteTarget = selectedProject },
            modifier = Modifier.fillMaxHeight(0.78f))
    }
    if (createOpen) {
        CreateProjectDialog(
            onDismiss = { createOpen = false },
            onCreate = { name, template -> createOpen = false; panel = WorkspacePanel.Editor; onCreateProject(name, template) },
        )
    }
    deleteTarget?.let { target ->
        AlertDialog(
            onDismissRequest = { deleteTarget = null },
            title = { Text("删除本地项目？") },
            text = { Text("将删除“${target.name}”及其本机文件，无法从应用内恢复。", Modifier.verticalScroll(rememberScrollState())) },
            confirmButton = { TextButton(onClick = { deleteTarget = null; onDeleteProject(target.id) }) { Text("删除") } },
            dismissButton = { TextButton(onClick = { deleteTarget = null }) { Text("取消") } },
        )
    }
    if (termuxConfirmOpen && canRun) {
        AlertDialog(
            onDismissRequest = { termuxConfirmOpen = false },
            title = { Text("在 Termux 中执行？") },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    Text(termuxEnvironment.workdir?.let { "工作目录：$it" } ?: "将在当前项目目录执行以下命令")
                    CopyableTermuxHint(termuxCommand, runCopy, onCopyTermuxCommand, "复制运行命令（含项目路径）")
                    Text("确认后发送，输出保存在项目的 .567agent/runs 目录。")
                }
            },
            confirmButton = { TextButton(onClick = { termuxConfirmOpen = false; onRunTermux() }) { Text("执行") } },
            dismissButton = { TextButton(onClick = { termuxConfirmOpen = false }) { Text("取消") } },
        )
    }
    previewPort?.let { port ->
        LocalServicePreview(port, bindTermux = termuxEnvironment.usable) {
            previewPort = null
            returningFromPreview = true
        }
    }
    // Android can restore focus to the command field when the preview window relinquishes the IME.
    if (returningFromPreview && LocalWindowInfo.current.isWindowFocused) {
        val keyboard = LocalSoftwareKeyboardController.current
        LaunchedEffect(Unit) {
            focusManager.clearFocus(force = true)
            keyboard?.hide()
            returningFromPreview = false
        }
    }
    if (previewOpen && !readingFile && selectedProject != null && selectedFilePath != null) {
        WorkspacePreview(
            projectId = selectedProject.id,
            entryPath = selectedFilePath,
            text = fileContent,
            readOnlyReason = previewReason,
            repository = repository,
            onClose = { onPreviewChange(false) },
        )
    }
}

// Copied only on a user gesture. Never passed to the command bridge or the model tool executor.
private const val TERMUX_SETUP_COMMAND =
    "(mkdir -p ~/.termux && cd ~/.termux && touch termux.properties && " +
        "if grep -Eq '^[[:space:]]*allow-external-apps([[:space:]:=]|$)' termux.properties; then " +
        "sed -i -E 's/^[[:space:]]*allow-external-apps([[:space:]:=].*)?$/allow-external-apps=true/' termux.properties; " +
        "else printf '\\nallow-external-apps=true\\n' >> termux.properties; fi && termux-reload-settings)"

@Composable
internal fun TermuxInstallPanel(
    progress: TermuxInstallProgress,
    onRefresh: () -> Unit,
    onDismiss: (String) -> Unit,
    onOpenTermux: () -> Unit,
) {
    var confirmDismiss by remember(progress.runId, progress.needsCheck) { mutableStateOf(false) }
    Agent567Card(modifier = Modifier.fillMaxWidth()) {
        Text("Termux 开发工具", style = MaterialTheme.typography.titleSmall)
        Text(progress.label, style = MaterialTheme.typography.bodyMedium)
        if (!progress.finished) {
            val percent = progress.percent
            if (percent == null) LinearProgressIndicator(Modifier.fillMaxWidth())
            else LinearProgressIndicator(progress = { percent / 100f }, modifier = Modifier.fillMaxWidth())
            WorkspaceHint(if (progress.needsCheck) "请打开 Termux 核对任务和存储授权，避免重复安装。"
                else "可离开此页，返回后将自动核对安装结果。")
        }
        SelectionContainer { Text("运行 ID：${progress.runId}", style = MaterialTheme.typography.bodySmall) }
        Row {
            if (progress.finished) {
                TextButton(onClick = { onDismiss(progress.runId) }) { Text("关闭结果") }
            } else {
                TextButton(onClick = onRefresh) { Text("核对进度") }
                TextButton(onClick = onOpenTermux) { Text("打开 Termux") }
            }
        }
        if (progress.needsCheck) {
            TextButton(onClick = { confirmDismiss = true }) { Text("停止跟踪") }
        }
    }
    if (confirmDismiss) AlertDialog(
        onDismissRequest = { confirmDismiss = false },
        title = { Text("已确认 Termux 任务结束？") },
        text = { Text("停止跟踪只会移除这条记录，Termux 中的安装可能继续运行。请先核对任务是否已结束。") },
        confirmButton = {
            TextButton(onClick = { confirmDismiss = false; onDismiss(progress.runId) }) { Text("已结束，移除记录") }
        },
        dismissButton = { TextButton(onClick = { confirmDismiss = false }) { Text("继续跟踪") } },
    )
}

@Composable
private fun TermuxOptions(
    environment: TermuxEnvironment,
    canPrepare: Boolean,
    manualCommand: String,
    onInspect: () -> Unit,
    onPrepare: () -> Unit,
    onCopy: (String) -> Unit,
    onOpen: () -> Unit,
    onReadResult: () -> Unit,
) {
    var denied by remember { mutableStateOf(false) }
    val requestPermission = rememberTermuxPermissionRequest { granted ->
        denied = !granted
        onInspect()
    }
    Agent567Card {
        Text("手动运行", style = MaterialTheme.typography.titleMedium)
        WorkspaceHint("复制生成的命令，粘贴到 Termux 后按回车。若无法访问目录，请先运行下方命令并允许访问存储。")
        CopyableTermuxHint(TERMUX_STORAGE_COMMAND, TERMUX_STORAGE_COMMAND, onCopy)
        if (manualCommand.isEmpty()) {
            FilledTonalButton(onClick = onPrepare, enabled = canPrepare, modifier = Modifier.fillMaxWidth()) {
                Text("生成手动命令")
            }
        } else {
            CommandText(manualCommand)
            FilledTonalButton(onClick = { onCopy(manualCommand) }, modifier = Modifier.fillMaxWidth()) { Text("复制命令") }
            TextButton(onClick = onOpen, modifier = Modifier.fillMaxWidth()) { Text("打开 Termux") }
            TextButton(onClick = onReadResult, modifier = Modifier.fillMaxWidth()) { Text("读取运行结果") }
        }
    }
    Agent567Card {
        Text("直接执行", style = MaterialTheme.typography.titleMedium)
        if (environment.permissionRequired) {
            WorkspaceHint(TERMUX_EXTERNAL_APPS_SETUP_HINT)
            FilledTonalButton(onClick = { onCopy(TERMUX_SETUP_COMMAND) }, modifier = Modifier.fillMaxWidth()) {
                Text("复制配置命令")
            }
            TextButton(onClick = onOpen, modifier = Modifier.fillMaxWidth()) { Text("打开 Termux") }
            TextButton(onClick = requestPermission, modifier = Modifier.fillMaxWidth()) {
                Text("申请 Android 授权（系统支持时）")
            }
            if (denied) {
                WorkspaceHint("请在 Termux 中执行下方配置命令，完成后返回这里重新检查。")
            }
        } else if (environment.usable) {
            WorkspaceHint("复制配置命令，在 Termux 粘贴并回车，即可开启外部调用（allow-external-apps=true）。已开启可跳过。")
            WorkspaceHint("开启后，所有已获得命令权限的应用都可以调用 Termux。也可以只使用手动运行。")
            FilledTonalButton(onClick = { onCopy(TERMUX_SETUP_COMMAND) }, modifier = Modifier.fillMaxWidth()) {
                Text("复制配置命令")
            }
            if (manualCommand.isEmpty()) {
                TextButton(onClick = onOpen, modifier = Modifier.fillMaxWidth()) { Text("打开 Termux") }
            }
        }
        if (!environment.usable) {
            TextButton(onClick = onInspect, modifier = Modifier.fillMaxWidth()) { Text("重新检查授权") }
        }
    }
}

@Composable
private fun ProjectList(
    projects: List<LocalWorkspaceProject>,
    selectedProjectId: String?,
    loading: Boolean,
    onSelect: (String) -> Unit,
    onDelete: () -> Unit,
    modifier: Modifier,
) {
    Agent567Card(modifier = modifier.fillMaxSize(), contentPadding = androidx.compose.foundation.layout.PaddingValues(8.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text("项目", style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
            if (loading) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
            if (selectedProjectId != null) IconButton(onClick = onDelete) { Icon(Icons.Default.DeleteOutline, "删除项目", tint = MaterialTheme.colorScheme.error) }
        }
        HorizontalDivider(color = MaterialTheme.agent567Extra.border)
        LazyColumn(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            items(projects, key = { it.id }) { project ->
                Surface(
                    modifier = Modifier.fillMaxWidth().clickable { onSelect(project.id) },
                    shape = RoundedCornerShape(12.dp),
                    color = if (project.id == selectedProjectId) MaterialTheme.colorScheme.secondaryContainer else Color.Transparent,
                ) {
                    Row(Modifier.padding(horizontal = 8.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                        MobileIconTile(Icons.Default.Code, accent = project.id == selectedProjectId)
                        Spacer(Modifier.width(8.dp))
                        Column(Modifier.weight(1f)) {
                            Text(project.name, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall)
                            Text(project.template.displayName, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.agent567Extra.secondaryText)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun WorkspaceHint(text: String) {
    Text(text, Modifier.padding(vertical = 4.dp), style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.agent567Extra.secondaryText)
}

@Composable
private fun CopyButton(label: String, text: String, onCopy: (String) -> Unit) {
    IconButton(onClick = { onCopy(text) }) { Icon(Icons.Default.ContentCopy, label) }
}

@Composable
private fun CopyableTermuxHint(text: String, command: String?, onCopy: (String) -> Unit, label: String = "复制 $command") {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        SelectionContainer(Modifier.weight(1f)) { WorkspaceHint(text) }
        if (command != null) CopyButton(label, command, onCopy)
    }
}

@Composable
private fun CommandText(text: String) {
    SelectionContainer {
        Text(text, Modifier.fillMaxWidth().heightIn(max = 180.dp).verticalScroll(rememberScrollState()),
            style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace))
    }
}

@Composable
private fun WorkspacePermission(label: String, hint: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth().toggleable(checked, role = Role.Switch, onValueChange = onChange).padding(vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Column(Modifier.weight(1f)) {
            Text(label, style = MaterialTheme.typography.titleSmall)
            WorkspaceHint(hint)
        }
        Switch(checked, onCheckedChange = null)
    }
}

@Composable
private fun WorkspaceEditorPane(
    selectedProject: LocalWorkspaceProject,
    files: List<LocalWorkspaceFile>,
    selectedFilePath: String?,
    fileContent: String,
    saving: Boolean,
    onPreviewChange: (Boolean) -> Unit,
    onSave: () -> Unit,
    onSelectFile: (String) -> Unit,
    onContentChange: (String) -> Unit,
    onSwitch: (() -> Unit)?,
    keyboardOpen: Boolean,
    modifier: Modifier,
    repository: LocalWorkspaceRepository,
    readOnlyReason: String?,
    readingFile: Boolean,
    previewOpen: Boolean,
) {
    val kind = workspaceFileKind(selectedFilePath.orEmpty())
    val readOnly = readOnlyReason != null || !kind.isText
    val canPreview = when (kind) {
        WorkspaceFileKind.Text -> readOnly && fileContent.isNotEmpty()
        WorkspaceFileKind.External -> false
        WorkspaceFileKind.Html -> !readOnly || fileContent.isNotEmpty()
        WorkspaceFileKind.Table -> fileContent.isNotEmpty()
        else -> true
    }
    BoxWithConstraints(modifier) {
        // Only the editor scrolls. When the IME leaves too little height for a
        // toolbar, keep both actions next to the editor without moving its focus.
        val sideActions = keyboardOpen && maxHeight < 144.dp
        val inlineFiles = !keyboardOpen && maxWidth >= 460.dp && maxHeight < 300.dp
        val actions: @Composable () -> Unit = {
            if (canPreview && !readingFile) IconButton(onClick = { onPreviewChange(true) }) { Icon(Icons.Default.PlayArrow, "预览") }
            if (readOnly && selectedFilePath != null && !readingFile) {
                OpenWorkspaceFileButton(repository, selectedProject.id, selectedFilePath)
            } else IconButton(onClick = onSave, enabled = !saving && !readingFile && selectedFilePath != null) {
                if (saving) CircularProgressIndicator(Modifier.size(20.dp)) else Icon(Icons.Default.Save, "保存")
            }
        }
        Row(Modifier.fillMaxSize()) {
            Column(Modifier.weight(1f).fillMaxHeight()) {
                if (!sideActions) {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Row(Modifier.weight(1f).heightIn(min = 48.dp).then(if (onSwitch != null) Modifier.clickable(
                            role = Role.Button, onClickLabel = "切换项目", onClick = onSwitch) else Modifier),
                            verticalAlignment = Alignment.CenterVertically) {
                            Text(selectedProject.name, Modifier.weight(1f, fill = false), style = MaterialTheme.typography.titleMedium,
                                maxLines = 1, overflow = TextOverflow.Ellipsis)
                            if (onSwitch != null) Icon(Icons.Default.ExpandMore, "切换项目")
                        }
                        if (inlineFiles) {
                            Column(Modifier.weight(1f).padding(horizontal = 8.dp)) {
                                FileChooser(files, selectedFilePath, onSelectFile)
                            }
                        }
                        actions()
                    }
                }
                if (!keyboardOpen && !inlineFiles) {
                    FileChooser(files, selectedFilePath, onSelectFile)
                    Spacer(Modifier.height(8.dp))
                }
                key(selectedProject.id, selectedFilePath) {
                    val body = Modifier.fillMaxWidth().weight(1f).padding(bottom = 8.dp)
                    when {
                        selectedFilePath == null -> WorkspaceHint("选择一个文件开始编辑。")
                        readingFile -> LinearProgressIndicator(Modifier.fillMaxWidth())
                        readOnly -> Column(body) {
                            when {
                                previewOpen -> Unit
                                !kind.isText && kind != WorkspaceFileKind.External ->
                                    WorkspaceDocument(repository, selectedProject.id, selectedFilePath)
                                fileContent.isEmpty() -> WorkspaceHint(
                                    if (kind == WorkspaceFileKind.External) "请用其他应用打开此格式。" else readOnlyReason.orEmpty(),
                                )
                                else -> WorkspaceTextPreview(fileContent, readOnlyReason)
                            }
                        }
                        else -> OutlinedTextField(
                            value = fileContent,
                            onValueChange = onContentChange,
                            modifier = body,
                            textStyle = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace),
                            placeholder = { Text("开始编写代码…") },
                        )
                    }
                }
            }
            if (sideActions) actions()
        }
    }
}

@Composable
private fun FileChooser(files: List<LocalWorkspaceFile>, selected: String?, onSelect: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Surface(onClick = { open = true }, enabled = files.isNotEmpty(), shape = MaterialTheme.shapes.small) {
        Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Text(selected ?: "选择文件", Modifier.weight(1f), style = MaterialTheme.typography.labelLarge,
                maxLines = 1, overflow = TextOverflow.StartEllipsis)
            Icon(Icons.Default.ExpandMore, "切换文件")
        }
    }
    if (open) Dialog(onDismissRequest = { open = false }) {
        Surface(shape = MaterialTheme.shapes.large) {
            LazyColumn(Modifier.fillMaxWidth().heightIn(max = 480.dp).selectableGroup().padding(12.dp)) {
                items(files, key = { it.path }) { file ->
                    val active = selected == file.path
                    Surface(
                        modifier = Modifier.fillMaxWidth().selectable(active, role = Role.RadioButton) {
                            open = false
                            onSelect(file.path)
                        },
                        shape = MaterialTheme.shapes.small,
                        color = if (active) MaterialTheme.colorScheme.secondaryContainer else Color.Transparent,
                    ) {
                        Text(file.path, Modifier.heightIn(min = 48.dp).padding(12.dp), style = MaterialTheme.typography.bodyMedium)
                    }
                }
            }
        }
    }
}

@Composable
internal fun CreateProjectDialog(onDismiss: () -> Unit, onCreate: (String, WorkspaceTemplate) -> Unit) {
    var name by rememberSaveable { mutableStateOf("") }
    var selected by rememberSaveable { mutableStateOf(WorkspaceTemplate.Html) }
    Dialog(onDismissRequest = onDismiss) {
        val keyboardOpen = WindowInsets.ime.getBottom(LocalDensity.current) > 0
        Surface(Modifier.imePadding(), shape = MaterialTheme.shapes.large) {
            BoxWithConstraints {
                val editingName = keyboardOpen && maxHeight < 210.dp
                Column(Modifier.padding(horizontal = 16.dp, vertical = if (editingName) 6.dp else 16.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    if (!editingName) Text("新建本地项目", style = MaterialTheme.typography.titleLarge)
                    val focus = LocalFocusManager.current
                    val inputMode = LocalInputModeManager.current
                    val keyboard = LocalSoftwareKeyboardController.current
                    fun finishName() {
                        if (inputMode.inputMode == InputMode.Keyboard) focus.moveFocus(FocusDirection.Next)
                        else focus.clearFocus()
                        keyboard?.hide()
                    }
                    Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            OutlinedTextField(
                                modifier = Modifier.weight(1f),
                                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                                keyboardActions = KeyboardActions(onDone = { finishName() }),
                                value = name, onValueChange = { name = it.take(80) }, singleLine = true, label = { Text("项目名称") },
                                supportingText = if (editingName) null else ({ Text("同时用作文件夹名，重名时自动加序号。") }),
                            )
                            if (editingName) TextButton(onClick = ::finishName) { Text("完成") }
                        }
                        if (!editingName) ProjectTemplateOptions(selected) { selected = it }
                    }
                    if (!editingName) Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        TextButton(onClick = onDismiss, modifier = Modifier.weight(1f)) { Text("取消") }
                        FilledTonalButton(onClick = { onCreate(name, selected) }, modifier = Modifier.weight(1f)) { Text("创建") }
                    }
                }
            }
        }
    }
}

@Composable
private fun ProjectTemplateOptions(selected: WorkspaceTemplate, onSelect: (WorkspaceTemplate) -> Unit) {
    Column(Modifier.selectableGroup()) {
        WorkspaceTemplate.entries.forEach { template ->
            Row(Modifier.fillMaxWidth().selectable(selected == template, role = Role.RadioButton) { onSelect(template) }
                .heightIn(min = 48.dp).padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                RadioButton(selected = selected == template, onClick = null)
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    Text(template.displayName, style = MaterialTheme.typography.bodyLarge)
                    Text(template.description, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.agent567Extra.secondaryText)
                }
            }
        }
    }
}

@Composable
internal fun WorkspaceTextPreview(text: String, hint: String? = null) {
    val blocks = remember(text) { previewTextBlocks(text) }
    LazyColumn(Modifier.fillMaxSize()) {
        if (hint != null) item { WorkspaceHint(hint) }
        items(blocks.size) { index ->
            SelectionContainer {
                Text(blocks[index].removeSuffix("\n").removeSuffix("\r"), Modifier.fillMaxWidth(),
                    style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace))
            }
        }
    }
}

@Composable
internal expect fun OpenWorkspaceFileButton(repository: LocalWorkspaceRepository, projectId: String, path: String)

@Composable
internal expect fun WorkspaceDocument(repository: LocalWorkspaceRepository, projectId: String, path: String)

@Composable
expect fun WorkspacePreview(
    projectId: String,
    entryPath: String,
    text: String,
    readOnlyReason: String?,
    repository: LocalWorkspaceRepository,
    onClose: () -> Unit,
)
