package org.agent567.android.ui.remote

import android.content.Context
import android.graphics.Rect
import android.text.Editable
import android.text.InputType
import android.text.Selection
import android.view.KeyEvent
import android.view.View
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputMethodManager
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.DragHandle
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import org.agent567.android.ui.i18n.Str
import kotlinx.coroutines.delay

internal enum class RemoteTyping { System, Draft }

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun RemoteKeyboardLifecycle(
    typing: RemoteTyping?,
    editingShortcuts: Boolean,
    draftFocus: FocusRequester,
    onDismiss: () -> Unit,
) {
    val keyboard = LocalSoftwareKeyboardController.current
    val visible = WindowInsets.isImeVisible
    val focused = LocalWindowInfo.current.isWindowFocused
    val dismiss by rememberUpdatedState(onDismiss)
    var seenIme by remember(typing, editingShortcuts) { mutableStateOf(false) }
    LaunchedEffect(typing, editingShortcuts, focused) {
        if (editingShortcuts || !focused) return@LaunchedEffect
        if (typing == null) {
            keyboard?.hide()
        } else if (typing == RemoteTyping.Draft) {
            draftFocus.requestFocus()
            withFrameNanos { }
            keyboard?.show()
        }
    }
    LaunchedEffect(typing, visible, editingShortcuts, focused) {
        if (typing == null || editingShortcuts || !focused) return@LaunchedEffect
        if (visible) {
            seenIme = true
        } else if (seenIme) {
            // Some IMEs briefly report hidden when a shortcut is touched.
            delay(450)
            dismiss()
        }
    }
}

@Composable
internal fun RemoteDirectTyping(
    onText: (String) -> Boolean,
    onKey: (String, String) -> Unit,
    onDismiss: () -> Unit,
    enabled: Boolean = true,
    onShortcutEditorOpenChange: (Boolean) -> Unit = {},
    grip: Modifier = Modifier,
) {
    var feedback by remember { mutableStateOf<String?>(null) }
    var direct by remember { mutableStateOf(false) }
    val modifiers = remember { mutableStateListOf<String>() }
    val currentKey by rememberUpdatedState(onKey)
    fun setModifier(code: String, down: Boolean) {
        if (down == (code in modifiers)) return
        if (down) modifiers.add(code) else modifiers.remove(code)
        currentKey(code, if (down) "down" else "up")
    }
    val windowFocused = LocalWindowInfo.current.isWindowFocused
    fun press(code: String) { currentKey(code, "down"); currentKey(code, "up") }
    Box {
        if (enabled) key(direct) { RemoteSystemKeyboard(direct, onText = { text ->
            feedback = when {
                text.length > 256 -> Str.remoteImeTooLong
                modifiers.isNotEmpty() -> {
                    val code = text.singleOrNull()?.let(::remoteShortcutKey)
                    if (code == null) Str.remoteModifierHint else { press(code); null }
                }
                text.all { it == ' ' || it == '\n' || it == '\t' } -> {
                    text.forEach {
                        val code = when (it) { ' ' -> "Space"; '\n' -> "Enter"; else -> "Tab" }
                        press(code)
                    }
                    null
                }
                direct && text.all { it.isLatinKey() } -> {
                    for (char in text) {
                        if (char in 'A'..'Z') currentKey("ShiftLeft", "down")
                        press(requireNotNull(remoteShortcutKey(char)))
                        if (char in 'A'..'Z') currentKey("ShiftLeft", "up")
                    }
                    null
                }
                onText(text) -> null
                else -> Str.remoteImeNotSent
            }
        }, onKey = { code, down -> if (code !in modifiers) onKey(code, if (down) "down" else "up") }) }
        RemoteControlSurface {
            Column(Modifier.verticalScroll(rememberScrollState(), reverseScrolling = true)) {
                feedback?.let { Text(it, Modifier.padding(horizontal = 8.dp, vertical = 4.dp), style = MaterialTheme.typography.labelSmall) }
                RemoteKeyboardShortcuts(
                    onKey = { code, action -> if (code !in modifiers) currentKey(code, action) },
                    enabled = enabled,
                    grip = grip,
                    onEditorOpenChange = onShortcutEditorOpenChange,
                    onDismiss = onDismiss,
                    leadingKey = {
                        IconToggleButton(
                            checked = direct,
                            enabled = enabled,
                            onCheckedChange = { direct = it },
                            modifier = Modifier.semantics { contentDescription = Str.remoteDirectEnglish },
                        ) {
                            Surface(
                                shape = MaterialTheme.shapes.small,
                                color = if (direct) MaterialTheme.colorScheme.primaryContainer else androidx.compose.ui.graphics.Color.Transparent,
                            ) { Text("ABC", Modifier.padding(4.dp), style = MaterialTheme.typography.labelMedium) }
                        }
                    },
                ) {
                    DisposableEffect(enabled, windowFocused) {
                        onDispose { modifiers.toList().asReversed().forEach { setModifier(it, false) } }
                    }
                    for ((label, code) in remoteModifiers) {
                        RemoteHoldButton(label, enabled, { setModifier(code, code !in modifiers) }, {
                            if (code in modifiers) null else {
                                setModifier(code, true)
                                val release: () -> Unit = { setModifier(code, false) }
                                release
                            }
                        }) {
                            Surface(
                                color = if (code in modifiers) MaterialTheme.colorScheme.primaryContainer else androidx.compose.ui.graphics.Color.Transparent,
                                shape = MaterialTheme.shapes.small,
                            ) { Text(label, Modifier.padding(4.dp), style = MaterialTheme.typography.labelLarge) }
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun RemoteKeyboardGrip(grip: Modifier) {
    Box(grip.size(36.dp, 48.dp), contentAlignment = Alignment.Center) { Icon(Icons.Default.DragHandle, Str.remoteMoveKeyboard) }
}

private val remoteModifiers = listOf("Ctrl" to "ControlLeft", "Alt" to "AltLeft", "Shift" to "ShiftLeft", "Win" to "MetaLeft")
private const val candidateCommitDelayMs = 100L
private const val imeAnchor = "\u200B"

private fun Char.isLatinKey() = this in 'a'..'z' || this in 'A'..'Z' || this in '0'..'9' || this == ' '

private fun remoteShortcutKey(char: Char): String? = when (char) {
    in 'a'..'z', in 'A'..'Z' -> "Key${char.uppercaseChar()}"
    in '0'..'9' -> "Digit$char"
    ' ' -> "Space"; '\n' -> "Enter"; '\t' -> "Tab"
    ',' -> "Comma"; '.' -> "Period"; '/' -> "Slash"; '-' -> "Minus"; '=' -> "Equal"
    ';' -> "Semicolon"; '\'' -> "Quote"; '[' -> "BracketLeft"; ']' -> "BracketRight"
    '\\' -> "Backslash"; '`' -> "Backquote"
    else -> null
}

@Composable
private fun RemoteSystemKeyboard(direct: Boolean, onText: (String) -> Unit, onKey: (String, Boolean) -> Unit) {
    AndroidView(
        modifier = Modifier.size(1.dp),
        factory = { RemoteImeView(it, direct) },
        update = { it.commit = onText; it.key = onKey },
        onRelease = { it.disconnect() },
    )
}

private class RemoteImeView(context: Context, private val direct: Boolean) : View(context) {
    var commit: (String) -> Unit = {}
    var key: (String, Boolean) -> Unit = { _, _ -> }
    private var generation = 0
    private var opening = true
    private val hardware = RemoteHardwareKeys(sendText = { commit(it) }) { code, down ->
        androidRemoteKeyCode(code)?.let { key(it, down) }
    }

    init {
        isFocusableInTouchMode = true
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    override fun onCheckIsTextEditor() = true

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        post { openWhenReady() }
    }

    override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
        super.onWindowFocusChanged(hasWindowFocus)
        if (hasWindowFocus) {
            post { openWhenReady() }
        } else {
            // Compose can reopen its draft field, but this native editor owns its own IME.
            opening = true
            hardware.release()
        }
    }

    override fun onFocusChanged(gainFocus: Boolean, direction: Int, previouslyFocusedRect: Rect?) {
        super.onFocusChanged(gainFocus, direction, previouslyFocusedRect)
        if (!gainFocus) hardware.release()
    }

    private fun openWhenReady() {
        if (opening && isAttachedToWindow && hasWindowFocus() && requestFocus()) {
            opening = !context.getSystemService(InputMethodManager::class.java).showSoftInput(this, InputMethodManager.SHOW_IMPLICIT)
        }
    }

    fun disconnect() {
        generation++
        hardware.release()
        opening = false
        commit = {}
        key = { _, _ -> }
    }

    override fun onDetachedFromWindow() {
        disconnect()
        super.onDetachedFromWindow()
    }

    private fun press(code: String) { key(code, true); key(code, false) }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean =
        hardware.handle(keyCode, true, event.repeatCount > 0) || super.onKeyDown(keyCode, event)

    override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean =
        hardware.handle(keyCode, false) || super.onKeyUp(keyCode, event)

    override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection {
        outAttrs.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        outAttrs.imeOptions = EditorInfo.IME_ACTION_NONE or EditorInfo.IME_FLAG_NO_EXTRACT_UI or EditorInfo.IME_FLAG_NO_FULLSCREEN or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
        if (direct) {
            outAttrs.inputType = outAttrs.inputType or InputType.TYPE_TEXT_VARIATION_URI
            outAttrs.imeOptions = outAttrs.imeOptions or EditorInfo.IME_FLAG_FORCE_ASCII
        }
        outAttrs.initialSelStart = imeAnchor.length
        outAttrs.initialSelEnd = imeAnchor.length
        hardware.release()
        val owner = ++generation
        return object : BaseInputConnection(this, true) {
            private var batchDepth = 0
            private var finishedWord: String? = null
            private var forwarded = ""
            private val finish = Runnable { if (batchDepth == 0) flushWord() }

            private fun pendingWord(): String? {
                removeCallbacks(finish)
                val word = finishedWord
                finishedWord = null
                return word
            }

            private fun flushWord() {
                val word = pendingWord() ?: return
                if (active()) deliver(word)
            }

            private fun deliver(value: String) {
                if (direct && forwarded.isNotEmpty()) updateDirect(value)
                else if (value.isNotEmpty()) commit(value)
                forwarded = ""
            }

            // In ABC mode only the edited suffix of a live English word changes remotely.
            private fun updateDirect(value: String) {
                val prefix = forwarded.commonPrefixWith(value).length
                repeat(forwarded.length - prefix) { press("Backspace") }
                if (value.length > prefix) commit(value.substring(prefix))
                forwarded = value
            }

            private fun latinCandidate(): String? {
                if (!composing()) return null
                val word = editable.subSequence(getComposingSpanStart(editable), getComposingSpanEnd(editable)).toString()
                return word.takeIf { it.length in 1..256 && it.all { char -> char.isLatinKey() || char == '\'' } }
            }

            private var initialized = false
            private fun active() = owner == generation && isAttachedToWindow && isFocused && hasWindowFocus()
            private fun composing() = getComposingSpanStart(editable) >= 0

            private fun resetBuffer(buffer: Editable) {
                removeComposingSpans(buffer)
                buffer.replace(0, buffer.length, imeAnchor)
                Selection.setSelection(buffer, buffer.length)
            }

            override fun getEditable(): Editable = requireNotNull(super.getEditable()).also {
                if (!initialized) { initialized = true; resetBuffer(it) }
            }

            override fun beginBatchEdit(): Boolean { batchDepth++; return true }
            override fun endBatchEdit(): Boolean {
                if (batchDepth > 0) batchDepth--
                // Some bilingual keyboards finish and then commit a candidate in separate batches.
                if (batchDepth == 0 && finishedWord != null) {
                    removeCallbacks(finish)
                    postDelayed(finish, candidateCommitDelayMs)
                }
                if (batchDepth == 0 && active()) editable.let { buffer ->
                    context.getSystemService(InputMethodManager::class.java).updateSelection(this@RemoteImeView,
                        Selection.getSelectionStart(buffer), Selection.getSelectionEnd(buffer), getComposingSpanStart(buffer), getComposingSpanEnd(buffer))
                }
                return batchDepth > 0
            }

            override fun setComposingText(text: CharSequence?, newCursorPosition: Int): Boolean {
                if (!active()) return false
                val next = text?.toString().orEmpty()
                if (next.isEmpty()) pendingWord() else flushWord()
                val result = super.setComposingText(next, newCursorPosition)
                if (direct && result) {
                    if (next.length <= 256 && next.all { it.isLatinKey() }) updateDirect(next)
                    else if (forwarded.isNotEmpty()) updateDirect("")
                }
                return result
            }

            override fun commitText(text: CharSequence?, newCursorPosition: Int): Boolean {
                if (!active()) return false
                val confirmed = text?.toString().orEmpty()
                val previous = pendingWord() ?: latinCandidate()
                val deletingAnchor = confirmed.isEmpty() && editable.toString() == imeAnchor && !composing() &&
                    Selection.getSelectionStart(editable) != Selection.getSelectionEnd(editable)
                beginBatchEdit()
                try {
                    resetBuffer(editable)
                    if (previous != null && confirmed.isNotEmpty() && confirmed.all { it.isWhitespace() }) deliver(previous)
                    if (deletingAnchor) press("Backspace") else deliver(confirmed)
                } finally { endBatchEdit() }
                return true
            }

            override fun finishComposingText(): Boolean {
                if (!active()) return false
                if (!composing()) return true
                beginBatchEdit()
                try {
                    // Bilingual keyboards can report a Chinese subtype even while typing English.
                    finishedWord = latinCandidate()
                    resetBuffer(editable)
                } finally { endBatchEdit() }
                return true
            }

            @androidx.annotation.RequiresApi(34)
            override fun replaceText(start: Int, end: Int, text: CharSequence, newCursorPosition: Int, textAttribute: android.view.inputmethod.TextAttribute?): Boolean {
                if (!active() || start !in 0..editable.length || end !in 0..editable.length) return false
                return commitText(text, newCursorPosition)
            }

            override fun closeConnection() {
                pendingWord()
                if (owner == generation) {
                    generation++
                    hardware.release()
                }
                super.closeConnection()
            }

            private fun deleteRemote(before: Int, after: Int): Boolean {
                if (!active() || before !in 0..256 || after !in 0..256) return false
                repeat(before) { press("Backspace") }; repeat(after) { press("Delete") }
                return true
            }

            private fun deleteAround(before: Int, after: Int, codePoints: Boolean): Boolean {
                if (!active() || before < 0 || after < 0) return false
                val buffer = editable
                flushWord()
                val floor = if (buffer.startsWith(imeAnchor)) imeAnchor.length else 0
                if (buffer.length == floor) return composing() || deleteRemote(before, after)
                val cursor = Selection.getSelectionEnd(buffer).coerceIn(floor, buffer.length)
                val start = if (codePoints) Character.offsetByCodePoints(buffer, cursor, -minOf(before, Character.codePointCount(buffer, floor, cursor)))
                    else cursor - minOf(before, cursor - floor)
                val end = if (codePoints) Character.offsetByCodePoints(buffer, cursor, minOf(after, Character.codePointCount(buffer, cursor, buffer.length)))
                    else cursor + minOf(after, buffer.length - cursor)
                beginBatchEdit()
                try {
                    buffer.delete(start, end)
                    Selection.setSelection(buffer, start)
                    if (direct && forwarded.isNotEmpty()) updateDirect(latinCandidate().orEmpty())
                } finally { endBatchEdit() }
                return true
            }

            override fun deleteSurroundingText(beforeLength: Int, afterLength: Int) = deleteAround(beforeLength, afterLength, false)

            override fun deleteSurroundingTextInCodePoints(beforeLength: Int, afterLength: Int) = deleteAround(beforeLength, afterLength, true)

            override fun performEditorAction(actionCode: Int): Boolean {
                if (!active()) return false
                if (composing() && !direct) return true
                flushWord()
                if (composing()) {
                    forwarded = ""
                    resetBuffer(editable)
                }
                press("Enter")
                return true
            }

            override fun sendKeyEvent(event: KeyEvent): Boolean {
                if (!active()) return false
                if (event.action == KeyEvent.ACTION_MULTIPLE && event.keyCode == KeyEvent.KEYCODE_UNKNOWN) {
                    val characters = event.characters?.takeIf { it.isNotEmpty() } ?: return false
                    return commitText(characters, 1)
                }
                if (event.action == KeyEvent.ACTION_DOWN) {
                    flushWord()
                    if (event.keyCode == KeyEvent.KEYCODE_SPACE) {
                        latinCandidate()?.let {
                            deliver(it)
                            resetBuffer(editable)
                        }
                    }
                }
                if (event.action == KeyEvent.ACTION_DOWN && composing()) {
                    when (event.keyCode) {
                        KeyEvent.KEYCODE_DEL -> return deleteAround(1, 0, true)
                        KeyEvent.KEYCODE_FORWARD_DEL -> return deleteAround(0, 1, true)
                        KeyEvent.KEYCODE_ENTER -> {
                            if (direct) {
                                forwarded = ""
                                resetBuffer(editable)
                                press("Enter")
                            }
                            return true
                        }
                    }
                }
                return this@RemoteImeView.dispatchKeyEvent(event)
            }
        }
    }
}
