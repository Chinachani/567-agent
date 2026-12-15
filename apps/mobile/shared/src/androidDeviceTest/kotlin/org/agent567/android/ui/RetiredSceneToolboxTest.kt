package org.agent567.android.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.agent567.android.app.ThemeMode
import org.agent567.android.domain.conversation.RemoteToolboxAbility
import org.agent567.android.domain.device.DeviceStatus
import org.agent567.android.ui.theme.Agent567Theme
import org.agent567.android.ui.toolbox.ToolboxScreen
import org.junit.Rule
import org.junit.runner.RunWith
import kotlin.test.Test
import kotlin.test.assertEquals

@RunWith(AndroidJUnit4::class)
class RetiredSceneToolboxTest {
    @get:Rule val composeRule = createAndroidComposeRule<ComponentActivity>()

    @Test fun onlineCatalogFailureRetriesOnTheSameComputerAndOnlyOfflineOffersDevices() {
        var status by mutableStateOf(DeviceStatus.Online)
        val failure = "暂时无法读取能力目录，请刷新重试"
        var refreshes = 0
        var connections = 0
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                ToolboxScreen(
                    title = "电脑端能力管理", abilities = emptyList(), query = "", loading = false,
                    error = failure, onQueryChange = {}, onRefresh = { refreshes++ }, onInstall = {},
                    onConnectDesktop = { connections++ }, onBack = {}, deviceName = "DEV-PC", deviceStatus = status,
                )
            }
        }
        composeRule.onNodeWithText(failure).assertIsDisplayed()
        composeRule.onNodeWithText("这台电脑当前离线").assertDoesNotExist()
        composeRule.onNodeWithText("查看远程设备").assertDoesNotExist()
        composeRule.onNodeWithText("重试").performClick()
        composeRule.runOnIdle {
            assertEquals(1, refreshes)
            assertEquals(0, connections)
            status = DeviceStatus.Connecting
        }
        composeRule.onNodeWithText("正在恢复这台电脑的连接…").assertIsDisplayed()
        composeRule.onNodeWithText(failure).assertDoesNotExist()
        composeRule.onNodeWithText("查看远程设备").assertDoesNotExist()
        composeRule.onNodeWithContentDescription("刷新工具箱").assertIsNotEnabled()
        composeRule.runOnIdle { status = DeviceStatus.Offline }
        composeRule.onNodeWithText("这台电脑当前离线").assertIsDisplayed()
        composeRule.onNodeWithText("重试").assertDoesNotExist()
        composeRule.onNodeWithText("查看远程设备").performClick()
        composeRule.runOnIdle {
            assertEquals(1, connections)
            status = DeviceStatus.Online
        }
        composeRule.onNodeWithText(failure).assertIsDisplayed()
        composeRule.onNodeWithContentDescription("刷新工具箱").assertIsEnabled()
    }

    @Test fun oldDesktopScenesAreHiddenAndOrdinarySkillsStillRequireInstallConfirmation() {
        fun ability(type: String, name: String) = RemoteToolboxAbility(
            slug = name, type = type, name = name, description = "description", version = "1",
            author = "", category = "", tags = emptyList(), installable = true, installed = false,
        )
        val skill = ability("skill", "Review skill")
        var installed: RemoteToolboxAbility? = null
        composeRule.setContent { Agent567Theme(ThemeMode.Dark) {
            ToolboxScreen("Toolbox", listOf(ability("scene", "Retired scene"), skill), "", false, null,
                {}, {}, { installed = it }, {}, {}, "Work computer")
        } }
        composeRule.onNodeWithText("Retired scene").assertDoesNotExist()
        composeRule.onNodeWithText(skill.name).assertIsDisplayed()
        composeRule.onNodeWithText("安装到电脑").performClick()
        composeRule.runOnIdle { assertEquals(null, installed) }
        composeRule.onNodeWithText("安装", useUnmergedTree = true).performClick()
        composeRule.runOnIdle { assertEquals(skill, installed) }
    }
}
