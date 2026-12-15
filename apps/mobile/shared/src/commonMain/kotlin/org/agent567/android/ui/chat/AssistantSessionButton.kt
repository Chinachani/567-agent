package org.agent567.android.ui.chat

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.outlined.Forum
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import org.agent567.android.domain.session.ChatSession
import org.agent567.android.ui.components.Agent567TextInputDialog
import org.agent567.android.ui.components.ListRow
import org.agent567.android.ui.i18n.Str

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AssistantSessionButton(
    currentId: String,
    sessions: List<ChatSession>,
    onCreate: (String) -> Unit,
    onSelect: (String) -> Unit,
    onRename: (String, String) -> Unit,
) {
    var open by rememberSaveable(currentId) { mutableStateOf(false) }
    var editingId by rememberSaveable(currentId) { mutableStateOf<String?>(null) }
    var name by rememberSaveable(currentId) { mutableStateOf<String?>(null) }
    IconButton(onClick = { open = true }) {
        Icon(Icons.Outlined.Forum, "切换助理对话")
    }
    if (!open) return
    val choices = remember(sessions, currentId) { sessions.sortedByDescending { it.id == currentId } }
    ModalBottomSheet(
        onDismissRequest = { open = false },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
    ) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp).padding(bottom = 16.dp)) {
            Text("助理对话", style = MaterialTheme.typography.titleLarge)
            ListRow(
                title = "新建助理对话",
                leading = { Icon(Icons.Default.Add, null, tint = MaterialTheme.colorScheme.primary) },
                onClick = {
                    editingId = null
                    name = ""
                },
                showDivider = true,
            )
            LazyColumn(Modifier.fillMaxWidth().weight(1f, fill = false)) {
                items(choices, key = { it.id }) { session ->
                    val selected = session.id == currentId
                    val title = session.title.ifBlank { Str.tabAssistant }
                    ListRow(
                        title = title,
                        subtitle = Str.shareDestinationCurrent.takeIf { selected },
                        onClick = {
                            open = false
                            if (!selected) onSelect(session.id)
                        },
                        trailing = {
                            if (selected) Icon(Icons.Default.Check, null, tint = MaterialTheme.colorScheme.primary)
                            IconButton(onClick = {
                                editingId = session.id
                                name = title
                            }) { Icon(Icons.Default.Edit, "重命名「$title」") }
                        },
                    )
                }
            }
        }
    }
    name?.let { value ->
        val target = editingId
        Agent567TextInputDialog(
            title = if (target == null) "新建助理对话" else Str.renameSession,
            label = Str.sessionName,
            value = value,
            onValueChange = { name = it },
            onDismiss = { name = null },
            onConfirm = {
                name = null
                open = false
                if (target == null) onCreate(value.trim()) else onRename(target, value.trim())
            },
        )
    }
}
