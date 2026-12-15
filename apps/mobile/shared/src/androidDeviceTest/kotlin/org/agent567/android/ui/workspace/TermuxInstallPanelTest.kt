package org.agent567.android.ui.workspace

import android.app.Activity
import android.content.ContextWrapper
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertRangeInfoEquals
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.test.ext.junit.runners.AndroidJUnit4
import java.util.UUID
import org.agent567.android.app.ThemeMode
import org.agent567.android.domain.workspace.AndroidTermuxInstallHistory
import org.agent567.android.domain.workspace.TermuxExecutionRequest
import org.agent567.android.domain.workspace.TermuxInstallProgress
import org.agent567.android.domain.workspace.TermuxResultReceiver
import org.agent567.android.ui.theme.Agent567Theme
import org.junit.Rule
import org.junit.runner.RunWith
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertTrue

@RunWith(AndroidJUnit4::class)
class TermuxInstallPanelTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun progressTracksTheCurrentStageAndRequiresConfirmationBeforeForgettingAnUncertainRun() {
        val progress = mutableStateOf(TermuxInstallProgress("run", "git"))
        var dismissed: String? = null
        rule.setContent {
            Agent567Theme(ThemeMode.Light) {
                TermuxInstallPanel(progress.value, {
                    progress.value = progress.value.copy(stage = "下载", percent = 42)
                }, { dismissed = it }, {})
            }
        }
        val bar = rule.onNode(SemanticsMatcher.keyIsDefined(SemanticsProperties.ProgressBarRangeInfo))
        bar.assertRangeInfoEquals(ProgressBarRangeInfo.Indeterminate)
        rule.onNodeWithText("核对进度").performClick()
        rule.onNodeWithText("git · 下载 42%").assertIsDisplayed()
        bar.assertRangeInfoEquals(ProgressBarRangeInfo(0.42f, 0f..1f))
        rule.runOnIdle { progress.value = TermuxInstallProgress("run", "git", needsCheck = true) }
        rule.onNodeWithText("停止跟踪").performClick()
        rule.onNodeWithText("继续跟踪").performClick()
        rule.runOnIdle {
            assertNull(dismissed)
            progress.value = TermuxInstallProgress("run", "git", "安装完成", finished = true)
        }
        bar.assertDoesNotExist()
        rule.onNodeWithText("关闭结果").performClick()
        rule.runOnIdle { assertEquals("run", dismissed) }
    }

    @Test
    fun receiverCanRecoverAStoredRunWithoutAnInMemoryCallback() {
        val runId = UUID.randomUUID().toString()
        val context = object : ContextWrapper(rule.activity) {
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("$name-$runId", mode)
        }
        val history = AndroidTermuxInstallHistory(context)
        val request = TermuxExecutionRequest(runId, "/sdcard/demo", "install:git")
        try {
            history.begin("content://tree", "demo", "git", request)
            assertFailsWith<IllegalStateException> { history.begin("content://tree", "other", "git", request) }
            val intent = Intent().setAction(runId).putExtra("result", Bundle().apply {
                putInt("err", Activity.RESULT_OK)
                putInt("exitCode", 0)
            })
            TermuxResultReceiver().onReceive(context, intent)
            val restored = AndroidTermuxInstallHistory(context)
            assertNull(restored.receipt("other", runId))
            assertTrue(restored.receipt("demo", runId).orEmpty().contains("安装完成"))
            assertEquals(0, restored.lastInstall()?.progress?.exitCode)
        } finally {
            history.clearInstall(runId)
        }
    }
}
