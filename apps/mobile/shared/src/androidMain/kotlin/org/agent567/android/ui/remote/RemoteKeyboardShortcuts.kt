package org.agent567.android.ui.remote

import android.content.Context
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import org.agent567.android.ui.i18n.Str
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private data class RemoteShortcut(val id: String, val label: String, val keys: List<String>)
private val shortcuts = listOf(
    RemoteShortcut("escape", "Esc", listOf("Escape")),
    RemoteShortcut("tab", "Tab", listOf("Tab")),
    RemoteShortcut("backspace", Str.remoteBackspace, listOf("Backspace")),
    RemoteShortcut("enter", "Enter", listOf("Enter")),
    RemoteShortcut("up", "↑", listOf("ArrowUp")),
    RemoteShortcut("down", "↓", listOf("ArrowDown")),
    RemoteShortcut("left", "←", listOf("ArrowLeft")),
    RemoteShortcut("right", "→", listOf("ArrowRight")),
    RemoteShortcut("copy", Str.remoteShortcutCopy, listOf("ControlLeft", "KeyC")),
    RemoteShortcut("paste", Str.remoteShortcutPaste, listOf("ControlLeft", "KeyV")),
    RemoteShortcut("all", Str.remoteShortcutSelectAll, listOf("ControlLeft", "KeyA")),
    RemoteShortcut("undo", Str.remoteShortcutUndo, listOf("ControlLeft", "KeyZ")),
    RemoteShortcut("save", Str.remoteShortcutSave, listOf("ControlLeft", "KeyS")),
) + listOf("Home", "End", "Insert", "Delete", "PageUp", "PageDown").map { RemoteShortcut(it, it, listOf(it)) } +
    (1..12).map { RemoteShortcut("F$it", "F$it", listOf("F$it")) }

private val primaryShortcuts = shortcuts.take(8)

@Composable
internal fun RemoteKeyboardQuickKeys(onKey: (String, String) -> Unit, enabled: Boolean = true) {
    val scope = rememberCoroutineScope()
    Row(
        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        primaryShortcuts.forEach { shortcut ->
            RemoteShortcutButton(shortcut, enabled, onKey, scope)
        }
    }
}

@Composable
internal fun RemoteKeyboardShortcuts(
    onKey: (String, String) -> Unit,
    enabled: Boolean = true,
    onEditorOpenChange: (Boolean) -> Unit = {},
) {
    val context = LocalContext.current
    val preferences = remember(context) { context.getSharedPreferences("remote-controls", Context.MODE_PRIVATE) }
    var order by remember(preferences) { mutableStateOf(
        preferences.getString("shortcuts-v1", null)?.split(",")?.distinct()?.filter { id -> shortcuts.any { it.id == id } }
            ?: shortcuts.take(10).map { it.id }
    ) }
    var configure by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val currentKey by rememberUpdatedState(onKey)
    LaunchedEffect(configure) { onEditorOpenChange(configure) }
    fun update(ids: List<String>) { order = ids; preferences.edit().putString("shortcuts-v1", ids.joinToString(",")).apply() }
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        order.mapNotNull { id -> shortcuts.find { it.id == id } }.forEach { shortcut ->
            RemoteShortcutButton(shortcut, enabled, currentKey, scope)
        }
        TextButton(onClick = { configure = true }, modifier = Modifier.heightIn(min = 48.dp)) { Text(Str.remoteCustomizeShortcuts) }
    }
    if (configure) AlertDialog(onDismissRequest = { configure = false }, title = { Text(Str.remoteCustomizeShortcuts) }, text = {
        Column(Modifier.verticalScroll(rememberScrollState())) {
            Text(Str.remoteShortcutsHint, style = MaterialTheme.typography.bodySmall)
            (order + shortcuts.map { it.id }.filter { it !in order }).forEach { id ->
                val shortcut = shortcuts.first { it.id == id }
                val index = order.indexOf(id)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(checked = index >= 0, onCheckedChange = { checked -> update(if (checked) order + id else order - id) })
                    Text(shortcut.label, Modifier.weight(1f))
                    TextButton(enabled = index > 0, onClick = {
                        update(order.toMutableList().also { it[index] = it[index - 1]; it[index - 1] = id })
                    }) { Text(Str.remoteShortcutMoveUp) }
                }
            }
        }
    }, confirmButton = { TextButton(onClick = { configure = false }) { Text(Str.close) } })
}

@Composable
private fun RemoteShortcutButton(
    shortcut: RemoteShortcut,
    enabled: Boolean,
    onKey: (String, String) -> Unit,
    scope: CoroutineScope,
) {
    val currentKey by rememberUpdatedState(onKey)
    fun down() = shortcut.keys.forEach { currentKey(it, "down") }
    fun up() = shortcut.keys.asReversed().forEach { currentKey(it, "up") }
    RemoteHoldButton(shortcut.label, enabled, { try { down() } finally { up() } }, {
        down()
        val repeat = if (shortcut.id in repeatableKeys) scope.launch {
            while (true) { delay(80); down() }
        } else null
        val release: () -> Unit = { repeat?.cancel(); up() }
        release
    }) { held -> Text(shortcut.label, color = if (held) MaterialTheme.colorScheme.tertiary else MaterialTheme.colorScheme.primary) }
}

private val repeatableKeys = setOf("backspace", "Delete", "up", "down", "left", "right", "PageUp", "PageDown")
