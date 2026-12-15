package org.agent567.android.ui.remote

import android.content.Context
import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.agent567.android.ui.i18n.Str
import org.junit.After
import org.junit.Rule
import org.junit.runner.RunWith
import java.util.UUID
import kotlin.test.Test

@RunWith(AndroidJUnit4::class)
class RemoteTouchPreferenceTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private val storeName = "remote-controls-test-${UUID.randomUUID()}"
    private var device by mutableStateOf<String?>("office")
    private var relativeOnly by mutableStateOf(false)
    private var inputEnabled by mutableStateOf(true)

    @After fun removeTestPreferences() {
        rule.activity.deleteSharedPreferences(storeName)
    }

    private fun showToolbar(): StateRestorationTester {
        val preferences = rule.activity.getSharedPreferences(storeName, Context.MODE_PRIVATE)
        val restoration = StateRestorationTester(rule)
        restoration.setContent {
            device?.let { id ->
                val mode = rememberRemoteTouchPreference(preferences, id)
                RemoteFullscreenToolbar(
                    relativePointer = relativeOnly,
                    directTouch = mode.directTouch,
                    canReset = false,
                    stats = "",
                    details = "",
                    onExit = {},
                    onDirectTouch = mode::select,
                    onReset = {},
                    onKeyboard = {},
                    inputEnabled = inputEnabled,
                )
            }
        }
        expand()
        return restoration
    }

    private fun expand() {
        rule.onNodeWithContentDescription(Str.remoteExpandControls).performClick()
    }

    private fun choose(current: String, next: String) {
        rule.onNodeWithText(current).performScrollTo().performClick()
        rule.onNode(hasText(next) and hasAnyAncestor(isDialog())).performScrollTo().performClick()
        rule.onNodeWithText(next).performScrollTo().assertIsDisplayed()
    }

    private fun reopen() {
        rule.runOnIdle { device = null }
        rule.waitForIdle()
        rule.runOnIdle { device = "office" }
        expand()
    }

    @Test fun modeSurvivesStateRestorationReopeningAndSwitchingBetweenDesktops() {
        val restoration = showToolbar()
        choose(Str.remoteTouch, Str.remoteTrackpad)
        restoration.emulateSavedInstanceStateRestore()
        rule.onNodeWithText(Str.remoteTrackpad).performScrollTo().assertIsDisplayed()
        reopen()
        rule.onNodeWithText(Str.remoteTrackpad).performScrollTo().assertIsDisplayed()

        rule.runOnIdle { device = "home" }
        rule.onNodeWithText(Str.remoteTouch).performScrollTo().assertIsDisplayed()
        rule.runOnIdle { device = "office" }
        choose(Str.remoteTrackpad, Str.remoteTouch)
        reopen()
        rule.onNodeWithText(Str.remoteTouch).performScrollTo().assertIsDisplayed()
    }

    @Test fun forcedTrackpadAndLostInputDoNotOverwriteAnExplicitTabletChoice() {
        showToolbar()
        choose(Str.remoteTouch, Str.remoteTrackpad)
        choose(Str.remoteTrackpad, Str.remoteTouch)
        rule.runOnIdle { relativeOnly = true }
        rule.onNodeWithText(Str.remoteTrackpad).performScrollTo().performClick()
        rule.onNode(hasText(Str.remoteTouch) and hasAnyAncestor(isDialog())).assertIsNotEnabled()
        rule.onNode(hasText(Str.remoteTrackpad) and hasAnyAncestor(isDialog())).assertIsSelected().performClick()
        rule.runOnIdle { inputEnabled = false }
        rule.onNodeWithText(Str.viewOnly).performScrollTo().assertIsDisplayed()
        rule.onNodeWithText(Str.remoteTrackpad).assertDoesNotExist()
        rule.runOnIdle { inputEnabled = true }
        reopen()
        rule.onNodeWithText(Str.remoteTrackpad).performScrollTo().assertIsDisplayed()
        rule.runOnIdle { relativeOnly = false }
        rule.onNodeWithText(Str.remoteTouch).performScrollTo().assertIsDisplayed()
    }
}
