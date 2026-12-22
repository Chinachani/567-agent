package org.agent567.android.ui.extensions

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.ChevronLeft
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.cancel
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.agent567.android.domain.ability.*
import org.agent567.android.domain.workspace.TERMUX_EXTERNAL_APPS_SETUP_HINT
import org.agent567.android.ui.components.Agent567Card
import org.agent567.android.ui.components.FilterChipRow
import org.agent567.android.ui.components.ListRow
import org.agent567.android.ui.theme.agent567Extra
import org.agent567.android.ui.workspace.rememberTermuxPermissionRequest

@Composable
internal fun AbilityApproval(confirmation: AbilityConfirmation, onAnswer: (Boolean) -> Unit) {
    var denied by remember(confirmation) { mutableStateOf(false) }
    val confirm = if (confirmation.requiresTermux) {
        rememberTermuxPermissionRequest { granted ->
            if (granted) onAnswer(true) else denied = true
        }
    } else {
        { onAnswer(true) }
    }
    val message = if (denied) {
        "$TERMUX_EXTERNAL_APPS_SETUP_HINT\n\n${confirmation.body}"
    } else confirmation.body
    AlertDialog(
        onDismissRequest = { onAnswer(false) },
        title = { Text(confirmation.title) },
        text = { Text(message, Modifier.verticalScroll(rememberScrollState())) },
        dismissButton = { TextButton(onClick = { onAnswer(false) }) { Text("取消") } },
        confirmButton = { TextButton(onClick = confirm) { Text(confirmation.action) } },
    )
}

@Composable
internal fun MobileAbilityPanel(registry: MobileAbilities, onInstalled: suspend () -> Unit) {
    val owner = registry.accountKey()
    key(registry, owner) {
        val scope = rememberCoroutineScope()
        val revision by registry.changes.collectAsState()
        val items = remember(revision) { registry.installed() }
        var browse by remember { mutableStateOf(false) }
        var busy by remember { mutableStateOf(false) }
        var pending by remember { mutableStateOf<MobileAbility?>(null) }
        var removing by remember { mutableStateOf<InstalledAbility?>(null) }
        var status by remember { mutableStateOf("") }
        fun finishInstallation() {
            browse = false
            status = ""
            scope.launch { onInstalled() }
        }
        Agent567Card(contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("Skill 与 MCP", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                TextButton(onClick = { browse = !browse; status = "" }, enabled = !busy) {
                    if (!browse) Icon(Icons.Default.Add, null, Modifier.size(18.dp))
                    Text(if (browse) "收起" else "添加")
                }
            }
            if (items.isEmpty() && !browse) Text(
                "可以直接对助理说「安装 DeepWiki」或「帮我找一个前端设计审查技能」。",
                style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.agent567Extra.secondaryText,
                modifier = Modifier.padding(bottom = 8.dp),
            )
            // New installs are appended by the registry. Show the new switch when the catalog closes.
            for (item in items.asReversed()) {
                val reason = item.entry.unavailableReason
                ListRow(
                    title = item.entry.title,
                    subtitle = when {
                        reason != null -> "$reason，请移除后重新添加"
                        item.entry.isSkill -> "Skill · ${item.entry.id.substringAfter(':')}"
                        else -> "${item.entry.catalogLabel} · ${item.tools.size} 个工具"
                    },
                    trailing = {
                        Switch(
                            checked = item.enabled && reason == null,
                            enabled = reason == null,
                            onCheckedChange = { registry.setEnabled(item, it) },
                            modifier = Modifier.semantics { contentDescription = "启用 ${item.entry.title}" },
                        )
                    },
                    onClick = { removing = item },
                )
            }
            if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
            if (status.isNotBlank()) Text(status, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(vertical = 6.dp))
            if (browse) {
                HorizontalDivider(color = MaterialTheme.agent567Extra.border)
                AbilityBrowser(registry, items, busy) { entry ->
                    status = ""
                    pending = entry
                }
            }
        }
        pending?.let { entry ->
            val credential = entry.adapter?.credential
            if (credential != null) {
                key(entry.id) {
                    CredentialDialog(registry, owner, entry, credential) { installed ->
                        pending = null
                        if (installed) finishInstallation()
                    }
                }
                return@let
            }
            AbilityApproval(entry.installConfirmation()) { allow ->
                pending = null
                if (allow && !busy) {
                    busy = true
                    status = "正在安装 ${entry.title}…"
                    scope.launch {
                        try {
                            status = abilityOperation("安装失败，请检查网络、服务可用性或技能文件大小。") {
                                registry.install(entry, owner) { isActive }
                            }
                            if (registry.installed().any { it.entry.id == entry.id }) {
                                finishInstallation()
                            }
                        } finally { busy = false }
                    }
                }
            }
        }
        removing?.let { item ->
            val detail = if (item.entry.isSkill) item.skill else item.tools.joinToString("\n\n") { it.text("name") + "\n" + it.text("description") }
            val action = if (item.entry.isSequential) "移除连接" else "从手机移除"
            val adapter = PhoneMcp.entries.find { it.id == item.entry.id }
            val notice = when {
                adapter == PhoneMcp.Memory -> "移除会永久删除当前账号在这台手机上的全部知识图谱记忆。停用可保留记忆。\n\n"
                adapter?.credential != null -> "移除会删除当前账号保存在这台手机上的 ${adapter.credential}。停用可保留凭据。要撤销凭据，请前往服务提供方。\n\n"
                item.entry.isSequential -> "移除后将保留 Termux 私有目录中的包、依赖和本地密钥。\n\n"
                else -> ""
            }
            AbilityApproval(AbilityConfirmation(item.entry.title, "$notice${item.entry.sourceLabel}\n\n$detail", action)) {
                if (it && owner == registry.accountKey()) {
                    status = try {
                        registry.remove(item)
                        ""
                    } catch (_: Exception) {
                        "移除未完成，请检查手机存储后重试。"
                    }
                }
                removing = null
            }
        }
    }
}

@Composable
private fun CredentialDialog(
    registry: MobileAbilities,
    owner: String,
    entry: MobileAbility,
    label: String,
    onClose: (installed: Boolean) -> Unit,
) {
    val confirmation = entry.installConfirmation()
    val scope = rememberCoroutineScope()
    var value by remember { mutableStateOf("") }
    var saving by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    fun cancel() {
        value = ""
        scope.cancel()
        onClose(false)
    }
    AlertDialog(
        onDismissRequest = ::cancel,
        title = { Text(confirmation.title) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(confirmation.body)
                OutlinedTextField(
                    value = value,
                    onValueChange = { value = it; error = "" },
                    modifier = Modifier.fillMaxWidth(),
                    label = { Text(label) },
                    singleLine = true,
                    enabled = !saving,
                    isError = error.isNotEmpty(),
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(
                        keyboardType = KeyboardType.Password, autoCorrectEnabled = false, imeAction = ImeAction.Done,
                    ),
                )
                if (saving) LinearProgressIndicator(Modifier.fillMaxWidth())
                if (error.isNotEmpty()) Text(error, color = MaterialTheme.colorScheme.error)
            }
        },
        dismissButton = { TextButton(onClick = ::cancel) { Text("取消") } },
        confirmButton = {
            TextButton(enabled = !saving && value.isNotBlank(), onClick = {
                if (saving) return@TextButton
                if (owner != registry.accountKey()) {
                    cancel()
                    return@TextButton
                }
                val token = value
                value = ""
                saving = true
                scope.launch {
                    try {
                        val result = abilityOperation("配置失败，请检查手机安全存储和服务权限。") {
                            registry.install(entry, owner, token) { isActive }
                        }
                        if (!isActive) return@launch
                        when {
                            owner != registry.accountKey() -> onClose(false)
                            registry.installed().any { it.entry.id == entry.id } -> onClose(true)
                            else -> error = result
                        }
                    } finally {
                        saving = false
                    }
                }
            }) { Text(if (saving) "正在配置…" else confirmation.action) }
        },
    )
}

@Composable
private fun AbilityBrowser(
    registry: MobileAbilities,
    installed: List<InstalledAbility>,
    busy: Boolean,
    onInstall: (MobileAbility) -> Unit,
) {
    val catalog by registry.catalog.collectAsState()
    val focus = LocalFocusManager.current
    var query by remember { mutableStateOf("") }
    var kind by remember { mutableStateOf(AbilityKind.All) }
    var phoneOnly by remember { mutableStateOf(false) }
    var page by remember { mutableIntStateOf(1) }
    var attempt by remember { mutableIntStateOf(0) }
    var loading by remember(attempt) { mutableStateOf(true) }
    LaunchedEffect(attempt) {
        registry.loadCatalog(refresh = attempt > 0)
        loading = false
    }
    val result = remember(catalog, query, kind, page, installed, phoneOnly) {
        val visibleInstalled = if (phoneOnly) installed.filter { it.entry.unavailableReason == null } else installed
        catalog.page(query, kind, page, visibleInstalled, phoneOnly = phoneOnly)
    }
    OutlinedTextField(
        value = query, singleLine = true, modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp), enabled = !busy,
        onValueChange = { query = it.take(120); page = 1 },
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        keyboardActions = KeyboardActions(onSearch = { focus.clearFocus() }),
        placeholder = { Text("搜索 567 能力库", style = MaterialTheme.typography.bodyMedium) },
        leadingIcon = { Icon(Icons.Default.Search, null) },
        trailingIcon = if (query.isEmpty()) null else ({
            IconButton(enabled = !busy, onClick = { query = ""; page = 1; focus.clearFocus() }) {
                Icon(Icons.Default.Close, "清空搜索")
            }
        }),
    )
    FilterChipRow(
        options = AbilityKind.entries.map { it.label },
        selectedIndex = kind.ordinal,
        onSelect = { kind = AbilityKind.entries[it]; page = 1; focus.clearFocus() },
        isEnabled = { !busy },
    )
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(phoneOnly, enabled = !busy, role = Role.Checkbox) {
            phoneOnly = it
            page = 1
            focus.clearFocus()
        }.padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Checkbox(checked = phoneOnly, onCheckedChange = null, enabled = !busy)
        Text("仅看手机可用", style = MaterialTheme.typography.bodyMedium)
    }
    if (loading) LinearProgressIndicator(Modifier.fillMaxWidth())
    if (result.warning.isNotBlank()) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(result.warning, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.agent567Extra.secondaryText)
            TextButton(enabled = !busy && !loading, onClick = { attempt++ }) { Text("重试") }
        }
    }
    if (result.total == 0 && !loading && (result.warning.isEmpty() || catalog.entries.isNotEmpty())) {
        Text(if (phoneOnly) "没有匹配的手机能力，可取消「仅看手机可用」查看全部结果。" else "没有匹配的能力，请换个关键词或分类。",
            style = MaterialTheme.typography.bodySmall)
    }
    if (result.pageCount > 1) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            IconButton(enabled = result.page > 1, onClick = { page = result.page - 1; focus.clearFocus() }) {
                Icon(Icons.Default.ChevronLeft, "上一页")
            }
            Text("${result.page} / ${result.pageCount} 页 · ${result.total} 项", Modifier.weight(1f),
                textAlign = TextAlign.Center, style = MaterialTheme.typography.bodySmall)
            IconButton(enabled = result.page < result.pageCount, onClick = { page = result.page + 1; focus.clearFocus() }) {
                Icon(Icons.Default.ChevronRight, "下一页")
            }
        }
    }
    for (entry in result.entries) {
        val present = installed.any { it.entry.id == entry.id }
        AbilityEntry(entry, !busy, present) { onInstall(entry) }
    }
}

@Composable
private fun AbilityEntry(entry: MobileAbility, enabled: Boolean, installed: Boolean = false, onInstall: () -> Unit) {
    val reason = entry.unavailableReason
    val adapter = entry.adapter
    val action = if (adapter?.credential != null) "配置" else "安装"
    ListRow(
        title = entry.title,
        subtitle = "${entry.catalogLabel} · ${adapter?.detail ?: entry.description}",
        trailing = {
            if (installed) Text("已安装", style = MaterialTheme.typography.labelMedium)
            else if (reason == null) TextButton(
                onClick = onInstall,
                enabled = enabled,
                modifier = Modifier.semantics { contentDescription = "$action ${entry.title}" },
            ) { Text(action) }
        },
    )
    if (reason != null) {
        Text("仅浏览 · $reason", Modifier.padding(start = 8.dp, bottom = 8.dp), style = MaterialTheme.typography.bodySmall)
    }
}
