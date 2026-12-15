package org.agent567.android.ui.workspace

import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.agent567.android.app.ThemeMode
import org.agent567.android.domain.workspace.APK_BUILD_SCRIPT
import org.agent567.android.domain.workspace.APK_INSTALL_TOOLS
import org.agent567.android.domain.workspace.InMemoryLocalWorkspaceRepository
import org.agent567.android.domain.workspace.LocalWorkspaceFile
import org.agent567.android.domain.workspace.LocalWorkspaceProject
import org.agent567.android.domain.workspace.TermuxInstallSource
import org.agent567.android.domain.workspace.WorkspaceTemplate
import org.agent567.android.ui.theme.Agent567Theme
import org.junit.Rule
import org.junit.runner.RunWith
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

@RunWith(AndroidJUnit4::class)
class TermuxInstallSourceUiTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun selectingCernetAndSwitchingBackChangesOnlyTheCopiedTemplateCommand() {
        val repository = InMemoryLocalWorkspaceRepository()
        val project = LocalWorkspaceProject("android", "日历", WorkspaceTemplate.Android, 1L, 1L)
        var source by mutableStateOf(TermuxInstallSource.Current)
        var copied = ""
        rule.setContent {
            Agent567Theme(ThemeMode.Light) {
                WorkspaceScreen(
                    projects = listOf(project), files = listOf(LocalWorkspaceFile(APK_BUILD_SCRIPT, 100L)),
                    selectedProjectId = project.id, selectedFilePath = null, fileContent = "",
                    loading = false, saving = false, error = null, repository = repository,
                    onBack = {}, onRefresh = {}, onCreateProject = { _, _ -> }, onSelectProject = {},
                    onSelectFile = {}, onContentChange = {}, onSave = {}, onDeleteProject = {},
                    onPreviewChange = {}, previewOpen = false, aiWriteEnabled = false, onAiWriteEnabled = {},
                    externalRootUri = "content://test/tree/workspace",
                    termuxInstallSource = source, onTermuxInstallSourceChange = { source = it },
                    onCopyTermuxCommand = { copied = it }, onRunTermux = { error("只应复制命令") },
                )
            }
        }
        rule.onNodeWithText("设置").performClick()
        rule.onNodeWithText("默认源（Termux 当前源）").performScrollTo().assertIsSelected()
        rule.onNodeWithText("CERNET 镜像").performScrollTo().performClick()
        rule.onNodeWithText("CERNET 镜像").assertIsSelected()
        rule.onNodeWithText("运行").performClick()
        rule.onNodeWithText("复制 Termux 工具安装命令").performScrollTo().performClick()
        rule.runOnIdle { assertTrue("mirrors.cernet.edu.cn" in copied) }
        rule.onNodeWithText("设置").performClick()
        rule.onNodeWithText("默认源（Termux 当前源）").performScrollTo().performClick()
        rule.onNodeWithText("运行").performClick()
        rule.onNodeWithText("复制 Termux 工具安装命令").performScrollTo().performClick()
        rule.runOnIdle { assertEquals(APK_INSTALL_TOOLS, copied) }
    }
}
