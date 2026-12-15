package org.agent567.android.ui.remote

import android.content.Context
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.KeyboardHide
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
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

private val shortcutsById = shortcuts.associateBy { it.id }
private val defaultOrder = shortcuts.take(10).map { it.id }

@Composable
internal fun RemoteKeyboardShortcuts(
    onKey: (String, String) -> Unit,
    enabled: Boolean = true,
    grip: Modifier = Modifier,
    onEditorOpenChange: (Boolean) -> Unit = {},
    onDismiss: (() -> Unit)? = null,
    leadingKey: (@Composable () -> Unit)? = null,
    tools: @Composable RowScope.() -> Unit = {},
) {
    val context = LocalContext.current
    val preferences = remember(context) { context.getSharedPreferences("remote-controls", Context.MODE_PRIVATE) }
    var order by remember(preferences) {
        val saved = preferences.getString("shortcuts-v1", null)
        mutableStateOf(saved?.split(",")?.distinct()?.filter(shortcutsById::containsKey) ?: defaultOrder)
    }
    var expanded by remember { mutableStateOf(false) }
    var configure by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val keyScroll = rememberScrollState()
    fun update(ids: List<String>) {
        order = ids
        preferences.edit().putString("shortcuts-v1", ids.joinToString(",")).apply()
    }
    fun edit(open: Boolean) {
        configure = open
        onEditorOpenChange(open)
        if (!open) scope.launch { keyScroll.scrollTo(0) }
    }
    Column {
        if (expanded) {
            Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), verticalAlignment = Alignment.CenterVertically) {
                TextButton(onClick = { edit(true) }, modifier = Modifier.heightIn(min = 48.dp)) {
                    Text(Str.remoteCustomizeShortcuts)
                }
                tools()
            }
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            RemoteKeyboardGrip(grip)
            leadingKey?.invoke()
            IconToggleButton(checked = expanded, onCheckedChange = { expanded = it }) {
                Icon(if (expanded) Icons.Default.ExpandMore else Icons.Default.ExpandLess, Str.remoteKeyboardTools)
            }
            Row(
                Modifier.weight(1f).horizontalScroll(keyScroll).semantics { contentDescription = Str.remoteComputerKeys },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (order.isEmpty() && !expanded) {
                    TextButton(onClick = { edit(true) }) { Text(Str.remoteCustomizeShortcuts) }
                }
                order.forEach { id ->
                    key(id) { RemoteShortcutButton(shortcutsById.getValue(id), enabled, onKey, scope) }
                }
            }
            if (onDismiss != null) IconButton(onClick = onDismiss) {
                Icon(Icons.Default.KeyboardHide, Str.remoteHideKeyboard)
            }
        }
    }
    if (configure) AlertDialog(
        onDismissRequest = { edit(false) },
        title = { Text(Str.remoteCustomizeShortcuts) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(Str.remoteShortcutsHint, style = MaterialTheme.typography.bodySmall)
                (order + shortcutsById.keys.filterNot(order::contains)).forEach { id ->
                    val index = order.indexOf(id)
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Row(
                            Modifier.weight(1f).heightIn(min = 48.dp).toggleable(index >= 0, role = Role.Checkbox) { checked ->
                                update(if (checked) order + id else order - id)
                            },
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Checkbox(checked = index >= 0, onCheckedChange = null)
                            Text(shortcutsById.getValue(id).label)
                        }
                        if (index > 0) TextButton(onClick = {
                            update(order.toMutableList().apply { add(index - 1, removeAt(index)) })
                        }) { Text(Str.remoteShortcutMoveUp) }
                    }
                }
            }
        },
        dismissButton = { TextButton(onClick = { update(defaultOrder) }) { Text(Str.remoteDefaultShortcuts) } },
        confirmButton = { TextButton(onClick = { edit(false) }) { Text(Str.close) } },
    )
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
    }) { held ->
        Text(shortcut.label, style = MaterialTheme.typography.labelLarge, maxLines = 1, color = when {
            !enabled -> LocalContentColor.current.copy(alpha = .38f)
            held -> MaterialTheme.colorScheme.tertiary
            else -> LocalContentColor.current
        })
    }
}

private val repeatableKeys = setOf("backspace", "Delete", "up", "down", "left", "right", "PageUp", "PageDown")
