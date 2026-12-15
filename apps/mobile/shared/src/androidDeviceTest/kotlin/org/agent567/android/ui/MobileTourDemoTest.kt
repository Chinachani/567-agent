package org.agent567.android.ui

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.agent567.android.app.ThemeMode
import org.agent567.android.ui.components.MobileTourDemo
import org.agent567.android.ui.theme.Agent567Theme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class MobileTourDemoTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    private val navigation = mutableListOf<String>()

    private fun showDemo(mode: ThemeMode, bounds: Modifier = Modifier, fontScale: Float = 1f) {
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale)) {
                Agent567Theme(mode) {
                    Box(bounds) {
                        MobileTourDemo(
                            onPrevious = { navigation += "previous" },
                            onNext = { navigation += "next" },
                            onSkip = { navigation += "skip" },
                        )
                    }
                }
            }
        }
    }

    private fun tap(label: String) {
        rule.onNodeWithText(label).performScrollTo().assertIsDisplayed().assertIsEnabled().performClick()
    }

    @Test
    fun sendAndAllowOnceRequireExplicitActionsBeforeAdvancing() {
        showDemo(ThemeMode.Light)
        rule.onNodeWithText("模拟对话").assertIsDisplayed()
        rule.onNodeWithText("不消耗额度", substring = true).assertIsDisplayed()
        rule.onNodeWithText("明天上午订会议室", substring = true).assertExists()
        rule.onNode(hasSetTextAction()).assertDoesNotExist()
        rule.onNodeWithText("模拟审批").assertDoesNotExist()
        rule.onNodeWithText("下一步").assertDoesNotExist()
        rule.onNodeWithText("模拟发送").performScrollTo().assertHeightIsAtLeast(48.dp)
        tap("模拟发送")
        rule.onNodeWithText("模拟发送").assertDoesNotExist()
        rule.onNodeWithText("预订会议室", substring = true).performScrollTo().assertIsDisplayed()
        rule.onNodeWithText("模拟审批").performScrollTo().assertIsDisplayed()
        rule.onNodeWithText("不会写入真实文件", substring = true).assertExists()
        rule.onNodeWithText("下一步").assertDoesNotExist()
        tap("仅允许这一次")
        rule.onNodeWithText("模拟结果").performScrollTo().assertIsDisplayed()
        rule.onNodeWithText("已模拟保存", substring = true).assertExists()
        rule.onNodeWithText("拒绝").assertDoesNotExist()
        rule.runOnIdle { assertEquals(emptyList<String>(), navigation) }
        tap("下一步")
        rule.runOnIdle { assertEquals(listOf("next"), navigation) }
    }

    @Test
    fun denialCanFinishOrBeReconsideredOnNarrowDarkScreenWithLargeText() {
        showDemo(ThemeMode.Dark, Modifier.size(248.dp, 380.dp), fontScale = 1.8f)
        tap("模拟发送")
        tap("拒绝")
        rule.onNodeWithText("已拒绝创建文件", substring = true).assertIsDisplayed()
        rule.onNodeWithText("已模拟保存", substring = true).assertDoesNotExist()
        rule.onNodeWithText("下一步").performScrollTo().assertIsDisplayed().assertIsEnabled()
        tap("重新选择")
        rule.onNodeWithText("下一步").assertDoesNotExist()
        tap("仅允许这一次")
        rule.onNodeWithText("已模拟保存", substring = true).performScrollTo().assertIsDisplayed()
        tap("重新选择")
        tap("拒绝")
        tap("下一步")
        rule.runOnIdle { assertEquals(listOf("next"), navigation) }
    }

    @Test
    fun previousSkipAndSystemBackRemainAccessibleOnShortScreens() {
        showDemo(ThemeMode.Light, Modifier.size(520.dp, 230.dp), fontScale = 1.5f)
        for (action in listOf("模拟发送", "拒绝", "下一步")) {
            rule.onNodeWithText(action).performScrollTo().assertIsDisplayed()
            rule.onNodeWithText("上一步").assertIsDisplayed().performClick()
            rule.onNodeWithText("跳过").assertIsDisplayed().performClick()
            if (action != "下一步") tap(action)
        }
        rule.runOnIdle { rule.activity.onBackPressedDispatcher.onBackPressed() }
        rule.runOnIdle {
            assertEquals(listOf("previous", "skip", "previous", "skip", "previous", "skip", "previous"), navigation)
        }
    }

    @Test
    fun leavingAndReenteringStartsWithAnUnsentExample() {
        val visible = mutableStateOf(true)
        rule.setContent {
            Agent567Theme(ThemeMode.Dark) {
                if (visible.value) MobileTourDemo(onPrevious = {}, onNext = {}, onSkip = { visible.value = false })
            }
        }
        tap("模拟发送")
        tap("仅允许这一次")
        rule.onNodeWithText("跳过").performClick()
        rule.onNodeWithText("模拟对话").assertDoesNotExist()
        rule.runOnIdle { visible.value = true }
        rule.onNodeWithText("模拟发送").performScrollTo().assertIsDisplayed()
        rule.onNodeWithText("模拟审批").assertDoesNotExist()
        rule.onNodeWithText("模拟结果").assertDoesNotExist()
    }
}
