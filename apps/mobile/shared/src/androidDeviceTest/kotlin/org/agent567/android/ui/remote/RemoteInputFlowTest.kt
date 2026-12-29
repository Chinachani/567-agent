package org.agent567.android.ui.remote

import android.content.Context
import android.view.KeyEvent
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.size
import androidx.compose.material3.OutlinedTextField
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.agent567.android.domain.remote.RemoteViewTransform
import org.agent567.android.ui.i18n.Str
import org.junit.Rule
import org.junit.runner.RunWith
import kotlin.test.*

@RunWith(AndroidJUnit4::class)
@OptIn(ExperimentalTestApi::class)
class RemoteInputFlowTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private var enabled by mutableStateOf(true)
    private val texts = mutableListOf<String>()
    private val keys = mutableListOf<Pair<String, String>>()

    private fun showEditor() {
        rule.setContent {
            RemoteDirectTyping(texts::add, { code, action -> keys += code to action }, {}, enabled = enabled)
        }
        rule.waitUntil(8000) { rule.activity.currentFocus?.let { it.hasWindowFocus() && it.onCheckIsTextEditor() } == true }
    }

    private fun newConnection(): InputConnection =
        requireNotNull(rule.activity.currentFocus?.onCreateInputConnection(EditorInfo()))

    @Test fun customKeysSurviveReopeningAndResetRestoresTheSingleDefaultRow() {
        val preferences = rule.activity.getSharedPreferences("remote-controls", Context.MODE_PRIVATE)
        val previous = preferences.getString("shortcuts-v1", null)
        var open by mutableStateOf(true)
        try {
            preferences.edit().putString("shortcuts-v1", "save,obsolete,save,tab").apply()
            rule.setContent {
                if (open) RemoteKeyboardShortcuts({ code, action -> keys += code to action })
            }
            val save = rule.onNodeWithText(Str.remoteShortcutSave)
            save.assertIsDisplayed().performClick()
            rule.onNodeWithText("Esc").assertDoesNotExist()
            fun edit() {
                rule.onNodeWithContentDescription(Str.remoteKeyboardTools).performClick()
                rule.onNodeWithText(Str.remoteCustomizeShortcuts).performClick()
            }
            edit()
            rule.onNode(hasText("Esc") and hasAnyAncestor(isDialog())).performScrollTo().performClick()
            rule.onNodeWithText(Str.close).performClick()
            rule.runOnIdle { open = false }
            rule.waitForIdle()
            rule.runOnIdle { open = true }
            rule.onNodeWithText("Esc").performScrollTo().performClick()
            edit()
            rule.onNodeWithText(Str.remoteDefaultShortcuts).performClick()
            rule.onNodeWithText(Str.close).performClick()
            save.assertDoesNotExist()
            rule.onAllNodesWithText("Tab").assertCountEquals(1)
            rule.runOnIdle {
                assertEquals(
                    listOf("ControlLeft" to "down", "KeyS" to "down", "KeyS" to "up", "ControlLeft" to "up",
                        "Escape" to "down", "Escape" to "up"), keys,
                )
            }
        } finally {
            preferences.edit().putString("shortcuts-v1", previous).apply()
        }
    }

    @Test fun draftAndImeSurviveEditingShortcutsInsideTheFullscreenWindow() {
        editShortcutsWhileTyping(RemoteTyping.Draft)
        val field = rule.onNode(hasSetTextAction())
        field.assertIsFocused().performTextInput("草稿")
        field.assertTextContains("保留草稿")
    }

    @Test fun nativeImeReturnsAfterEditingShortcutsInsideTheFullscreenWindow() {
        editShortcutsWhileTyping(RemoteTyping.System)
        rule.onNodeWithContentDescription(Str.remoteHideKeyboard).assertIsDisplayed().performClick()
        rule.onNodeWithText("Tab").assertDoesNotExist()
    }

    @OptIn(ExperimentalLayoutApi::class)
    private fun editShortcutsWhileTyping(mode: RemoteTyping) {
        var editing by mutableStateOf(false)
        var typing by mutableStateOf<RemoteTyping?>(mode)
        var draft by mutableStateOf("")
        var imeVisible by mutableStateOf(false)
        rule.setContent {
            RemoteFullscreenDialog(onDismiss = { typing = null }) {
                val focus = remember { FocusRequester() }
                val visible = WindowInsets.isImeVisible
                SideEffect { imeVisible = visible }
                RemoteKeyboardLifecycle(typing, editing, focus) { typing = null }
                RemoteFullscreenLayout(
                    keyboardOpen = typing != null,
                    draftOpen = typing == RemoteTyping.Draft,
                    video = {}, toolbar = {}, keyboard = {},
                    controls = { grip ->
                        if (typing == RemoteTyping.System) RemoteDirectTyping(
                            texts::add, { code, action -> keys += code to action }, { typing = null },
                            onShortcutEditorOpenChange = { editing = it }, grip = grip,
                        ) else RemoteDraftControls(
                            grip, focus, draft, { draft = it }, { code, action -> keys += code to action },
                            enabled = true, textSupported = true, feedback = null,
                            onDismiss = { typing = null }, onSend = { texts += draft },
                            onShortcutEditorOpenChange = { editing = it },
                        ) { }
                    },
                )
            }
        }
        rule.waitUntil(8000) { imeVisible }
        if (mode == RemoteTyping.Draft) rule.onNode(hasSetTextAction()).assertIsFocused().performTextInput("保留")
        rule.onNodeWithContentDescription(Str.remoteKeyboardTools).performScrollTo().performClick()
        rule.onNodeWithText(Str.remoteCustomizeShortcuts).performScrollTo().performClick()
        rule.onNodeWithText(Str.close).assertIsDisplayed()
        rule.mainClock.advanceTimeBy(1000)
        rule.runOnIdle { assertTrue(editing); assertEquals(mode, typing) }
        rule.onNodeWithText(Str.close).performClick()
        rule.waitUntil(8000) { !editing && imeVisible }
        rule.onNodeWithText("Tab").performScrollTo().performClick()
        rule.mainClock.advanceTimeBy(1000)
        rule.runOnIdle {
            assertTrue(imeVisible)
            assertEquals(mode, typing)
            assertTrue(texts.isEmpty())
            assertEquals(listOf("Tab" to "down", "Tab" to "up"), keys)
        }
    }

    @Test fun narrowToolbarKeepsModeAndFitAvailableWithoutMovingTheRemoteViewport() {
        var zoomed by mutableStateOf(true)
        rule.setContent {
            RemoteFullscreenLayout(
                modifier = Modifier.size(280.dp, 148.dp),
                video = { Box(Modifier.size(280.dp, 148.dp).testTag("frame")) },
                keyboard = {}, controls = {},
                toolbar = { grip ->
                    RemoteFullscreenToolbar(
                        false, true, zoomed, "", "", {}, {}, { zoomed = false }, {},
                        inputEnabled = enabled, handleModifier = grip,
                    )
                },
            )
        }
        val initial = rule.onNodeWithTag("frame").getUnclippedBoundsInRoot()
        rule.onNodeWithContentDescription(Str.remoteExpandControls).performClick()
        rule.onNodeWithText(Str.remoteTouch).assertIsDisplayed()
        rule.onNodeWithContentDescription(Str.remoteFitScreen).assertIsDisplayed().assertWidthIsAtLeast(48.dp)
        rule.runOnIdle { enabled = false }
        rule.onNodeWithText(Str.viewOnly).assertIsDisplayed()
        rule.onNodeWithContentDescription(Str.remoteSystemKeyboard).assertDoesNotExist()
        rule.onNodeWithContentDescription(Str.remoteFitScreen).performClick()
        rule.runOnIdle { assertFalse(zoomed) }
        assertEquals(initial, rule.onNodeWithTag("frame").getUnclippedBoundsInRoot())
    }

    @Test fun directTypingKeepsOneKeyRowAndReleasesModifiersWhenToolsClose() {
        rule.setContent {
            Box(Modifier.size(300.dp, 112.dp)) {
                RemoteDirectTyping(texts::add, { code, action -> keys += code to action }, {})
            }
        }
        val tab = rule.onNodeWithText("Tab")
        val tools = rule.onNodeWithContentDescription(Str.remoteKeyboardTools)
        val tabBounds = tab.assertIsDisplayed().getUnclippedBoundsInRoot()
        val toolsBounds = tools.assertIsDisplayed().getUnclippedBoundsInRoot()
        assertTrue(tabBounds.top < toolsBounds.bottom && tabBounds.bottom > toolsBounds.top)
        tools.performClick()
        rule.onAllNodesWithText("Tab").assertCountEquals(1)
        rule.onNodeWithText("Ctrl").performScrollTo().performClick()
        tab.performScrollTo().performClick()
        tools.performClick()
        rule.onNodeWithText("Ctrl").assertDoesNotExist()
        rule.onNodeWithContentDescription(Str.remoteHideKeyboard).assertIsDisplayed()
        rule.runOnIdle {
            assertEquals(listOf("ControlLeft" to "down", "Tab" to "down", "Tab" to "up", "ControlLeft" to "up"), keys)
        }
    }

    @Test fun finishingEnglishWithoutSubtypeOrCommitDeliversTheWordBeforeSpace() {
        showEditor()
        rule.runOnIdle {
            val editor = newConnection()
            editor.setComposingText("hel", 1)
            editor.setComposingText("hello", 1)
            editor.commitText(" ", 1)
            assertEquals(listOf("hello"), texts)
            assertEquals(listOf("Space" to "down", "Space" to "up"), keys)
            editor.setComposingText("world", 1)
            editor.finishComposingText()
        }
        rule.waitUntil(2000) { texts.size == 2 }
        rule.runOnIdle { assertEquals(listOf("hello", "world"), texts) }
    }

    @Test fun directEnglishForwardsCompositionEditsAndIgnoresDuplicateCommits() {
        showEditor()
        rule.onNodeWithText("ABC").performClick()
        rule.runOnIdle {
            val editor = newConnection()
            editor.setComposingText("a", 1)
            assertEquals(listOf("KeyA" to "down", "KeyA" to "up"), keys)
            editor.setComposingText("ab", 1)
            editor.setComposingText("ac", 1)
            editor.finishComposingText()
            editor.commitText("ac", 1)
            editor.commitText(" ", 1)
            editor.commitText("X7", 1)
            assertEquals(listOf("KeyA", "KeyB", "Backspace", "KeyC", "Space", "ShiftLeft", "KeyX", "Digit7"),
                keys.filter { it.second == "down" }.map { it.first })
            assertTrue(texts.isEmpty())
        }
    }

    @Test fun directEnglishStartsANewWordAfterAnEditorAction() {
        showEditor()
        rule.onNodeWithText("ABC").performClick()
        rule.runOnIdle {
            val editor = newConnection()
            editor.setComposingText("a", 1)
            editor.performEditorAction(EditorInfo.IME_ACTION_DONE)
            editor.setComposingText("b", 1)
            editor.commitText("b", 1)
            assertEquals(listOf("KeyA", "Enter", "KeyB"), keys.filter { it.second == "down" }.map { it.first })
        }
    }

    @Test fun cancelledAndClosedPreeditsCannotLeakIntoANewConnection() {
        showEditor()
        rule.runOnIdle {
            val old = newConnection()
            old.setComposingText("ni", 1)
            old.finishComposingText()
            old.setComposingText("", 1)
            old.setComposingText("old", 1)
            old.finishComposingText()
            old.closeConnection()
            val editor = newConnection()
            editor.setComposingText("new", 1)
            editor.finishComposingText()
        }
        rule.waitUntil(2000) { "new" in texts }
        rule.runOnIdle { assertEquals(listOf("new"), texts) }
    }

    @Test fun explicitCandidateAfterFinishWinsAcrossBatches() {
        showEditor()
        rule.runOnIdle {
            val editor = newConnection()
            editor.setComposingText("nihao", 1)
            editor.finishComposingText()
            editor.commitText("你好", 1)
            editor.setComposingText("hello", 1)
            editor.finishComposingText()
            editor.commitText("hello ", 1)
            assertEquals(listOf("你好", "hello "), texts)
        }
    }

    @Test fun englishCommitsAndMultipleCharactersAreDeliveredExactlyOnce() {
        showEditor()
        rule.runOnIdle {
            val editor = newConnection()
            editor.commitText("a", 1)
            editor.setComposingText("he", 1)
            editor.commitText("Hello", 1)
            editor.finishComposingText()
            assertTrue(editor.sendKeyEvent(KeyEvent(1L, "ABC123", -1, 0)))
            assertEquals(listOf("a", "Hello", "ABC123"), texts)
            assertTrue(keys.isEmpty())
        }
    }

    @Test fun finishingPreeditNeverTypesPinyinOrDuplicatesAnExplicitCandidate() {
        showEditor()
        rule.runOnIdle {
            val editor = newConnection()
            editor.beginBatchEdit()
            editor.setComposingText("ni", 1)
            editor.setComposingText("nihao", 1)
            editor.finishComposingText()
            assertTrue(texts.isEmpty())
            editor.commitText("你好", 1)
            editor.endBatchEdit()
            editor.setComposingText("好", 1)
            editor.finishComposingText()
            editor.commitText("好", 1)
            editor.finishComposingText()
            editor.commitText("好", 1)
            assertEquals(listOf("你好", "好", "好"), texts)
            assertTrue(keys.isEmpty())
        }
    }

    @Test fun composingDeleteAndEnterStayLocalThenRemoteEditingResumes() {
        showEditor()
        rule.runOnIdle {
            val editor = newConnection()
            fun press(code: Int) {
                editor.sendKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, code))
                editor.sendKeyEvent(KeyEvent(KeyEvent.ACTION_UP, code))
            }
            editor.setComposingText("ni🙂", 1)
            press(KeyEvent.KEYCODE_DEL)
            assertTrue(editor.getTextBeforeCursor(10, 0).toString().endsWith("ni"))
            press(KeyEvent.KEYCODE_ENTER)
            editor.performEditorAction(EditorInfo.IME_ACTION_DONE)
            assertTrue(texts.isEmpty())
            assertTrue(keys.isEmpty())
            editor.commitText("你", 1)
            editor.performEditorAction(EditorInfo.IME_ACTION_DONE)
            editor.deleteSurroundingTextInCodePoints(1, 0)
            assertEquals(listOf("你"), texts)
            assertEquals(listOf("Enter" to "down", "Enter" to "up", "Backspace" to "down", "Backspace" to "up"), keys)
        }
    }

    @androidx.test.filters.SdkSuppress(minSdkVersion = 34)
    @Test fun replacingAPartialCandidateSendsOnlyTheReplacement() {
        showEditor()
        rule.runOnIdle {
            val editor = newConnection()
            editor.setComposingText("zhongwen", 1)
            assertTrue(editor.replaceText(1, 6, "中", 1, null))
            editor.setComposingText("wen", 1)
            editor.commitText("文", 1)
            editor.finishComposingText()
            assertEquals(listOf("中", "文"), texts)
            assertTrue(keys.isEmpty())
        }
    }

    @Test fun replacingAndDisablingTheEditorReleasesKeysAndInvalidatesOldCallbacks() {
        showEditor()
        val second = rule.runOnIdle {
            val first = newConnection()
            first.sendKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_CTRL_LEFT))
            first.setComposingText("pin", 1)
            val next = newConnection()
            first.closeConnection()
            assertFalse(first.commitText("拼", 1))
            assertTrue(next.commitText("新", 1))
            next.sendKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_SHIFT_LEFT))
            enabled = false
            next
        }
        rule.onNodeWithText("Tab").assertIsNotEnabled()
        rule.runOnIdle {
            assertFalse(second.commitText("旧", 1))
            assertFalse(second.deleteSurroundingText(1, 0))
            assertEquals(listOf("新"), texts)
            assertEquals(
                listOf("ControlLeft" to "down", "ControlLeft" to "up", "ShiftLeft" to "down", "ShiftLeft" to "up"),
                keys,
            )
        }
    }

    @Test fun smallWheelStepsScrollAtThePointerAndLosingFocusReleasesTheChord() {
        val events = mutableListOf<String>()
        rule.setContent {
            Column {
                RemoteTouchLayer(
                    200, 120, RemoteViewTransform(), {},
                    { type, _, _, _ -> events += type },
                    { _, dy -> events += "scroll ${kotlin.math.abs(dy)}" },
                    { code, down -> events += "$code $down" },
                    Modifier.size(200.dp, 120.dp).testTag("canvas"),
                    inputEnabled = enabled,
                )
                OutlinedTextField("", {}, Modifier.testTag("local"))
            }
        }
        val canvas = rule.onNodeWithTag("canvas")
        canvas.performMouseInput { moveTo(center) }
        rule.runOnIdle { events.clear() }
        canvas.performMouseInput { repeat(4) { scroll(1f / 160) } }
        rule.runOnIdle { assertEquals(listOf("pointer.move", "scroll 1.0"), events) }
        canvas.performTouchInput { click() }
        rule.runOnIdle { events.clear() }
        canvas.performKeyInput { keyDown(Key.CtrlLeft); keyDown(Key.C) }
        rule.onNodeWithTag("local").performClick()
        rule.runOnIdle {
            assertEquals(listOf("113 true", "31 true", "31 false", "113 false"), events)
            events.clear()
            enabled = false
        }
        canvas.performKeyInput { keyUp(Key.C); keyUp(Key.CtrlLeft) }
        canvas.performMouseInput { moveTo(center); scroll(1f) }
        canvas.performTouchInput { click() }
        rule.runOnIdle { assertTrue(events.isEmpty()) }
    }

    @Test fun narrowDraftKeepsTypingToolsSendAndDismissReachable() {
        var draft by mutableStateOf("")
        var dismissed = false
        rule.setContent {
            Box(Modifier.size(240.dp, 144.dp)) {
                RemoteDraftControls(
                    grip = Modifier,
                    focusRequester = remember { FocusRequester() },
                    text = draft,
                    onTextChange = { draft = it },
                    onKey = { code, action -> keys += code to action },
                    enabled = enabled,
                    textSupported = true,
                    feedback = null,
                    onDismiss = { dismissed = true },
                    onSend = { texts += draft; draft = "" },
                ) { }
            }
        }
        val send = rule.onNodeWithContentDescription(Str.send)
        send.assertIsDisplayed().assertIsNotEnabled()
        rule.onNodeWithText("Tab").performScrollTo().performClick()
        rule.onNodeWithContentDescription(Str.remoteKeyboardTools).performClick()
        rule.onNodeWithText(Str.remoteCustomizeShortcuts).performScrollTo().assertIsDisplayed()
        val field = rule.onNode(hasSetTextAction())
        field.assertWidthIsAtLeast(120.dp).performTextInput("草稿")
        send.assertIsDisplayed().assertIsEnabled()
        rule.runOnIdle { enabled = false }
        send.assertIsNotEnabled()
        rule.runOnIdle { enabled = true }
        send.performClick()
        send.assertIsNotEnabled()
        rule.onNodeWithContentDescription(Str.collapse).assertIsDisplayed().performClick()
        rule.runOnIdle {
            assertEquals(listOf("草稿"), texts)
            assertEquals(listOf("Tab" to "down", "Tab" to "up"), keys)
            assertTrue(dismissed)
        }
    }

    @Test fun hidingFloatingMouseDuringADragReleasesExactlyOnceWithoutClicking() {
        var visible by mutableStateOf(true)
        val inputs = mutableListOf<String>()
        rule.setContent {
            if (visible) RemoteFloatingMouse(Modifier, { inputs += "click" }, { button ->
                inputs += "down:$button"
                val release: () -> Unit = { inputs += "up:$button" }
                release
            }) {}
        }
        rule.onNodeWithContentDescription(Str.remoteLeftButton).performTouchInput { down(center) }
        rule.mainClock.advanceTimeBy(900)
        rule.runOnIdle {
            assertEquals(listOf("down:left"), inputs)
            visible = false
        }
        rule.onRoot().performTouchInput { cancel() }
        rule.runOnIdle { assertEquals(listOf("down:left", "up:left"), inputs) }
    }

    @Test fun floatingWheelTapsOnceAndStopsRepeatingAfterCancellation() {
        val scrolls = mutableListOf<Float>()
        val buttons = mutableListOf<String>()
        rule.setContent {
            Box(Modifier.size(152.dp, 104.dp)) {
                RemoteFloatingMouse(Modifier, { buttons += it }, { null }) { scrolls += it }
            }
        }
        rule.onNodeWithContentDescription(Str.remoteFloatingMouse).performClick()
        rule.onNodeWithContentDescription(Str.remoteScrollUp).assertWidthIsAtLeast(48.dp).performClick()
        rule.onNodeWithContentDescription(Str.remoteRightButton).assertIsDisplayed().performClick()
        val scrollDown = rule.onNodeWithContentDescription(Str.remoteScrollDown)
        scrollDown.assertHeightIsAtLeast(48.dp).performTouchInput { down(center) }
        rule.mainClock.advanceTimeBy(900)
        scrollDown.performTouchInput { cancel() }
        val afterCancel = rule.runOnIdle { scrolls.toList() }
        rule.mainClock.advanceTimeBy(350)
        rule.onNodeWithContentDescription(Str.collapse).performClick()
        rule.onNodeWithContentDescription(Str.remoteScrollDown).assertDoesNotExist()
        rule.runOnIdle {
            assertEquals(listOf("right"), buttons)
            assertEquals(-40f, afterCancel.first())
            assertTrue(afterCancel.size >= 3 && afterCancel.drop(1).all { it == 40f })
            assertEquals(afterCancel, scrolls)
        }
    }

    @Test fun movingFocusBetweenShortcutButtonsDoesNotTurnAKeyReleaseIntoAClick() {
        rule.setContent { RemoteKeyboardShortcuts({ code, action -> keys += code to action }) }
        val escape = rule.onNodeWithText("Esc")
        val tab = rule.onNodeWithText("Tab")
        escape.performSemanticsAction(SemanticsActions.RequestFocus)
        escape.assertIsFocused().performKeyInput { keyDown(Key.Enter) }
        tab.performSemanticsAction(SemanticsActions.RequestFocus)
        tab.assertIsFocused().performKeyInput { keyUp(Key.Enter) }
        rule.runOnIdle { assertTrue(keys.isEmpty()) }
        tab.performKeyInput { keyDown(Key.Enter); keyUp(Key.Enter) }
        rule.runOnIdle { assertEquals(listOf("Tab" to "down", "Tab" to "up"), keys) }
    }
}
