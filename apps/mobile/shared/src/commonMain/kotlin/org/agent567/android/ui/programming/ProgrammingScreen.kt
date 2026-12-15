package org.agent567.android.ui.programming

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import org.agent567.android.domain.device.SessionListItem
import org.agent567.android.domain.workspace.LocalWorkspaceProject
import org.agent567.android.domain.workspace.WorkspaceTemplate
import org.agent567.android.ui.components.GroupedListHeading
import org.agent567.android.ui.components.GroupedListPage
import org.agent567.android.ui.components.TourStep
import org.agent567.android.ui.components.tourTarget
import org.agent567.android.ui.components.GroupedListRow
import org.agent567.android.ui.components.ListRow
import org.agent567.android.ui.i18n.Str
import org.agent567.android.ui.sessions.SessionActions
import org.agent567.android.ui.sessions.SessionGroupSurface
import org.agent567.android.ui.sessions.SessionOperationError
import org.agent567.android.ui.sessions.SessionSearchField
import org.agent567.android.ui.sessions.listSubtitle
import org.agent567.android.ui.sessions.listTitle
import org.agent567.android.ui.sessions.matchesSearch
import org.agent567.android.ui.sessions.rememberSessionListTime
import org.agent567.android.ui.workspace.CreateProjectDialog

@Composable
fun ProgrammingScreen(
    projects: List<LocalWorkspaceProject>,
    selectedProjectId: String?,
    onOpenWorkspace: () -> Unit,
    onOpenProject: (String) -> Unit = {},
    sessions: List<SessionListItem> = emptyList(),
    runningSessionIds: Set<String> = emptySet(),
    onNewProjectChat: (String) -> Unit = {},
    onOpenSession: (SessionListItem) -> Unit = {},
    onRenameSession: (String, String) -> Unit = { _, _ -> },
    onDeleteSession: (String) -> Unit = {},
    confirmBeforeDelete: Boolean = true,
    operationError: String? = null,
    onDismissOperationError: () -> Unit = {},
    onRetryOperation: () -> Unit = {},
    onCreateProject: (String, WorkspaceTemplate) -> Unit,
    projectError: String? = null,
    onOpenDrawer: (() -> Unit)? = null,
) {
    var expandedId by rememberSaveable(selectedProjectId) { mutableStateOf(selectedProjectId) }
    var query by rememberSaveable { mutableStateOf("") }
    var creating by rememberSaveable { mutableStateOf(false) }
    if (creating) {
        CreateProjectDialog(
            onDismiss = { creating = false },
            onCreate = { name, template ->
                creating = false
                query = ""
                onCreateProject(name, template)
            },
        )
    }
    val keyword = query.trim()
    val now by rememberSessionListTime()
    val byProject = remember(sessions) {
        sessions.filter { it.isCloud && it.workspaceProjectId != null }.groupBy { it.workspaceProjectId }
    }
    GroupedListPage(
        title = Str.tabDevelopment,
        onOpenDrawer = onOpenDrawer,
        actionLabel = "新建项目",
        actionModifier = Modifier.tourTarget(TourStep.Workspace),
        actionIcon = Icons.Default.Add,
        onAction = { creating = true },
    ) {
        if (operationError != null) item {
            SessionOperationError(operationError, onRetryOperation, onDismissOperationError)
        }
        if (projectError != null) item {
            GroupedListRow("打开工作台", onOpenWorkspace, subtitle = projectError)
        } else if (projects.isEmpty()) {
            item {
                GroupedListRow("打开工作台", onOpenWorkspace, subtitle = "设置共享目录和手机运行环境")
            }
        }
        if (projects.isNotEmpty()) {
            item {
                SessionSearchField(
                    query = query, placeholder = "搜索项目或会话",
                    onQueryChange = { query = it.take(120) },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            var found = false
            for (project in projects) {
                val entries = byProject[project.id].orEmpty()
                val projectMatches = project.name.contains(keyword, ignoreCase = true)
                val matching = if (projectMatches) entries
                    else entries.filter { it.matchesSearch(keyword) }
                if (matching.isEmpty() && !projectMatches) continue
                found = true
                val expanded = keyword.isNotEmpty() || expandedId == project.id
                val showCreateRow = expanded && matching.isEmpty()
                item(key = "project:${project.id}") {
                    Spacer(Modifier.height(12.dp))
                    SessionGroupSurface(first = true, last = !expanded) {
                        ListRow(
                            title = project.name,
                            titleMaxLines = 2,
                            subtitle = "${project.template.displayName} · ${matching.size} 个会话",
                            leading = if (keyword.isNotEmpty()) null else {
                                { Icon(if (expanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore, null) }
                            },
                            trailing = {
                                if (!showCreateRow) {
                                    IconButton(onClick = { onNewProjectChat(project.id) }) {
                                        Icon(Icons.Default.Add, "为「${project.name}」新建会话")
                                    }
                                }
                                IconButton(onClick = { onOpenProject(project.id) }) {
                                    Icon(Icons.Default.FolderOpen, "打开「${project.name}」工作台")
                                }
                            },
                            onClick = if (keyword.isNotEmpty()) null else ({ expandedId = if (expanded) null else project.id }),
                            showDivider = expanded,
                        )
                    }
                }
                if (expanded) {
                    if (showCreateRow) item(key = "create-chat:${project.id}") {
                        SessionGroupSurface(first = false, last = true) {
                            ListRow(
                                title = "新建项目会话",
                                leading = { Icon(Icons.Default.Add, project.name) },
                                onClick = { onNewProjectChat(project.id) },
                            )
                        }
                    }
                    itemsIndexed(matching, key = { _, item -> "chat:${item.id}" }) { index, session ->
                        SessionGroupSurface(first = false, last = index == matching.lastIndex) {
                            Column(Modifier.padding(start = 24.dp)) {
                                ListRow(
                                    title = session.listTitle,
                                    subtitle = session.listSubtitle(now, inProject = true, running = session.id in runningSessionIds),
                                    trailing = { SessionActions(session, confirmBeforeDelete, onRenameSession, onDeleteSession) },
                                    onClick = { onOpenSession(session) },
                                    showDivider = index < matching.lastIndex,
                                )
                            }
                        }
                    }
                }
            }
            if (!found) item { GroupedListHeading("没有匹配的项目或会话") }
        }
    }
}
