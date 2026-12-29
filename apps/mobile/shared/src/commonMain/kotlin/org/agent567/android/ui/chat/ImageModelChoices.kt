package org.agent567.android.ui.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import org.agent567.android.ui.components.FilterChipRow
import org.agent567.android.ui.i18n.Str
import org.agent567.android.ui.sessions.SessionSearchField
import org.agent567.android.ui.theme.agent567Extra

@Composable
internal fun ImageGroupHeader(
    current: String?,
    expanded: Boolean,
    onExpand: (Boolean) -> Unit,
) {
    Row(
        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            current?.ifEmpty { Str.mobileDefaultGroup } ?: "选择绘图分组",
            modifier = Modifier.weight(1f),
            style = MaterialTheme.typography.titleSmall,
        )
        if (current != null) {
            TextButton(onClick = { onExpand(!expanded) }) {
                Text(if (expanded) "收起分组" else "更改分组", style = MaterialTheme.typography.labelMedium)
            }
        }
    }
}

@Composable
internal fun ImageModelChoices(
    group: String,
    suggested: List<String>,
    catalog: List<String>,
    selected: String?,
    header: @Composable () -> Unit = {},
    onSelect: (String) -> Unit,
) {
    var query by rememberSaveable(group) { mutableStateOf("") }
    var manualTab by rememberSaveable(group) { mutableStateOf<Boolean?>(null) }
    // A restored choice can arrive before the group catalog. An explicit tab choice always wins.
    val showAll = manualTab ?: (selected != null && selected in catalog && selected !in suggested)
    val source = remember(showAll, suggested, catalog) {
        (if (showAll) catalog else suggested).distinct()
    }
    val matches = remember(query, source, selected) {
        val term = query.trim()
        val filtered = source.filter { it.contains(term, ignoreCase = true) }.toMutableList()
        val active = filtered.indexOf(selected)
        if (active > 0) filtered.add(0, filtered.removeAt(active))
        filtered
    }
    DrawingChoices(
        entries = matches,
        selected = selected,
        onSelect = onSelect,
        header = {
            header()
            FilterChipRow(
                options = listOf(Str.imageGenModelsTab, Str.allModelsTab),
                selectedIndex = if (showAll) 1 else 0,
                onSelect = { manualTab = it == 1 },
            )
        },
        search = {
            SessionSearchField(query, Str.searchModelPlaceholder, { query = it }, Modifier.fillMaxWidth())
            if (matches.isEmpty() || showAll) {
                val hint = when {
                    matches.isNotEmpty() -> Str.compatibleModelNotice
                    query.isNotBlank() -> "没有匹配的模型，换个关键词试试。"
                    !showAll && catalog.isNotEmpty() -> "自定义绘图模型可从「全部模型」中选择。"
                    else -> "该分组暂无模型。"
                }
                Text(hint, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        },
    )
}

@Composable
internal fun DrawingChoices(
    entries: List<String>,
    selected: String?,
    onSelect: (String) -> Unit,
    header: @Composable () -> Unit,
    search: (@Composable () -> Unit)? = null,
) {
    val accent = MaterialTheme.agent567Extra.imageAccent
    val list = rememberLazyListState()
    val keyboardOpen = WindowInsets.ime.getBottom(LocalDensity.current) > 0
    LaunchedEffect(keyboardOpen) {
        if (keyboardOpen && search != null) list.scrollToItem(1)
    }
    // One viewport keeps the search field and its first result together as the keyboard opens.
    LazyColumn(
        modifier = Modifier.fillMaxWidth().heightIn(max = 640.dp).fillMaxHeight(0.94f).selectableGroup(),
        state = list,
        contentPadding = PaddingValues(bottom = 24.dp),
    ) {
        item { Column { header() } }
        if (search != null) item {
            Column(Modifier.padding(vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                search()
            }
        }
        items(entries, key = { it }) { id ->
            val active = id == selected
            val label = id.ifEmpty { Str.mobileDefaultGroup }
            // Offer line breaks inside long model paths, keeping the original ID for accessibility and selection.
            val wrapped = remember(label) { label.replace("/", "/\u200B").replace("-", "-\u200B") }
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 48.dp)
                    .clip(MaterialTheme.shapes.medium)
                    .then(if (active) Modifier.background(accent.copy(alpha = 0.09f)) else Modifier)
                    .selectable(selected = active, role = Role.RadioButton, onClick = { onSelect(id) })
                    .padding(horizontal = 12.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    wrapped,
                    modifier = Modifier.weight(1f).clearAndSetSemantics { text = AnnotatedString(label) },
                    style = MaterialTheme.typography.bodyMedium,
                    color = if (active) accent else MaterialTheme.colorScheme.onSurface,
                )
                if (active) {
                    Icon(Icons.Default.Check, contentDescription = null, modifier = Modifier.size(20.dp), tint = accent)
                }
            }
        }
    }
}
