package org.agent567.android.ui

import android.app.Activity
import android.app.PendingIntent
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.requiredWidth
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import org.agent567.android.app.ThemeMode
import org.agent567.android.domain.workspace.InMemoryLocalWorkspaceRepository
import org.agent567.android.domain.workspace.LocalWorkspaceFile
import org.agent567.android.domain.workspace.LocalWorkspaceProject
import org.agent567.android.domain.workspace.LocalWorkspaceRepository
import org.agent567.android.domain.workspace.TermuxEnvironment
import org.agent567.android.domain.workspace.TermuxFeedback
import org.agent567.android.domain.workspace.TermuxResultReceiver
import org.agent567.android.domain.workspace.formatTermuxOutput
import org.agent567.android.domain.workspace.termuxInstallHint
import org.agent567.android.domain.workspace.termuxWorkdir
import org.agent567.android.domain.workspace.WorkspaceApk
import org.agent567.android.domain.workspace.WorkspaceApkSource
import org.agent567.android.domain.workspace.WorkspaceTemplate
import org.agent567.android.ui.theme.Agent567Theme
import org.agent567.android.ui.workspace.WorkspaceScreen
import org.agent567.android.ui.workspace.suggestedServicePort
import org.junit.Before
import org.junit.Rule
import org.junit.runner.RunWith
import java.io.OutputStream
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

@RunWith(AndroidJUnit4::class)
class WorkspaceInteractionTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    private val projects = listOf(
        LocalWorkspaceProject("first", "首页", WorkspaceTemplate.Html, 1L, 1L, directoryName = "首页"),
        LocalWorkspaceProject("second", "相册", WorkspaceTemplate.H5, 2L, 2L, directoryName = "相册"),
        LocalWorkspaceProject("android", "日历", WorkspaceTemplate.Android, 3L, 3L, directoryName = "日历"),
    )
    private var selectedId by mutableStateOf(projects.first().id)
    private var content by mutableStateOf("<p>old</p>")
    private var saved: String? = null
    private var previewRequested = false
    private var created: Pair<String, WorkspaceTemplate>? = null
    private var writeEnabled by mutableStateOf(false)
    private var executeEnabled by mutableStateOf(false)
    private var searchEnabled by mutableStateOf(false)
    private var command by mutableStateOf("git status --short")
    private val executions = mutableListOf<String>()
    private var checks = 0
    private var checkMessage = TermuxFeedback("未找到 git")
    private var output by mutableStateOf(TermuxFeedback())
    private var fallback by mutableStateOf("")
    private var copied: String? = null
    private var opened = false
    private val longFile = "mobile/src/pages/very-long-directory-name/嵌套文件名很长的测试文件.ts"
    private var selectedFile by mutableStateOf("index.html")
    private var permissionRequired by mutableStateOf(false)
    private var readRequests = 0
    private var running by mutableStateOf(false)
    private var apk: WorkspaceApk? = null
    private var apkCopied = false

    @Before
    fun showWorkspace() {
        rule.runOnUiThread { rule.activity.enableEdgeToEdge() }
        val repository = object : LocalWorkspaceRepository by InMemoryLocalWorkspaceRepository(), WorkspaceApkSource {
            override suspend fun findApk(treeUri: String, project: LocalWorkspaceProject): WorkspaceApk? {
                assertEquals("content://test/tree/workspace", treeUri)
                assertEquals(this@WorkspaceInteractionTest.projects.last(), project)
                return apk
            }

            override suspend fun copyApk(
                treeUri: String,
                project: LocalWorkspaceProject,
                expected: WorkspaceApk,
                output: OutputStream,
            ): String {
                apkCopied = true
                error("检测 APK 时不应复制文件")
            }
        }
        val file = LocalWorkspaceFile("index.html", 10L)
        rule.setContent {
            val density = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(density.density, 1.5f)) {
                Agent567Theme(ThemeMode.Light) {
                    Box(Modifier.requiredWidth(320.dp)) {
                        WorkspaceScreen(
                            projects = projects,
                            files = if (selectedId == "android") listOf(LocalWorkspaceFile("build_apk.py", 100L))
                                else listOf(file, LocalWorkspaceFile(longFile, 34L)),
                            selectedProjectId = selectedId,
                            selectedFilePath = selectedFile,
                            fileContent = content,
                            loading = false,
                            saving = false,
                            error = null,
                            repository = repository,
                            onBack = {},
                            onRefresh = {},
                            onCreateProject = { name, template -> created = name to template },
                            onSelectProject = { selectedId = it },
                            onSelectFile = { selectedFile = it },
                            onContentChange = { content = it },
                            onSave = { saved = content },
                            onDeleteProject = {},
                            onPreviewChange = { previewRequested = it },
                            previewOpen = false,
                            aiWriteEnabled = writeEnabled,
                            onAiWriteEnabled = { writeEnabled = it },
                            aiExecuteEnabled = executeEnabled,
                            onAiExecuteEnabled = { executeEnabled = it },
                            webSearchEnabled = searchEnabled,
                            onWebSearchEnabled = { searchEnabled = it },
                            externalRootUri = "content://test/tree/workspace",
                            termuxEnvironment = TermuxEnvironment(true, !permissionRequired, "测试环境",
                                workdir = "/sdcard/应用/${projects.first { it.id == selectedId }.name}", permissionRequired = permissionRequired),
                            termuxCommand = command,
                            termuxRunning = running,
                            onTermuxCommandChange = { command = it },
                            onCheckTermuxCommand = { checks++; checkMessage },
                            termuxOutput = output,
                            onRunTermux = { executions.add(command) },
                            termuxFallbackCommand = fallback,
                            onPrepareTermuxFallback = { fallback = "test: $command" },
                            onCopyTermuxCommand = { copied = it },
                            onOpenTermux = { opened = true },
                            onReadTermuxOutput = { readRequests++ },
                        )
                    }
                }
            }
        }
    }

    @Test fun oversizedSingleLineStaysOutOfAutofillAndTheNextFileIsEditable() {
        rule.onNode(hasSetTextAction()).performClick()
        rule.runOnIdle {
            selectedFile = longFile
            content = "文".repeat(1_135_818)
        }
        rule.onNode(hasSetTextAction()).assertDoesNotExist()
        rule.onNodeWithContentDescription("保存").assertDoesNotExist()
        rule.onNodeWithContentDescription("用其他应用打开").assertExists()
        rule.onNodeWithText("长文本已切换为分段只读预览。").assertExists()
        rule.onAllNodes(hasText("文", substring = true)).fetchSemanticsNodes().forEach { node ->
            val text = node.config[androidx.compose.ui.semantics.SemanticsProperties.Text]
            assertTrue(text.all { it.length <= 2048 })
        }
        rule.runOnIdle {
            selectedFile = "index.html"
            content = "<p>small</p>"
        }
        rule.onNode(hasSetTextAction()).performTextReplacement("完成")
        rule.onNodeWithContentDescription("保存").performClick()
        rule.runOnIdle { assertEquals("完成", saved) }
    }

    @Test fun savesEditedHtmlAndRequestsPreview() {
        val edited = "<p>new</p>"
        val editor = rule.onNode(hasSetTextAction())
        val save = rule.onNodeWithContentDescription("保存")
        val preview = rule.onNodeWithContentDescription("预览")
        editor.performTextReplacement(edited)
        // The system IME can resize the window after Compose has gone idle.
        rule.waitUntil(5_000) { editor.isDisplayed() && save.isDisplayed() && preview.isDisplayed() }
        editor.assertIsFocused().assertHeightIsAtLeast(40.dp).assertTextContains(edited)
        save.assertIsDisplayed().performClick()
        rule.runOnIdle {
            assertEquals(edited, saved)
            assertFalse(previewRequested)
        }
        preview.assertIsDisplayed().performClick()
        rule.runOnIdle { assertTrue(previewRequested) }
    }

    @Test fun switchesProjectFromTheCompactEditor() {
        rule.onNodeWithContentDescription("切换项目").assertIsDisplayed().performClick()
        rule.onNode(hasText("相册") and hasAnyAncestor(isDialog())).assertIsDisplayed().performClick()
        rule.onNode(isDialog()).assertDoesNotExist()
        rule.onNode(hasContentDescription("切换项目") and hasText("相册")).assertIsDisplayed()
        rule.runOnIdle { assertEquals("second", selectedId) }
    }

    @Test fun longFileSelectionKeepsActionsAvailable() {
        rule.onNodeWithContentDescription("切换文件").performClick()
        rule.onNodeWithText(longFile).performClick()
        rule.onNode(isDialog()).assertDoesNotExist()
        rule.runOnIdle { assertEquals(longFile, selectedFile) }
        rule.onNodeWithContentDescription("预览").assertDoesNotExist()
        rule.onNodeWithContentDescription("保存").assertIsDisplayed().performClick()
        rule.onNodeWithContentDescription("切换文件").performClick()
        rule.onNodeWithText("index.html").performClick()
        rule.onNodeWithContentDescription("预览").assertIsDisplayed()
    }

    @Test fun createsProjectWithTheLastTemplate() {
        rule.onNodeWithContentDescription("新建项目").assertIsDisplayed().performClick()
        val name = rule.onNode(hasSetTextAction() and hasAnyAncestor(isDialog()))
        name.performTextInput("demo")
        name.performImeAction()
        name.assertIsNotFocused()
        val last = WorkspaceTemplate.entries.last()
        val template = rule.onNodeWithText(last.displayName)
        template.performScrollTo().assertIsDisplayed().performClick()
        template.assertIsSelected()
        rule.onNodeWithText("创建").assertIsDisplayed().performClick()
        rule.onNode(isDialog()).assertDoesNotExist()
        rule.runOnIdle { assertEquals("demo" to last, created) }
    }

    @Test fun togglesEachPermissionIndependently() {
        rule.onNodeWithText("设置").assertIsDisplayed().performClick()
        val permissions = listOf("允许 AI 写入当前项目", "允许 AI 执行项目命令", "允许 AI 联网搜索")
        permissions.forEachIndexed { index, label ->
            val toggle = rule.onNodeWithText(label)
            toggle.performScrollTo().assertIsDisplayed().assertIsOff().performClick()
            toggle.assertIsOn()
            rule.runOnIdle {
                assertEquals(index == 0, writeEnabled)
                assertEquals(index == 1, executeEnabled)
                assertEquals(index == 2, searchEnabled)
            }
            toggle.performClick()
            toggle.assertIsOff()
        }
    }

    @Test fun runsOnlyAfterConfirmingTheEditedCommand() {
        rule.onNodeWithText("运行").assertIsDisplayed().performClick()
        val command = rule.onNode(hasSetTextAction())
        command.performTextReplacement("node --version")
        command.performImeAction()
        command.assertIsNotFocused()
        rule.runOnIdle { assertTrue(executions.isEmpty()) }
        val run = rule.onNodeWithText("确认并执行")
        run.performScrollTo().assertIsDisplayed().performClick()
        rule.onNode(hasText("node --version", substring = true) and hasAnyAncestor(isDialog())).assertExists()
        rule.onNodeWithText("取消").assertIsDisplayed().performClick()
        rule.runOnIdle { assertTrue(executions.isEmpty()) }
        rule.onNode(hasSetTextAction()).assertIsNotFocused().assertTextContains("node --version")

        run.performScrollTo().assertIsDisplayed().performClick()
        rule.onNodeWithText("执行").assertIsDisplayed().performClick()
        rule.onNode(isDialog()).assertDoesNotExist()
        rule.runOnIdle { assertEquals(listOf("node --version"), executions) }
    }

    @Test fun primaryStorageMappingDoesNotDependOnTermuxHomeLinks() {
        val projectId = "project-${UUID.randomUUID()}"
        val tree = "content://com.android.externalstorage.documents/tree/"
        assertEquals("/sdcard/耳根/$projectId", termuxWorkdir("${tree}primary%3A%E8%80%B3%E6%A0%B9", projectId))
        assertEquals("/sdcard/app%2Fname/$projectId", termuxWorkdir("${tree}primary%3Aapp%252Fname", projectId))
        assertEquals(null, termuxWorkdir("${tree}primary%3A..%2Fother", projectId))
        assertEquals(null, termuxWorkdir("${tree}0123-4567%3Atest", projectId))
        assertEquals("/sdcard/apps/记账 App (2)", termuxWorkdir("${tree}primary%3Aapps", "记账 App (2)"))
        for (invalid in listOf("", ".", "..", "../app", "a/b", "a\\b", "a\nb")) {
            assertEquals(null, termuxWorkdir("${tree}primary%3Aapps", invalid))
        }
    }

    @Test fun runPageCopiesOnlyTheActualWorkingDirectory() {
        rule.onNodeWithText("运行").performClick()
        rule.onNodeWithText("工作目录：/sdcard/应用/首页").performScrollTo().assertIsDisplayed()
        rule.onNodeWithContentDescription("复制工作目录路径").performClick()
        rule.runOnIdle {
            assertEquals("/sdcard/应用/首页", copied)
            assertTrue(executions.isEmpty())
        }
    }

    @Test fun androidBuildShortcutRequiresConfirmationAndShowsOutputPath() {
        rule.runOnIdle { selectedId = "android" }
        rule.onNodeWithText("运行").performClick()
        rule.onNodeWithText("复制 Termux 工具安装命令").performScrollTo().performClick()
        rule.runOnIdle { assertTrue(copied.orEmpty().startsWith("pkg install python kotlin")) }
        rule.onNodeWithText("填入调试 APK 构建命令").performScrollTo().performClick()
        rule.onNodeWithText("确认并执行").performScrollTo().performClick()
        rule.onNode(hasText("工作目录：/sdcard/应用/日历") and hasAnyAncestor(isDialog())).assertExists()
        rule.runOnIdle { assertTrue(executions.isEmpty()) }
        rule.onNodeWithText("执行").assertIsDisplayed().performClick()
        rule.runOnIdle { assertEquals(listOf("python -I build_apk.py"), executions) }
        rule.onNodeWithContentDescription("复制 APK 文件路径").performScrollTo().performClick()
        rule.runOnIdle { assertEquals("/sdcard/应用/日历/app/build/outputs/apk/debug/app-debug.apk", copied) }
    }

    @Test fun apkDetectionFollowsBuildResultsRefreshAndProjectChanges() {
        rule.runOnIdle { selectedId = "android" }
        rule.onNodeWithText("运行").performClick()
        rule.onNodeWithText("填入调试 APK 构建命令").performScrollTo().performClick()
        val install = rule.onNodeWithText("安装 APK")
        rule.waitUntil(5_000) { rule.onAllNodesWithText("未找到调试 APK", substring = true).fetchSemanticsNodes().isNotEmpty() }
        install.assertIsNotEnabled()
        rule.runOnIdle {
            running = true
            apk = WorkspaceApk("content://test/app-debug.apk", 4096, 1_700_000_000_000)
        }
        install.assertIsNotEnabled()
        rule.onNodeWithText("刷新 APK").assertIsNotEnabled()
        rule.runOnIdle {
            running = false
            output = formatTermuxOutput("failed\n__567_EXIT__=1").first
        }
        rule.onNodeWithText("本次构建失败，已有 APK 可能是旧包", substring = true).assertExists()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("· 修改时间", substring = true).fetchSemanticsNodes().isNotEmpty() }
        rule.runOnIdle { output = TermuxFeedback("未收到回执") }
        rule.onNodeWithText("本次构建结果未知", substring = true).assertExists()
        rule.runOnIdle { output = formatTermuxOutput("ok\n__567_EXIT__=0").first }
        rule.onNodeWithText("可能是旧包", substring = true).assertDoesNotExist()
        rule.waitUntil(5_000) { rule.onAllNodes(hasText("安装 APK") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        install.performScrollTo().assertIsDisplayed()
        rule.runOnIdle { apk = null }
        rule.onNodeWithText("刷新 APK").performScrollTo().performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("未找到调试 APK", substring = true).fetchSemanticsNodes().isNotEmpty() }
        install.assertIsNotEnabled()
        rule.runOnIdle {
            assertFalse(apkCopied)
            selectedId = "second"
        }
        install.assertDoesNotExist()
        rule.onNodeWithText("刷新 APK").assertDoesNotExist()
    }

    @Test fun checkingTheEnvironmentDoesNotExecuteTheProjectCommand() {
        fun checkAndAwaitResult(expected: String) {
            rule.onNodeWithText("检测 Termux、目录和命令").performScrollTo().assertIsEnabled().performClick()
            rule.waitUntil(5_000) { rule.onAllNodesWithText(expected).fetchSemanticsNodes().isNotEmpty() }
            rule.onNodeWithText(expected).performScrollTo().assertIsDisplayed()
        }
        rule.onNodeWithText("运行").performClick()
        rule.runOnIdle { assertEquals(0, checks) }
        checkAndAwaitResult("未找到 git")
        rule.onNode(hasSetTextAction()).performTextReplacement("node --version")
        rule.onNodeWithText("未找到 git").assertDoesNotExist()
        rule.runOnIdle { checkMessage = TermuxFeedback("未找到 node") }
        checkAndAwaitResult("未找到 node")
        rule.runOnIdle { selectedId = "second" }
        rule.onNodeWithText("未找到 node").assertDoesNotExist()
        rule.runOnIdle {
            assertEquals(2, checks)
            assertTrue(executions.isEmpty())
        }
    }

    @Test fun servicePreviewOffersLocalPortAndPowerSavingHelpWithoutLaunchingCommands() {
        assertEquals(3101, suggestedServicePort("listening on http://127.0.0.1:3101/", WorkspaceTemplate.Node))
        assertEquals(5173, suggestedServicePort("http://localhost:5173", WorkspaceTemplate.H5))
        assertEquals(8080, suggestedServicePort("http://example.org:1234", WorkspaceTemplate.Php))
        assertEquals(3000, suggestedServicePort("http://127.0.0.1:65536", WorkspaceTemplate.Node))
        rule.onNodeWithText("运行").performClick()
        rule.onNodeWithText("预览本机服务 · 3000").performScrollTo().assertIsDisplayed()
        rule.onNodeWithText("省电策略设为「无限制」", substring = true).performScrollTo().assertIsDisplayed()
        rule.runOnIdle {
            assertTrue(executions.isEmpty())
            assertEquals(0, checks)
        }
    }

    @Test fun closingPreviewAfterChangingPortKeepsRunPanelAndCommandVisible() {
        rule.onNodeWithText("运行").performClick()
        rule.onNode(hasSetTextAction()).performTextReplacement("node server.js")
        rule.onNodeWithText("预览本机服务 · 3000").performScrollTo().performClick()
        val port = rule.onNode(hasSetTextAction() and hasAnyAncestor(isDialog()))
        port.performClick().performTextReplacement("65536")
        rule.onNodeWithContentDescription("重新加载服务").assertIsNotEnabled()
        port.performTextReplacement("3007")
        rule.onNodeWithContentDescription("重新加载服务").assertIsEnabled().performClick()
        rule.onNodeWithContentDescription("关闭服务预览").performClick()
        rule.onNode(isDialog()).assertDoesNotExist()
        rule.onNode(hasSetTextAction()).assertIsNotFocused().assertTextContains("node server.js")
        rule.onNodeWithText("运行").assertIsDisplayed()
        rule.runOnIdle { assertTrue(executions.isEmpty()) }
    }

    @Test fun cancelledProbeInvalidatesItsPendingIntent() = runBlocking {
        val id = UUID.randomUUID().toString()
        val callback = TermuxResultReceiver.createCallback(rule.activity, "first", id, probeTool = "git")
        val pending = launch(start = CoroutineStart.UNDISPATCHED) { TermuxResultReceiver.awaitProbe(id) }
        pending.cancelAndJoin()
        assertFailsWith<PendingIntent.CanceledException> { callback.send() }
        assertTrue(TermuxResultReceiver.awaitProbe(id).text.contains("过期"))
    }

    @Test fun probeDistinguishesStorageProjectAndMissingToolsFromCompletedRuns() {
        val cases = mapOf(0 to "检测通过", 71 to "termux-setup-storage", 72 to "重新选择共享目录", 127 to "pkg install git")
        for ((exitCode, expected) in cases) {
            val id = UUID.randomUUID().toString()
            val callback = TermuxResultReceiver.createCallback(rule.activity, "first", id, probeTool = "git")
            callback.send(rule.activity, Activity.RESULT_OK, Intent().putExtra("result", Bundle().apply {
                putInt("err", Activity.RESULT_OK)
                putInt("exitCode", exitCode)
            }))
            val summary = runBlocking { TermuxResultReceiver.awaitProbe(id) }
            assertTrue(summary.text.contains(expected), summary.text)
            assertEquals(if (exitCode == 71 || exitCode == 127) expected else null, summary.copyCommand)
            assertEquals(null, TermuxResultReceiver.resultWithoutLog("first", id))
        }
    }

    @Test fun termuxCallbacksAreBoundToTheirOwnRunAndProject() {
        val denied = UUID.randomUUID().toString()
        val finished = UUID.randomUUID().toString()
        val first = TermuxResultReceiver.createCallback(rule.activity, "first", denied)
        val second = TermuxResultReceiver.createCallback(rule.activity, "second", finished)
        second.send(rule.activity, Activity.RESULT_OK, Intent().putExtra("result", Bundle().apply {
            putInt("err", Activity.RESULT_OK)
            putInt("exitCode", 127)
        }))
        first.send(rule.activity, Activity.RESULT_OK, Intent().putExtra("result", Bundle().apply {
            putInt("err", 2)
            putString("errmsg", "RunCommandService requires `allow-external-apps` … private details")
        }))
        rule.waitUntil(5_000) {
            TermuxResultReceiver.resultWithoutLog("first", denied) != null &&
                TermuxResultReceiver.resultWithoutLog("second", finished) != null
        }
        val rejection = TermuxResultReceiver.resultWithoutLog("first", denied).orEmpty()
        assertTrue(rejection.contains("命令未启动"))
        assertFalse(rejection.contains("private details"))
        assertEquals(null, TermuxResultReceiver.resultWithoutLog("second", denied))
        assertTrue(TermuxResultReceiver.resultWithoutLog("second", finished).orEmpty().contains("退出码 127"))
    }

    @Test fun setupCopiesOnlyTheConfigurationAndLeavesExecutionToTheUser() {
        rule.onNodeWithText("运行").performClick()
        rule.onNodeWithText("复制配置命令").performScrollTo().assertIsDisplayed().performClick()
        rule.runOnIdle {
            assertTrue(copied.orEmpty().contains("allow-external-apps=true"))
            assertTrue(copied.orEmpty().contains("termux-reload-settings"))
            assertFalse(copied.orEmpty().contains(command))
            assertTrue(executions.isEmpty())
            assertFalse(opened)
        }
        rule.onNodeWithText("打开 Termux").performScrollTo().performClick()
        rule.runOnIdle { assertTrue(opened) }
    }

    @Test fun copiesTheEditedCommandStorageSetupAndSuggestedFixesWithoutRunningAnything() {
        rule.onNodeWithText("运行").performClick()
        rule.onNode(hasSetTextAction()).performTextReplacement("node server.js")
        rule.onNodeWithContentDescription("复制运行命令").performScrollTo().assertIsDisplayed().performClick()
        rule.runOnIdle {
            assertEquals("(cd -- '/sdcard/应用/首页' && node server.js)", copied)
            copied = null
            checkMessage = termuxInstallHint("node")
        }
        rule.onNodeWithText("确认并执行").performScrollTo().performClick()
        rule.onNodeWithContentDescription("复制运行命令（含项目路径）").performScrollTo().performClick()
        rule.runOnIdle { assertEquals("(cd -- '/sdcard/应用/首页' && node server.js)", copied) }
        rule.onNodeWithText("取消").performClick()
        rule.onNodeWithText("检测 Termux、目录和命令").performScrollTo().performClick()
        rule.onNodeWithContentDescription("复制 pkg install nodejs").performScrollTo().performClick()
        rule.runOnIdle { assertEquals("pkg install nodejs", copied) }
        rule.onNodeWithContentDescription("复制 termux-setup-storage").performScrollTo().performClick()
        rule.runOnIdle {
            assertEquals("termux-setup-storage", copied)
            output = formatTermuxOutput("CANNOT LINK EXECUTABLE \"node\": __hash_memory\n__567_EXIT__=1").first
        }
        rule.onNodeWithText("复制 pkg install libc++").performScrollTo().performClick()
        rule.runOnIdle { assertEquals("pkg install libc++", copied) }
        rule.onNodeWithContentDescription("复制运行输出").performScrollTo().performClick()
        rule.runOnIdle {
            assertEquals(output.text, copied)
            assertTrue(executions.isEmpty())
            assertFalse(opened)
        }
    }

    @Test fun manualRunAndOutputAreAvailableWithoutSystemCommandPermission() {
        rule.runOnIdle { permissionRequired = true }
        rule.onNodeWithText("运行").assertIsDisplayed().performClick()
        rule.onNodeWithText("复制命令").assertDoesNotExist()
        rule.onNodeWithText("打开 Termux").assertIsDisplayed()
        rule.onNodeWithText("确认并执行").assertDoesNotExist()
        rule.onNodeWithText("申请 Android 授权（系统支持时）").performScrollTo().assertIsDisplayed()
        rule.onNodeWithText("复制配置命令").performScrollTo().performClick()
        rule.runOnIdle {
            assertTrue(copied.orEmpty().contains("allow-external-apps=true"))
            assertTrue(copied.orEmpty().contains("termux-reload-settings"))
            assertFalse(executions.isNotEmpty())
        }
        rule.onNodeWithText("生成手动命令").performScrollTo().assertIsDisplayed().performClick()
        rule.onNodeWithText("test: git status --short").performScrollTo().assertIsDisplayed()
        rule.onNodeWithText("复制命令").performScrollTo().assertIsDisplayed().performClick()
        rule.runOnIdle {
            assertEquals("test: git status --short", copied)
            assertFalse(opened)
        }
        rule.onNodeWithText("打开 Termux").performScrollTo().assertIsDisplayed().performClick()
        rule.onNodeWithText("读取运行结果").performScrollTo().assertIsDisplayed().performClick()
        rule.runOnIdle {
            assertEquals(1, readRequests)
            assertTrue(opened)
            assertTrue(executions.isEmpty())
        }
    }
}
