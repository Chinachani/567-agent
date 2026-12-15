package org.agent567.android.ui.sessions

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.shape.CircleShape
import org.agent567.android.ui.components.Agent567AmberBadge
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ChatBubbleOutline
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.DeleteOutline
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Computer
import androidx.compose.material.icons.filled.Smartphone
import androidx.compose.material.icons.filled.Add
import org.agent567.android.ui.components.GroupedListPage
import org.agent567.android.ui.components.MobileIconTile
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.saveable.rememberSaveable
import org.agent567.android.domain.session.localHistoryDays
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import org.agent567.android.domain.device.SessionListItem
import org.agent567.android.ui.components.FilterChipRow
import org.agent567.android.ui.components.TourStep
import org.agent567.android.ui.components.tourTarget
import org.agent567.android.ui.components.EmptyState
import org.agent567.android.ui.components.ListRow
import org.agent567.android.ui.components.Agent567TextField
import org.agent567.android.ui.components.Agent567ConfirmDialog
import org.agent567.android.ui.components.Agent567TextInputDialog
import org.agent567.android.ui.i18n.Str
import org.agent567.android.ui.theme.agent567Extra

@Composable
fun SessionsScreen(
    sessions: List<SessionListItem>,
    query: String,
    filterIndex: Int,
    onQueryChange: (String) -> Unit,
    onFilterChange: (Int) -> Unit,
    onOpenSession: (SessionListItem) -> Unit,
    onNewConversation: () -> Unit,
    onRenameSession: (sessionId: String, title: String) -> Unit,
    onDeleteSession: (sessionId: String) -> Unit,
    confirmBeforeDelete: Boolean = true,
    desktopSessionsLoading: Boolean = false,
    desktopSessionsError: String? = null,
    desktopSessionsWarning: String? = null,
    operationError: String? = null,
    onDismissOperationError: () -> Unit = {},
    onRetryOperation: () -> Unit = {},
    onRefreshDesktopSessions: () -> Unit = {},
    onRefreshSessions: () -> Unit = onRefreshDesktopSessions,
    onBack: (() -> Unit)? = null,
    onOpenDrawer: (() -> Unit)? = null,
    taskCount: Int = 0,
    onOpenTaskCenter: () -> Unit = {},
) {
    val filters = listOf(Str.filterAll, Str.filterDesktop, Str.filterCloud)
    val keyword = query.trim()
    val filtered =
        sessions.filter { s ->
            val qOk = s.matchesSearch(keyword)
            val fOk =
                when (filterIndex) {
                    1 -> !s.isCloud
                    2 -> s.isCloud
                    else -> true
                }
            qOk && fOk
        }

    val now by rememberSessionListTime()
    val days = remember(now) { localHistoryDays(now) }
    val groups = remember(filtered, days) {
        filtered.groupBy { session ->
            when {
                session.updatedAtEpochMs <= 0 -> Str.historyUndated
                session.updatedAtEpochMs >= days.today -> Str.historyToday
                session.updatedAtEpochMs >= days.yesterday -> Str.historyYesterday
                session.updatedAtEpochMs >= days.week -> Str.historyWeek
                else -> Str.historyEarlier
            }
        }
    }

    GroupedListPage(
        title = Str.sessionsTitle,
        onOpenDrawer = onOpenDrawer,
        onBack = onBack,
        actionLabel = Str.newConversation,
        actionIcon = Icons.Default.Add,
        onAction = onNewConversation,
        actionModifier = Modifier.tourTarget(TourStep.NewChat),
    ) {
        if (taskCount > 0) item {
            org.agent567.android.ui.components.GroupedListRow(
                title = Str.taskCenterTitle,
                subtitle = "$taskCount 项任务有动态",
                onClick = onOpenTaskCenter,
            )
            Spacer(Modifier.height(12.dp))
        }
        item {
            Column {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    SessionSearchField(query, Str.searchSessions, onQueryChange, Modifier.weight(1f))
                    IconButton(onClick = onRefreshSessions, enabled = filterIndex != 1 || !desktopSessionsLoading) {
                        Icon(Icons.Default.Refresh, contentDescription = Str.refreshSessions)
                    }
                }
                Spacer(Modifier.height(12.dp))
                FilterChipRow(
                    options = filters,
                    selectedIndex = filterIndex,
                    onSelect = onFilterChange,
                )
                if (filterIndex == 1 && !desktopSessionsError.isNullOrBlank()) {
                    Text(
                        desktopSessionsError,
                        color = MaterialTheme.colorScheme.error,
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.padding(vertical = 6.dp),
                    )
                }
                if (filterIndex == 1 && !desktopSessionsWarning.isNullOrBlank()) {
                    Text(
                        desktopSessionsWarning,
                        color = MaterialTheme.colorScheme.tertiary,
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.padding(vertical = 6.dp),
                    )
                }
                operationError?.let { message ->
                    SessionOperationError(message, onRetryOperation, onDismissOperationError)
                }
                Spacer(Modifier.height(12.dp))
            }
        }
        when {
            filtered.isEmpty() && filterIndex == 1 && desktopSessionsLoading -> item {
                Column(Modifier.fillMaxWidth().padding(32.dp), horizontalAlignment = androidx.compose.ui.Alignment.CenterHorizontally) {
                    CircularProgressIndicator()
                    Spacer(Modifier.height(12.dp))
                    Text(Str.loadingDesktopSessions, color = MaterialTheme.agent567Extra.secondaryText)
                }
            }
            filtered.isEmpty() -> item {
                EmptyState(
                    title = if (query.isBlank()) Str.noSessions else Str.noSessionsMatch,
                    subtitle = if (query.isBlank()) Str.noSessionsHint else null,
                    icon = Icons.Default.ChatBubbleOutline,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            else -> groups.forEach { (label, entries) ->
                item(key = "group:$label") {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        if (label == Str.historyToday) {
                            Box(
                                Modifier
                                    .size(7.dp)
                                    .clip(CircleShape)
                                    .background(MaterialTheme.agent567Extra.amberAccent),
                            )
                        }
                        Text(
                            label,
                            style = MaterialTheme.typography.labelLarge,
                            fontWeight = FontWeight.Medium,
                            color = MaterialTheme.agent567Extra.secondaryText,
                        )
                        Agent567AmberBadge("${entries.size}")
                    }
                }
                // Keep each conversation lazy even when thousands fall into the same date bucket.
                itemsIndexed(entries, key = { _, entry -> "session:${entry.id}" }, contentType = { _, _ -> "session" }) { index, item ->
                    SessionGroupSurface(first = index == 0, last = index == entries.lastIndex) {
                        Column(Modifier.padding(horizontal = 10.dp)) {
                            ListRow(
                                title = item.listTitle,
                                leading = {
                                    MobileIconTile(
                                        icon = if (item.isCloud) Icons.Default.Smartphone else Icons.Default.Computer,
                                        accent = item.isCloud,
                                    )
                                },
                                subtitle = item.listSubtitle(now),
                                trailing = {
                                    SessionActions(item, confirmBeforeDelete, onRenameSession, onDeleteSession)
                                },
                                onClick = { onOpenSession(item) },
                                showDivider = index < entries.lastIndex,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun SessionGroupSurface(first: Boolean, last: Boolean, content: @Composable () -> Unit) {
    val top = if (first) 16.dp else 0.dp
    val bottom = if (last) 16.dp else 0.dp
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(top, top, bottom, bottom),
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        content = content,
    )
}

@Composable
internal fun SessionSearchField(
    query: String,
    placeholder: String,
    onQueryChange: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val focus = LocalFocusManager.current
    Agent567TextField(
        value = query,
        onValueChange = onQueryChange,
        modifier = modifier,
        placeholder = { Text(placeholder) },
        leadingIcon = { Icon(Icons.Default.Search, contentDescription = null) },
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        keyboardActions = KeyboardActions(onSearch = { focus.clearFocus() }),
        trailingIcon = if (query.isEmpty()) null else {
            {
                IconButton(onClick = {
                    onQueryChange("")
                    focus.clearFocus()
                }) {
                    Icon(Icons.Default.Close, "清空搜索")
                }
            }
        },
    )
}

@Composable
internal fun SessionActions(
    item: SessionListItem,
    confirmBeforeDelete: Boolean,
    onRenameSession: (String, String) -> Unit,
    onDeleteSession: (String) -> Unit,
) {
    var menuOpen by remember { mutableStateOf(false) }
    var renameTarget by remember { mutableStateOf<SessionListItem?>(null) }
    var deleteTarget by remember { mutableStateOf<SessionListItem?>(null) }
    var renameTitle by rememberSaveable { mutableStateOf("") }
    Box {
        IconButton(onClick = { menuOpen = true }) {
            Icon(
                Icons.Default.MoreVert,
                contentDescription = Str.sessionActions,
                tint = MaterialTheme.agent567Extra.secondaryText,
            )
        }
        DropdownMenu(
            expanded = menuOpen,
            onDismissRequest = { menuOpen = false },
        ) {
            if (item.remoteSessionId == null) {
                DropdownMenuItem(
                    text = { Text(Str.rename) },
                    leadingIcon = { Icon(Icons.Default.Edit, contentDescription = null) },
                    onClick = {
                        menuOpen = false
                        renameTitle = item.title
                        renameTarget = item
                    },
                )
            }
            DropdownMenuItem(
                text = { Text(Str.delete) },
                leadingIcon = { Icon(Icons.Default.DeleteOutline, contentDescription = null) },
                onClick = {
                    menuOpen = false
                    if (confirmBeforeDelete) {
                        deleteTarget = item
                    } else {
                        onDeleteSession(item.id)
                    }
                },
            )
        }
    }
    renameTarget?.let { target ->
        Agent567TextInputDialog(
            title = Str.renameSession,
            value = renameTitle,
            label = Str.sessionName,
            onValueChange = { renameTitle = it },
            onConfirm = {
                onRenameSession(target.id, renameTitle)
                renameTarget = null
            },
            onDismiss = { renameTarget = null },
        )
    }

    deleteTarget?.let { target ->
        Agent567ConfirmDialog(
            destructive = true,
            title = Str.deleteSession,
            message = Str.deleteSessionConfirm,
            confirmLabel = Str.delete,
            onConfirm = {
                onDeleteSession(target.id)
                deleteTarget = null
            },
            onDismiss = { deleteTarget = null },
        )
    }
}

@Composable
internal fun SessionOperationError(message: String, onRetryOperation: () -> Unit, onDismissOperationError: () -> Unit) {
    androidx.compose.material3.Surface(color = MaterialTheme.colorScheme.errorContainer) {
        Column(Modifier.fillMaxWidth().padding(12.dp)) {
            Text(message, color = MaterialTheme.colorScheme.onErrorContainer)
            androidx.compose.foundation.layout.Row {
                androidx.compose.material3.TextButton(onClick = onRetryOperation) { Text(Str.retry) }
                androidx.compose.material3.TextButton(onClick = onDismissOperationError) { Text(Str.close) }
            }
        }
    }
}
