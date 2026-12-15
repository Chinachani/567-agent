package org.agent567.android.ui.chat

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import org.agent567.android.domain.workspace.LocalWorkspaceProject
import org.agent567.android.ui.i18n.Str
import org.agent567.android.ui.theme.agent567Extra

@Composable
internal fun ChatProjectDialog(
    projects: List<LocalWorkspaceProject>,
    selectedId: String?,
    allowWrites: Boolean,
    allowExecution: Boolean,
    onSelect: (String?) -> Unit,
    onOpenWorkspace: () -> Unit,
    onDismiss: () -> Unit,
) {
    val selected = projects.firstOrNull { it.id == selectedId }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("绑定项目") },
        text = {
            LazyColumn(Modifier.fillMaxWidth().heightIn(max = 360.dp).selectableGroup()) {
                item {
                    val permissions = buildList {
                        add("读取文件")
                        if (allowWrites) add("写入文件")
                        if (allowExecution) add("执行命令")
                    }
                    Text(
                        "绑定后，本对话中的 AI 可在所选项目中${permissions.joinToString("、")}。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.agent567Extra.secondaryText,
                    )
                }
                item {
                    ProjectOption("不绑定项目", null, selectedId == null) { onSelect(null) }
                }
                items(projects, key = { it.id }) { project ->
                    val detail = project.directoryName.takeUnless { it == project.id || it == project.name }
                        ?: project.template.displayName
                    ProjectOption(project.name, detail, project.id == selectedId) {
                        onSelect(project.id)
                    }
                }
                if (selected == null && selectedId != null) item {
                    Text("已绑定的项目暂时无法访问，可重新选择或解除绑定。", style = MaterialTheme.typography.bodySmall)
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onOpenWorkspace) { Text(if (selected != null) "打开项目" else "打开工作台") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(Str.cancel) } },
    )
}

@Composable
private fun ProjectOption(title: String, detail: String?, selected: Boolean, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().selectable(selected, role = Role.RadioButton, onClick = onClick)
            .heightIn(min = 52.dp).padding(vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge)
            if (detail != null && detail != title) Text(detail, style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.agent567Extra.secondaryText)
        }
        RadioButton(selected, onClick = null, modifier = Modifier.padding(start = 12.dp))
    }
}
