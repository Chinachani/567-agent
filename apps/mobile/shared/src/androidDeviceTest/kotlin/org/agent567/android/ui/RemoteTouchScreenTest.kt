package org.agent567.android.ui

import android.content.pm.ActivityInfo
import android.content.res.Configuration
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import org.agent567.android.ui.i18n.Str
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.agent567.android.domain.remote.RemotePointerPosition
import org.agent567.android.domain.remote.RemoteViewTransform
import org.agent567.android.ui.remote.RemoteFullscreenOrientation
import org.agent567.android.ui.remote.RemoteTouchLayer
import org.agent567.android.ui.remote.RemoteFullscreenToolbar
import org.agent567.android.ui.remote.RemoteKeyboardShortcuts
import org.junit.Rule
import org.junit.runner.RunWith
import kotlin.test.*

@RunWith(AndroidJUnit4::class)
class RemoteTouchScreenTest {
    @get:Rule val composeRule = createAndroidComposeRule<ComponentActivity>()
    private data class Input(val type: String, val position: RemotePointerPosition, val button: String?, val action: String?)
    private val inputs = mutableListOf<Input>()
    private val scrolls = mutableListOf<Pair<Float, Float>>()
    private val relativeMoves = mutableListOf<Pair<Float, Float>>()
    private var transform by mutableStateOf(RemoteViewTransform())

    private fun showControls(relative: Boolean = false, swipeToScroll: Boolean = true) {
        composeRule.setContent {
            RemoteTouchLayer(1920, 1080, transform, { transform = it },
                { t, p, b, a -> inputs += Input(t, p, b, a) }, { x, y -> scrolls += x to y }, { _, _ -> },
                Modifier.size(300.dp, 200.dp).testTag("remote"), trackpadMode = relative,
                onRelativePointer = { x, y -> relativeMoves += x to y }, swipeToScroll = swipeToScroll)
        }
    }

    @Test fun waylandTouchpadMovesWithoutHoldingAButtonAndHoldThenSlideDrags() {
        showControls(relative = true)
        composeRule.onNodeWithTag("remote").performTouchInput { swipe(Offset(centerX - 40, centerY), Offset(centerX + 40, centerY), 200) }
        composeRule.runOnIdle { assertTrue(relativeMoves.any { it.first > 0 }); assertTrue(inputs.isEmpty()); relativeMoves.clear() }
        composeRule.onNodeWithTag("remote").performTouchInput { down(center); advanceEventTime(800); moveTo(Offset(centerX + 60, centerY)); up() }
        composeRule.runOnIdle { assertEquals(listOf("down", "up"), inputs.map { it.action }); assertTrue(relativeMoves.isNotEmpty()) }
    }

    @Test fun fullscreenControlsStartCollapsedAndExposeHelpAndExitOnDemand() {
        var exited = false
        composeRule.setContent {
            RemoteFullscreenToolbar(true, false, true, "5 ms", "1920×1080", { exited = true }, {}, {}, {})
        }
        composeRule.onNodeWithText("退出全屏").assertDoesNotExist()
        composeRule.onNodeWithContentDescription(Str.remoteExpandControls).performClick()
        composeRule.onNodeWithText("触控板").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithContentDescription(Str.remoteMoreControls).performClick()
        composeRule.onNodeWithText(Str.remoteHelp).performClick()
        composeRule.onNodeWithText("知道了").performClick()
        composeRule.onNodeWithContentDescription(Str.collapse).performClick()
        composeRule.onNodeWithText("退出全屏").assertDoesNotExist()
        composeRule.onNodeWithContentDescription(Str.remoteExpandControls).performClick()
        composeRule.onNodeWithContentDescription(Str.remoteMoreControls).performClick()
        composeRule.onNodeWithText("退出全屏").performClick()
        composeRule.runOnIdle { assertTrue(exited) }
    }

    @Test fun fullscreenToolbarProvidesExplicitLeftAndRightMouseButtons() {
        val buttons = mutableListOf<String>()
        composeRule.setContent {
            RemoteFullscreenToolbar(false, true, false, "5 ms", "", {}, {}, {}, {}, onMouseButton = { buttons += it })
        }
        composeRule.onNodeWithContentDescription(Str.remoteExpandControls).performClick()
        composeRule.onNodeWithText(Str.remoteLeftButton).performClick()
        composeRule.onNodeWithText(Str.remoteRightButton).performClick()
        composeRule.runOnIdle { assertEquals(listOf("left", "right"), buttons) }
    }

    @Test fun userSwitchesFromTrackpadToTabletAndTapsTheContentPosition() {
        var direct by mutableStateOf(false)
        composeRule.setContent {
            androidx.compose.foundation.layout.Column {
                RemoteFullscreenToolbar(false, direct, false, "5 ms", "", {}, { direct = it }, {}, {})
                RemoteTouchLayer(1920, 1080, transform, { transform = it },
                    { type, position, button, action -> inputs += Input(type, position, button, action) },
                    { x, y -> scrolls += x to y }, { _, _ -> }, Modifier.size(400.dp, 300.dp).testTag("tablet"),
                    trackpadMode = !direct, onRelativePointer = { x, y -> relativeMoves += x to y })
            }
        }
        composeRule.onNodeWithContentDescription(Str.remoteExpandControls).performClick()
        composeRule.onNodeWithText(Str.remoteTrackpad).performScrollTo().performClick()
        composeRule.onNode(hasText(Str.remoteTouch) and hasAnyAncestor(isDialog()))
            .assertIsDisplayed().assertIsNotSelected().assertIsEnabled().performClick()
        composeRule.onNodeWithTag("tablet").performTouchInput { click(Offset(width * .75f, centerY)) }
        composeRule.runOnIdle {
            assertTrue(direct)
            assertEquals(listOf("down", "up"), inputs.map { it.action })
            assertTrue(inputs.first().position.x in .74f.. .76f)
            assertTrue(relativeMoves.isEmpty())
        }
    }

    @Test fun keyboardShortcutsSendOrderedPressAndReleaseEvents() {
        val keys = mutableListOf<Pair<String, String>>()
		composeRule.setContent { RemoteKeyboardShortcuts(onKey = { key, action -> keys += key to action }) }
        composeRule.onNodeWithText("Tab").performClick()
        composeRule.onNodeWithContentDescription(Str.remoteShortcutPaste).performScrollTo().performClick()
        composeRule.runOnIdle {
            assertEquals(listOf("Tab" to "down", "Tab" to "up", "ControlLeft" to "down", "KeyV" to "down", "KeyV" to "up", "ControlLeft" to "up"), keys)
        }
    }

    @Test fun primaryKeyboardKeysStayVisibleWithoutOpeningTheToolsPanel() {
        val keys = mutableListOf<Pair<String, String>>()
        composeRule.setContent { RemoteKeyboardShortcuts(onKey = { key, action -> keys += key to action }) }

        composeRule.onNodeWithText("Tab").performClick()
        composeRule.onNodeWithText("Enter").performClick()
        composeRule.runOnIdle {
            assertEquals(
                listOf(
                    "Tab" to "down",
                    "Tab" to "up",
                    "Enter" to "down",
                    "Enter" to "up",
                ),
                keys,
            )
        }
    }

    @androidx.test.filters.SdkSuppress(minSdkVersion = 30)
    @Test fun nativeEditorCommitsCompositionOnceAndForwardsBackspace() {
        val texts = mutableListOf<String>()
        val keys = mutableListOf<Pair<String, String>>()
        var open by mutableStateOf(true)
        composeRule.setContent {
            if (open) org.agent567.android.ui.remote.RemoteDirectTyping({ texts.add(it) }, { k, a -> keys += k to a }, { open = false })
        }
        composeRule.waitUntil(8000) { composeRule.activity.currentFocus?.onCheckIsTextEditor() == true }
        composeRule.waitUntil(8000) {
            composeRule.activity.window.decorView.rootWindowInsets?.isVisible(android.view.WindowInsets.Type.ime()) == true
        }
        val connection = composeRule.runOnIdle {
            val view = requireNotNull(composeRule.activity.currentFocus)
            val connection = requireNotNull(view.onCreateInputConnection(android.view.inputmethod.EditorInfo()))
            connection.setComposingText("zhong", 1)
            assertTrue(texts.isEmpty())
            assertTrue(connection.commitText("中", 1))
            connection.finishComposingText()
            assertTrue(connection.deleteSurroundingText(1, 0))
            assertEquals(listOf("中"), texts)
            assertEquals(listOf("Backspace" to "down", "Backspace" to "up"), keys)
            connection
        }
        composeRule.onNodeWithContentDescription(Str.remoteHideKeyboard).performClick()
        composeRule.runOnIdle { assertFalse(connection.commitText("stale", 1)); assertEquals(listOf("中"), texts) }
    }

    @Test fun holdingPasteReleasesItsChordWithoutAnotherTap() {
        val keys = mutableListOf<Pair<String, String>>()
        composeRule.setContent { RemoteKeyboardShortcuts(onKey = { code, action -> keys += code to action }) }
        composeRule.onNodeWithContentDescription(Str.remoteShortcutPaste).performScrollTo().performTouchInput { longClick() }
        composeRule.runOnIdle {
            assertEquals(listOf("ControlLeft" to "down", "KeyV" to "down", "KeyV" to "up", "ControlLeft" to "up"), keys)
        }
    }

    @Test fun tabletSwipeScrollsAtContactAndHoldingFirstStillDrags() {
        showControls()
        composeRule.onNodeWithTag("remote").performTouchInput {
            down(Offset(width * .75f, centerY))
            moveTo(Offset(width * .75f, centerY - 60))
            advanceEventTime(800)
            moveTo(Offset(width * .75f, centerY - 90))
            up()
        }
        composeRule.runOnIdle {
            assertEquals("pointer.move", inputs.single().type)
            assertTrue(inputs.single().position.x in .74f.. .76f)
            assertTrue(scrolls.isNotEmpty() && scrolls.all { it.second > 0f })
            inputs.clear()
            scrolls.clear()
        }
        composeRule.onNodeWithTag("remote").performTouchInput {
            down(center); advanceEventTime(800); moveTo(Offset(centerX + 50, centerY)); up()
        }
        composeRule.runOnIdle {
            assertEquals(listOf("down", null, "up"), inputs.map { it.action })
            assertTrue(inputs.last().position.x > inputs.first().position.x)
            assertTrue(scrolls.isEmpty())
        }
    }

    @Test fun aTapAndADragSendDistinctCompleteMouseGestures() {
        showControls(swipeToScroll = false)
        composeRule.onNodeWithTag("remote").performTouchInput { click(center) }
        composeRule.runOnIdle { assertEquals(listOf("down", "up"), inputs.map { it.action }); inputs.clear() }
        composeRule.onNodeWithTag("remote").performTouchInput { swipe(Offset(centerX - 60, centerY), Offset(centerX + 60, centerY)) }
        composeRule.runOnIdle {
            assertEquals("down", inputs.first().action)
            assertEquals("up", inputs.last().action)
            assertTrue(inputs.any { it.type == "pointer.move" })
            assertTrue(inputs.last().position.x > inputs.first().position.x)
        }
    }

    @Test fun pinchAndPanNeverSendRemoteClicksAndNextTapUsesZoomedCoordinates() {
        showControls()
        composeRule.onNodeWithTag("remote").performTouchInput {
            down(0, Offset(centerX - 40, centerY)); down(1, Offset(centerX + 40, centerY))
            moveTo(0, Offset(centerX - 80, centerY)); moveTo(1, Offset(centerX + 80, centerY))
            up(0); moveTo(1, Offset(centerX + 90, centerY)); up(1)
        }
        composeRule.runOnIdle { assertTrue(transform.scale > 1f); assertTrue(inputs.isEmpty()); assertTrue(scrolls.isEmpty()) }
        composeRule.onNodeWithTag("remote").performTouchInput { click(center) }
        composeRule.runOnIdle { assertEquals(2, inputs.size); assertTrue(inputs.first().position.x in 0f..1f) }
    }

    @Test fun cancelledDragReleasesTheMouseAndBlackMarginsIgnoreTaps() {
        showControls(swipeToScroll = false)
        composeRule.onNodeWithTag("remote").performTouchInput { click(Offset(centerX, 1f)) }
        composeRule.runOnIdle { assertTrue(inputs.isEmpty()) }
        composeRule.onNodeWithTag("remote").performTouchInput {
            down(center); moveTo(Offset(centerX + 80, centerY)); cancel()
        }
        composeRule.runOnIdle { assertEquals("down", inputs.first().action); assertEquals("up", inputs.last().action) }
    }

    @Test fun addingASecondFingerReleasesAnExistingDragWithoutAnotherClick() {
        showControls(swipeToScroll = false)
        composeRule.onNodeWithTag("remote").performTouchInput {
            down(0, center); moveTo(0, Offset(centerX + 50, centerY))
            down(1, Offset(centerX - 50, centerY)); moveTo(1, Offset(centerX - 80, centerY))
            up(1); moveTo(0, Offset(centerX + 90, centerY)); up(0)
        }
        composeRule.runOnIdle { assertEquals(listOf("down", "up"), inputs.filter { it.type == "pointer.button" }.map { it.action }) }
    }

    @Test fun twoFingerSlideScrollsWithoutClicksAndLiftingOneFingerCannotClick() {
        showControls()
        composeRule.onNodeWithTag("remote").performTouchInput {
            down(0, Offset(centerX - 30, centerY + 30)); down(1, Offset(centerX + 30, centerY + 30))
            updatePointerTo(0, Offset(centerX - 30, centerY - 40))
            updatePointerTo(1, Offset(centerX + 30, centerY - 40))
            move()
            up(1); moveTo(0, Offset(centerX - 30, centerY - 60)); up(0)
        }
        composeRule.runOnIdle { assertTrue(scrolls.any { it.second > 0 }); assertTrue(inputs.none { it.type == "pointer.button" }); assertEquals(RemoteViewTransform(), transform) }
        composeRule.onNodeWithTag("remote").performTouchInput { click(center) }
        composeRule.runOnIdle { assertEquals(listOf("down", "up"), inputs.filter { it.type == "pointer.button" }.map { it.action }) }
    }

    @Test fun relativeOnlyHostExplainsWhyDirectTouchIsUnavailable() {
        composeRule.setContent { RemoteFullscreenToolbar(true, false, false, "5 ms", "", {}, {}, {}, {}) }
        composeRule.onNodeWithContentDescription(Str.remoteExpandControls).performClick()
        composeRule.onNodeWithText(Str.remoteTrackpad).performScrollTo().performClick()
        composeRule.onNodeWithText(Str.remoteDirectUnavailable).assertIsDisplayed()
        composeRule.onNode(hasText(Str.remoteTouch) and hasAnyAncestor(isDialog()))
            .performScrollTo().assertIsDisplayed().assertIsNotEnabled()
    }

    @Test fun threeFingerPanMovesOnlyTheZoomedView() {
        transform = RemoteViewTransform(scale = 2f)
        showControls()
        composeRule.onNodeWithTag("remote").performTouchInput {
            down(0, Offset(centerX - 40, centerY)); down(1, Offset(centerX, centerY)); down(2, Offset(centerX + 40, centerY))
            updatePointerTo(0, Offset(centerX - 10, centerY + 20))
            updatePointerTo(1, Offset(centerX + 30, centerY + 20))
            updatePointerTo(2, Offset(centerX + 70, centerY + 20)); move()
            up(2); up(1); up(0)
        }
        composeRule.runOnIdle { assertTrue(transform.panX > 0); assertTrue(inputs.isEmpty()); assertTrue(scrolls.isEmpty()) }
    }

    @Test fun absoluteHostOffersDirectTouchAsAnExplicitChoice() {
        var direct by mutableStateOf(false)
        var scroll by mutableStateOf(true)
        composeRule.setContent { RemoteFullscreenToolbar(false, direct, false, "5 ms", "", {}, { direct = it }, {}, {},
            swipeToScroll = scroll, onSwipeToScroll = { scroll = it }) }
        composeRule.onNodeWithContentDescription(Str.remoteExpandControls).performClick()
        composeRule.onNodeWithText(Str.remoteTrackpad).performScrollTo().performClick()
        composeRule.onNode(hasText(Str.remoteTouch) and hasAnyAncestor(isDialog())).assertIsDisplayed().performClick()
        composeRule.onNodeWithText(Str.remoteTouch).assertIsDisplayed()
        composeRule.onNodeWithText(Str.remoteTouch).performClick()
        composeRule.onNode(hasText(Str.remoteTouch) and hasAnyAncestor(isDialog())).assertIsSelected()
        composeRule.onNodeWithText(Str.remoteSwipeScroll).performScrollTo().assertIsOn().performClick()
        composeRule.onNodeWithText(Str.remoteSwipeDragHint).assertExists()
        composeRule.runOnIdle { assertTrue(direct); assertFalse(scroll) }
    }

    @Test fun aLongPressOffersTheRemoteRightButton() {
        showControls()
        composeRule.onNodeWithTag("remote").performTouchInput { down(center); advanceEventTime(800); up() }
        composeRule.runOnIdle { assertEquals(listOf("right", "right"), inputs.map { it.button }); assertEquals(listOf("down", "up"), inputs.map { it.action }) }
    }

    @Test fun fullscreenRequestsLandscapeAndRestoresThePreviousOrientation() {
        val previous = composeRule.activity.requestedOrientation
        var fullscreen by mutableStateOf(false)
        composeRule.setContent {
            if (fullscreen) RemoteFullscreenOrientation()
            Button(onClick = { fullscreen = !fullscreen }) { Text(if (fullscreen) "Leave" else "Enter") }
        }
        composeRule.onNodeWithText("Enter").performClick()
        composeRule.waitUntil(10_000) { composeRule.activity.resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE }
        composeRule.runOnIdle { assertEquals(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE, composeRule.activity.requestedOrientation) }
        composeRule.onNodeWithText("Leave").performClick()
        composeRule.runOnIdle { assertEquals(previous, composeRule.activity.requestedOrientation) }
    }
}
