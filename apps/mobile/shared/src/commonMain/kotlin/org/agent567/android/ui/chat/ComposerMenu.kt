package org.agent567.android.ui.chat

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AttachFile
import androidx.compose.material.icons.filled.Brush
import androidx.compose.material.icons.filled.Build
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Code
import androidx.compose.material.icons.outlined.Layers
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import org.agent567.android.ui.theme.agent567Extra

@Composable
internal fun ComposerMenu(
    query: ComposerQuery,
    commands: List<MobileSlashCommand>,
    projectId: String?,
    listFiles: suspend (String) -> List<String>,
    onDismiss: () -> Unit,
    onSelect: (MobileSlashCommand) -> Unit,
    modifier: Modifier = Modifier,
) {
    var files by remember(query.files, projectId) { mutableStateOf<List<MobileSlashCommand>?>(null) }
    var fileError by remember(query.files, projectId) { mutableStateOf(false) }
    LaunchedEffect(query.files, projectId) {
        if (query.files && projectId != null) {
            try {
                files = fileCommands(listFiles(projectId))
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                fileError = true
            }
        }
    }
    val options = if (query.files) files.orEmpty() else commands
    val filtered = remember(options, query.query) { options.filter { it.matches(query.query) } }
    if (!query.files && filtered.isEmpty()) return
    val categories = filtered.map { it.category }.distinct()
    var selected by remember(query, categories) { mutableStateOf<ComposerCategory?>(null) }
    val colors = MaterialTheme.agent567Extra
    Surface(
        modifier = modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp)
            .heightIn(max = (LocalConfiguration.current.screenHeightDp * 0.32f).dp.coerceIn(122.dp, 264.dp)),
        shape = RoundedCornerShape(16.dp), color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, colors.border),
    ) {
        Column {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Row(Modifier.weight(1f).horizontalScroll(rememberScrollState()).padding(horizontal = 6.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    if (query.files) {
                        Text("项目文件", Modifier.padding(horizontal = 10.dp), style = MaterialTheme.typography.labelLarge)
                    } else {
                        for (category in listOf(null) + categories) {
                            Surface(selected = selected == category, onClick = { selected = category },
                                shape = RoundedCornerShape(12.dp),
                                color = if (selected == category) colors.chipBackground else Color.Transparent) {
                                Text(category?.title ?: "全部", Modifier.padding(horizontal = 11.dp, vertical = 7.dp),
                                    style = MaterialTheme.typography.labelLarge,
                                    color = if (selected == category) MaterialTheme.colorScheme.onSurface else colors.secondaryText)
                            }
                        }
                    }
                }
                IconButton(onClick = onDismiss) { Icon(Icons.Default.Close, "收起候选", Modifier.size(18.dp)) }
            }
            if (filtered.isEmpty()) {
                val message = when {
                    projectId == null -> "请先在右上角「对话选项 → 绑定项目」选择项目。"
                    fileError -> "无法读取文件列表，请检查项目目录授权。"
                    files == null -> "正在读取项目文件…"
                    files.isNullOrEmpty() -> "当前项目没有可引用的文件"
                    else -> "未找到匹配的文件"
                }
                Text(message, Modifier.padding(start = 16.dp, end = 16.dp, bottom = 14.dp),
                    style = MaterialTheme.typography.bodySmall, color = colors.secondaryText)
            } else {
                androidx.compose.runtime.key(query.query, selected) {
                    LazyColumn {
                        items(filtered.filter { selected == null || selected == it.category }, key = { it.id }) { command ->
                            ComposerMenuRow(command) { onSelect(command) }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ComposerMenuRow(command: MobileSlashCommand, onClick: () -> Unit) {
    val icon = when (command.category) {
        ComposerCategory.File -> Icons.Default.AttachFile
        ComposerCategory.Image -> Icons.Default.Brush
        ComposerCategory.Skill -> Icons.Outlined.Layers
        ComposerCategory.Mcp -> Icons.Default.Code
        ComposerCategory.Ability -> Icons.Default.Build
    }
    val colors = MaterialTheme.agent567Extra
    Surface(onClick = onClick, color = Color.Transparent, modifier = Modifier.fillMaxWidth()) {
        Row(Modifier.heightIn(min = 48.dp).padding(horizontal = 14.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Icon(icon, null, Modifier.size(18.dp), tint = colors.secondaryText)
            Column(Modifier.weight(1f)) {
                Text(command.label, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (command.description.isNotBlank()) Text(command.description, style = MaterialTheme.typography.labelSmall,
                    color = colors.secondaryText, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            if (command.category == ComposerCategory.Skill || command.category == ComposerCategory.Mcp) {
                Text(if (command.category == ComposerCategory.Skill) "Skill" else "MCP 服务", style = MaterialTheme.typography.labelSmall, color = colors.secondaryText)
            }
        }
    }
}
