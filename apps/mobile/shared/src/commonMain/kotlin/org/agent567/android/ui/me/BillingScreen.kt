package org.agent567.android.ui.me

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.CancellationException
import org.agent567.android.core.SubscriptionRepository
import org.agent567.android.core.api.*
import org.agent567.android.core.error.Agent567Exception
import org.agent567.android.core.model.User
import org.agent567.android.ui.components.Agent567Card
import org.agent567.android.ui.i18n.Str
import org.agent567.android.ui.navigation.PlatformBackHandler
import org.agent567.android.ui.theme.agent567Extra

internal enum class BillingSection(val title: String) {
    Usage(Str.siteUsage), Orders(Str.siteOrders), Subscriptions(Str.siteSubscriptions),
}

internal fun billingTime(seconds: Long): String = if (seconds <= 0) "—" else
    SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.getDefault()).format(Date(seconds * 1000))

internal fun billingError(error: Exception, purchase: Boolean = false): String = when (error) {
    is CancellationException -> throw error
    is Agent567Exception.Api -> when (error.httpStatus) {
        429 -> error.message
        403 -> "当前账号或访问令牌无权执行此操作"
        404, 405 -> Str.accountUnsupported
        else -> if (purchase) "站点未确认扣款" else "站点请求失败，请刷新后重试"
    }
    is Agent567Exception.Unauthorized -> "请返回账号页重新验证登录"
    is Agent567Exception.Protocol -> error.message
    else -> if (purchase) "暂时无法确认付款结果" else "无法连接站点，请检查网络后重试"
}

@Composable
internal fun rememberBillingRate(account: BillingAccount?, refresh: Any): BillingRate? = key(account) {
    var rate by remember { mutableStateOf(account?.initialRate) }
    LaunchedEffect(refresh) {
        rate = try {
            account?.rate()
        } catch (_: Agent567Exception.Unauthorized) {
            null
        }
    }
    rate
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun BillingScreen(
    user: User, repository: SubscriptionRepository, section: BillingSection,
    onBack: () -> Unit, onPurchased: () -> Unit,
) = key(repository, repository.billingSession.collectAsState().value, user.id, user.username, user.role, section) {
    val account = remember(user) { repository.billing(user) }
    val admin by account.admin.collectAsState()
    var verifying by remember { mutableStateOf(user.isAdmin) }
    LaunchedEffect(account) {
        try {
            account.verifyAdmin()
        } catch (failure: CancellationException) {
            throw failure
        } catch (_: Exception) {
            // Personal billing remains available when the server cannot confirm the role.
        } finally {
            verifying = false
        }
    }
    var busy by remember { mutableStateOf(false) }
    var writing by remember { mutableStateOf(false) }
    var refresh by remember { mutableIntStateOf(0) }
    val rate = if (section != BillingSection.Orders) rememberBillingRate(account, refresh) else null
    PlatformBackHandler(true) { if (!writing) onBack() }
    Scaffold(containerColor = MaterialTheme.agent567Extra.pageBackground, topBar = {
        TopAppBar(title = { Text(section.title, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis) }, navigationIcon = {
            IconButton(onClick = onBack, enabled = !writing) { Icon(Icons.AutoMirrored.Filled.ArrowBack, Str.back) }
        }, actions = {
            IconButton(onClick = { refresh++ }, enabled = !verifying && !busy && !writing) {
                Icon(Icons.Default.Refresh, "刷新${section.title}")
            }
        }, colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.agent567Extra.pageBackground))
    }) { padding ->
        Column(Modifier.padding(padding).fillMaxSize().imePadding().padding(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (verifying || busy || writing) LinearProgressIndicator(Modifier.fillMaxWidth())
            if (verifying) return@Column
            if (section == BillingSection.Subscriptions) {
                MembershipContent(account, rate, admin, refresh, busy, { busy = it }, writing, { writing = it }, onPurchased)
            } else {
                var all by remember(admin) { mutableStateOf(false) }
                if (admin) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(!all, { all = false }, { Text("仅本人") }, enabled = !busy)
                    FilterChip(all, { all = true }, { Text("全站") }, enabled = !busy)
                }
                key(all) {
                    if (section == BillingSection.Usage) {
                        Records(refresh, busy, { busy = it }, all, true,
                            { page, filter, term -> account.usage(page, all, filter, term) }) { UsageCard(it, all, rate) }
                    } else {
                        Records(refresh, busy, { busy = it }, all, false,
                            { page, _, term -> account.orders(page, all, term) }) { OrderCard(it, all) }
                    }
                }
            }
        }
    }
}

private val UsageFilter.label get() = when (this) {
    UsageFilter.Model -> "模型"
    UsageFilter.Token -> "令牌名称"
    UsageFilter.Request -> "请求 ID"
    UsageFilter.Upstream -> "上游请求 ID"
    UsageFilter.Group -> "分组"
    UsageFilter.Username -> "用户名"
}

private data class Search(val filter: UsageFilter, val term: String, val page: Int = 1)

@Composable
private fun <T> ColumnScope.Records(
    refresh: Int, busy: Boolean, setBusy: (Boolean) -> Unit, all: Boolean, usage: Boolean,
    load: suspend (Int, UsageFilter, String) -> BillingPage<T>, card: @Composable (T) -> Unit,
) {
    var filter by remember { mutableStateOf(UsageFilter.Model) }
    var term by remember { mutableStateOf("") }
    var menu by remember { mutableStateOf(false) }
    var search by remember { mutableStateOf(Search(filter, term)) }
    var retry by remember { mutableIntStateOf(0) }
    var result by remember { mutableStateOf<BillingPage<T>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(search, refresh, retry) {
        setBusy(true)
        result = null
        error = null
        try {
            result = load(search.page, search.filter, search.term)
        } catch (failure: Exception) {
            error = billingError(failure)
        } finally {
            setBusy(false)
        }
    }
    val focus = LocalFocusManager.current
    val list = androidx.compose.foundation.lazy.rememberLazyListState()
    LaunchedEffect(search, retry, refresh) { list.scrollToItem(0) }
    LazyColumn(Modifier.weight(1f), state = list, verticalArrangement = Arrangement.spacedBy(10.dp),
        contentPadding = PaddingValues(bottom = 16.dp)) {
        if (usage) item {
            Box {
                TextButton(onClick = { menu = true }, enabled = !busy) { Text("按${filter.label}筛选 ▾") }
                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                    UsageFilter.entries.filter { all || it != UsageFilter.Username }.forEach { item ->
                        DropdownMenuItem(text = { Text(item.label) }, onClick = { filter = item; menu = false })
                    }
                }
            }
        }
        item {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(term, { term = it }, singleLine = true, modifier = Modifier.weight(1f),
                    label = { Text(if (usage) "筛选内容" else "订单号") }, enabled = !busy)
                TextButton(enabled = !busy, onClick = {
                    focus.clearFocus()
                    val next = Search(filter, term.trim())
                    if (next == search) retry++ else search = next
                }) { Text("查询") }
            }
        }
        if (search.term.isNotEmpty()) item {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("${if (usage) search.filter.label else "订单号"} · ${search.term}", Modifier.weight(1f),
                    maxLines = 2, overflow = TextOverflow.Ellipsis)
                TextButton(onClick = { term = ""; search = Search(filter, "") }, enabled = !busy) { Text("清除筛选") }
            }
        }
        error?.let { message -> item { BillingRetry(message) { retry++ } } }
        result?.let { page ->
            item {
                Text("第 ${page.page} 页 · 共 ${page.total} 条", style = MaterialTheme.typography.bodySmall)
                if (page.page > 1 || page.hasNext) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        TextButton(enabled = !busy && page.page > 1, onClick = { search = search.copy(page = page.page - 1) }) { Text("上一页") }
                        TextButton(enabled = !busy && page.hasNext, onClick = { search = search.copy(page = page.page + 1) }) { Text("下一页") }
                    }
                }
            }
            if (page.items.isEmpty()) item { BillingNote(if (usage) "暂无匹配的消费记录" else "暂无匹配的充值订单") }
            items(page.items) { card(it) }
        }
    }
}

@Composable
internal fun BillingRetry(message: String, retry: () -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(message, Modifier.weight(1f), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium)
        TextButton(onClick = retry) { Text(Str.actionRetry) }
    }
}

@Composable
internal fun BillingNote(value: String) {
    Text(value, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@Suppress("DEPRECATION")
@Composable
private fun Identifier(label: String, value: String) {
    if (value.isBlank()) return
    val clipboard = LocalClipboardManager.current
    var copied by remember(value) { mutableStateOf(false) }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text("$label\n$value", Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
        TextButton(onClick = { clipboard.setText(AnnotatedString(value)); copied = true }) { Text(if (copied) "已复制" else Str.copy) }
    }
}

@Composable
internal fun UsageCard(record: UsageRecord, all: Boolean, rate: BillingRate?) = with(record) {
    var expanded by remember(record) { mutableStateOf(false) }
    Agent567Card {
        Text(model.ifBlank { "未知模型" }, style = MaterialTheme.typography.titleMedium)
        if (all) BillingNote("${username.ifBlank { "用户" }} · ID $userId")
        BillingNote(billingTime(created))
        val mode = when (stream) { true -> "流式"; false -> "非流式"; null -> "传输方式未知" }
        Text(listOfNotNull(mode, seconds?.let { "$it 秒" }, details.firstMs?.let { "首字 $it ms" }).joinToString(" · "))
        HorizontalDivider(Modifier.padding(vertical = 10.dp))
        BillingNote("输入 Token · $input")
        BillingNote("输出 Token · $output")
        details.cached?.let { BillingNote("缓存 Token · $it") }
        val source = when (details.source) { "subscription" -> "订阅"; "wallet" -> "钱包"; else -> "站点" }
        val cost = if (details.source == "subscription") details.consumed ?: quota else quota
        val amount = rate?.amount(cost, consumption = true)
        val units = cost.consumptionUnits()
        val display = amount ?: "$units 额度"
        Text("${source}消耗 · $display", Modifier.padding(top = 6.dp), style = MaterialTheme.typography.titleSmall)
        TextButton(onClick = { expanded = !expanded }) { Text(if (expanded) "收起详情" else "查看详情") }
        if (expanded) {
            if (amount != null) BillingNote("原始额度 · $units")
            if (details.consumed != null && quota.consumptionUnits() != units) {
                val recorded = rate?.amount(quota, consumption = true)
                BillingNote(if (recorded != null) "记录金额 · $recorded" else "记录额度 · ${quota.consumptionUnits()}")
            }
            if (group.isNotBlank()) BillingNote("分组 · $group")
            if (token.isNotBlank()) BillingNote("令牌名称 · $token")
            details.title?.let { BillingNote("套餐 · $it") }
            if (requestId.isBlank()) BillingNote("站点未返回请求 ID")
            Identifier("请求 ID", requestId)
            Identifier("上游请求 ID", upstreamId)
        }
    }
}

@Composable
internal fun OrderCard(order: TopUpRecord, all: Boolean) = with(order) {
    val state = when (status.lowercase()) {
        "success" -> "已完成"
        "pending" -> "待支付"
        "failed" -> "失败"
        "expired" -> "已过期"
        "canceled", "cancelled" -> "已取消"
        else -> status.ifBlank { "状态未知" }
    }
    val channel = listOf(method, provider).filter(String::isNotBlank).distinct().joinToString(" / ")
    Agent567Card {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            BillingNote("订单金额")
            Text(state, Modifier.weight(1f), style = MaterialTheme.typography.labelLarge,
                textAlign = androidx.compose.ui.text.style.TextAlign.End,
                color = when (status.lowercase()) {
                    "failed" -> MaterialTheme.colorScheme.error
                    "pending" -> MaterialTheme.agent567Extra.amberAccent
                    "success" -> MaterialTheme.colorScheme.primary
                    else -> MaterialTheme.colorScheme.onSurfaceVariant
                })
        }
        AmountText(money.content)
        if (all) BillingNote("用户 ID $userId")
        BillingNote("充值数量 · $amount")
        if (channel.isNotBlank()) BillingNote("支付方式 · $channel")
        HorizontalDivider(Modifier.padding(vertical = 10.dp))
        BillingNote("创建 · ${billingTime(created)}")
        if (completed > 0) BillingNote("完成 · ${billingTime(completed)}")
        Identifier("订单号", number)
    }
}
