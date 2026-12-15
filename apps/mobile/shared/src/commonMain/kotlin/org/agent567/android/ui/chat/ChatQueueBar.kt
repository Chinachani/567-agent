package org.agent567.android.ui.chat

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import org.agent567.android.domain.session.QueuedInput
import org.agent567.android.ui.theme.agent567Extra

@Composable
internal fun ChatQueueBar(
    inputs: List<QueuedInput>,
    allowInsert: Boolean,
    onQueue: ((Boolean) -> Unit)?,
    onRemove: (String) -> Unit,
    onResume: (() -> Unit)?,
) {
    if (inputs.isEmpty() && onQueue == null) return
    var expanded by remember { mutableStateOf(false) }
    val secondary = MaterialTheme.agent567Extra.secondaryText
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp)) {
        if (expanded && inputs.isNotEmpty()) {
            LazyColumn(Modifier.fillMaxWidth().heightIn(max = 136.dp)) {
                itemsIndexed(inputs, key = { _, item -> item.id }) { index, item ->
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(if (item.insert) "插入" else "排队", style = MaterialTheme.typography.labelMedium, color = secondary)
                        Text(item.text, Modifier.weight(1f).padding(horizontal = 10.dp), maxLines = 2,
                            overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
                        IconButton(onClick = { onRemove(item.id) }) {
                            Icon(Icons.Default.Close, "移除第 ${index + 1} 条待发消息", Modifier.size(18.dp))
                        }
                    }
                }
            }
        }
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.End,
        ) {
            if (inputs.isNotEmpty()) {
                TextButton(onClick = { expanded = !expanded }, modifier = Modifier.weight(1f)) {
                    Text("待发 ${inputs.size}", maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Icon(if (expanded) Icons.Default.ExpandMore else Icons.Default.ExpandLess, null, Modifier.size(18.dp))
                }
                if (onResume != null) TextButton(onClick = onResume) { Text("继续发送") }
            } else {
                Text(
                    if (allowInsert) "插入到下一次模型请求" else "回复结束后发送",
                    Modifier.weight(1f).padding(start = 6.dp), style = MaterialTheme.typography.labelSmall,
                    color = secondary, maxLines = 2, overflow = TextOverflow.Ellipsis,
                )
            }
            if (onQueue != null) {
                if (allowInsert) TextButton(onClick = { onQueue(true) }) { Text("插入") }
                TextButton(onClick = { onQueue(false) }) { Text("排队") }
            }
        }
    }
}
