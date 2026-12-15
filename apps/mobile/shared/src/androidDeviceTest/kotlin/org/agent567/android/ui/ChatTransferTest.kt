package org.agent567.android.ui

import android.app.ActivityManager
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.lifecycle.Lifecycle
import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.flow.MutableStateFlow
import org.agent567.android.app.ThemeMode
import org.agent567.android.domain.session.QueuedInput
import org.agent567.android.domain.session.ToolTrace
import org.agent567.android.ui.chat.ChatQueueBar
import org.agent567.android.ui.chat.InlineReply
import org.agent567.android.ui.notifications.ChatTransferLifecycle
import org.agent567.android.ui.notifications.ChatTransferService
import org.agent567.android.ui.theme.Agent567Theme
import org.junit.Rule
import org.junit.runner.RunWith
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

@RunWith(AndroidJUnit4::class)
class ChatTransferTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    @Suppress("DEPRECATION") // The OS exposes the caller's own services.
    @Test fun activeTransferSurvivesBackgroundAndReleasesServiceWhileStillHidden() {
        val manager = rule.activity.getSystemService(ActivityManager::class.java)
        val active = MutableStateFlow(false)
        fun running() = manager.getRunningServices(100).any {
            it.service.className == ChatTransferService::class.java.name && it.foreground
        }
        rule.setContent { ChatTransferLifecycle(active) }
        rule.waitForIdle()
        assertFalse(running())
        active.value = true
        rule.waitUntil(5_000) { running() }
        try {
            rule.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
            assertTrue(running())
            active.value = false
            rule.waitUntil(6_000) { !running() }
        } finally {
            rule.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        }
        rule.waitForIdle()
        assertFalse(running())
    }

    @Test fun toolsStayBetweenTheCorrespondingSectionsOfTheReply() {
        val first = "先查🔎"
        val middle = "再读"
        val last = "这是检查结果"
        rule.setContent {
            Agent567Theme(ThemeMode.Light) {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    InlineReply(first + middle + last, listOf(
                        ToolTrace("completed", "a", "workspace_project_info", textOffset = first.length),
                        ToolTrace("completed", "b", "workspace_read_file", textOffset = first.length + middle.length),
                    ), streaming = false)
                }
            }
        }
        val labels = listOf(first, "查看项目状态", middle, "读取项目文件", last)
        rule.waitUntil(5_000) {
            labels.all { rule.onAllNodesWithText(it, substring = true, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        }
        val positions = labels.map {
            rule.onNodeWithText(it, substring = true, useUnmergedTree = true).fetchSemanticsNode().positionInRoot.y
        }
        assertTrue(positions.zipWithNext().all { (start, end) -> start < end }, positions.toString())
    }

    @Test fun consecutiveCallsCollapseInPlaceAndStayExpandedDuringStreaming() {
        val first = "先查🔎"
        val middle = "再检查设置"
        val text = "$first\n\n$middle"
        var calls by mutableStateOf(listOf(
            ToolTrace("completed", "a", "workspace_project_info", textOffset = first.length - 1),
            ToolTrace("started", "b", "workspace_read_file", textOffset = first.length + 2),
            ToolTrace("completed", "c", "workspace_project_info", textOffset = text.length),
            ToolTrace("completed", "d", "workspace_read_file", textOffset = text.length),
        ))
        rule.setContent {
            Agent567Theme(ThemeMode.Light) {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    InlineReply(text, calls, streaming = true)
                }
            }
        }
        val groups = rule.onAllNodesWithText("工具调用记录")
        groups.assertCountEquals(2)
        rule.onNodeWithText("查看项目状态", substring = true).assertDoesNotExist()
        rule.onNodeWithText("读取项目文件", substring = true).assertDoesNotExist()
        rule.onNodeWithText("执行中").assertExists()
        val separator = rule.onNodeWithText(middle, useUnmergedTree = true)
        rule.waitUntil(5_000) { rule.onAllNodesWithText(middle, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        val middleY = separator.fetchSemanticsNode().positionInRoot.y
        assertTrue(groups[0].fetchSemanticsNode().positionInRoot.y < middleY)
        assertTrue(middleY < groups[1].fetchSemanticsNode().positionInRoot.y)
        groups[0].performScrollTo().performClick()
        rule.onAllNodesWithText("读取项目文件", substring = true).assertCountEquals(1)
        rule.runOnIdle {
            calls = calls.toMutableList().apply {
                set(1, this[1].copy(phase = "completed", result = "读取成功"))
                add(2, ToolTrace("completed", "extra", "workspace_project_info", textOffset = first.length + 2))
            }
        }
        rule.onNodeWithText("执行中").assertDoesNotExist()
        rule.onAllNodesWithText("查看项目状态", substring = true).assertCountEquals(2)
        rule.onNodeWithText("读取项目文件", substring = true).performScrollTo().performClick()
        rule.onNodeWithText("读取成功", substring = true, useUnmergedTree = true).assertExists()
        groups[0].performScrollTo().performClick()
        rule.onNodeWithText("读取项目文件", substring = true).assertDoesNotExist()
        groups[1].performScrollTo().performClick()
        rule.onAllNodesWithText("查看项目状态", substring = true).assertCountEquals(1)
    }

    @Test fun queuedMessagesCanBeReviewedRemovedAndResumed() {
        val actions = mutableListOf<Boolean>()
        var pending by mutableStateOf(emptyList<QueuedInput>())
        var running by mutableStateOf(true)
        var resumed = false
        rule.setContent {
            Agent567Theme(ThemeMode.Dark) {
                ChatQueueBar(
                    pending, allowInsert = true,
                    onQueue = if (running) ({ insert ->
                        actions.add(insert)
                        pending = pending + QueuedInput(actions.size.toString(), "消息 ${actions.size}", insert)
                    }) else null,
                    onRemove = { id -> pending = pending.filterNot { it.id == id } },
                    onResume = if (running) null else ({ resumed = true }),
                )
            }
        }
        rule.onNodeWithText("插入").assertIsDisplayed().performClick()
        rule.onNodeWithText("排队").assertIsDisplayed().performClick()
        rule.onNodeWithText("待发 2").performClick()
        rule.onNodeWithText("消息 2").assertIsDisplayed()
        rule.onNodeWithContentDescription("移除第 1 条待发消息").performClick()
        rule.onNodeWithText("消息 1").assertDoesNotExist()
        rule.runOnIdle { running = false }
        rule.onNodeWithText("继续发送").performClick()
        rule.runOnIdle {
            assertEquals(listOf(true, false), actions)
            assertEquals("消息 2", pending.single().text)
            assertTrue(resumed)
        }
    }
}
