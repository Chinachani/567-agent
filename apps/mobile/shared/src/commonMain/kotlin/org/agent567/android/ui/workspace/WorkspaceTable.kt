package org.agent567.android.ui.workspace

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal data class TablePreview(val rows: List<List<String>>, val shortened: Boolean)

// Keep both the number of composed columns and the cost of parsing sparse/very wide rows bounded.
internal fun parseTable(text: String, separator: Char, office: Boolean = false): TablePreview {
    val rows = mutableListOf<List<String>>()
    var row = mutableListOf<String>()
    val cell = StringBuilder()
    var quoted = false
    var shortened = false
    var index = if (text.startsWith('\uFEFF')) 1 else 0
    fun endCell() {
        if (row.size < 32) row.add(cell.toString()) else shortened = true
        cell.clear()
    }
    fun endRow() {
        endCell()
        rows.add(row)
        row = mutableListOf()
    }
    while (index < text.length && rows.size < 2000) {
        val char = text[index++]
        when {
            !office && char == '"' && quoted && text.getOrNull(index) == '"' -> {
                index++
                if (cell.length < 512) cell.append('"') else shortened = true
            }
            !office && char == '"' && (quoted || cell.isEmpty()) -> quoted = !quoted
            !quoted && char == separator -> endCell()
            !quoted && (char == '\r' || char == '\n') -> {
                if (char == '\r' && text.getOrNull(index) == '\n') index++
                endRow()
            }
            cell.length < 512 -> cell.append(char)
            else -> shortened = true
        }
    }
    if (cell.isNotEmpty() || row.isNotEmpty()) endRow()
    return TablePreview(rows, shortened || quoted || index < text.length)
}

@Composable
internal fun WorkspaceTable(text: String, separator: Char, office: Boolean = false, hint: String? = null) {
    val parsed by produceState<TablePreview?>(null, text, separator, office) {
        value = withContext(Dispatchers.Default) { parseTable(text, separator, office) }
    }
    val table = parsed
    if (table == null) {
        Text("正在读取表格…")
        return
    }
    val columns = table.rows.maxOfOrNull { it.size }?.coerceAtLeast(1) ?: 1
    val cellWidth = 144.dp
    Column(Modifier.fillMaxSize()) {
        val message = when {
            table.shortened || text.contains("（预览已截断）") -> "表格仅显示部分行列或内容，查看完整数据请打开原件。"
            hint != null -> hint
            office -> "单元格预览 · 完整格式请用其他应用打开"
            else -> null
        }
        message?.let { Text(it, Modifier.padding(8.dp), style = MaterialTheme.typography.bodySmall) }
        LazyColumn(Modifier.weight(1f).horizontalScroll(rememberScrollState()).width(cellWidth * columns)) {
            items(table.rows) { row ->
                SelectionContainer {
                    if (office && row.size == 1 && row.first().startsWith("【工作表 ")) {
                        Text(row.first(), Modifier.padding(8.dp), style = MaterialTheme.typography.titleSmall)
                    } else Row {
                        for (cell in row) {
                            Text(cell, Modifier.width(cellWidth).padding(8.dp), maxLines = 5, overflow = TextOverflow.Ellipsis,
                                style = MaterialTheme.typography.bodySmall)
                        }
                    }
                }
                HorizontalDivider()
            }
        }
    }
}
