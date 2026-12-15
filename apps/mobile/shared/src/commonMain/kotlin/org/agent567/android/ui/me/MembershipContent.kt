package org.agent567.android.ui.me

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import org.agent567.android.core.api.balance
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import org.agent567.android.core.api.*
import org.agent567.android.ui.components.Agent567Card
import org.agent567.android.ui.i18n.Str

private enum class MembershipTab(val title: String) {
    Mine("我的订阅"), Catalog("可购套餐"), Member("用户查询"),
}

private val BillingPreference.label get() = when (this) {
    BillingPreference.SubscriptionFirst -> "订阅优先"
    BillingPreference.WalletFirst -> "钱包优先"
    BillingPreference.SubscriptionOnly -> "仅用订阅"
    BillingPreference.WalletOnly -> "仅用钱包"
}

@Composable
internal fun ColumnScope.MembershipContent(
    account: BillingAccount, rate: BillingRate?, admin: Boolean, refresh: Int, busy: Boolean, setBusy: (Boolean) -> Unit,
    writing: Boolean, setWriting: (Boolean) -> Unit, onPurchased: () -> Unit,
) {
    var tab by remember(admin) { mutableStateOf(MembershipTab.Mine) }
    var mine by remember { mutableStateOf<MySubscriptions?>(null) }
    var catalog by remember { mutableStateOf<List<SitePlan>?>(null) }
    var member by remember(admin) { mutableStateOf<Long?>(null) }
    var records by remember(admin) { mutableStateOf<List<SiteSubscription>>(emptyList()) }
    var retry by remember { mutableIntStateOf(0) }
    var error by remember { mutableStateOf<String?>(null) }
    var notice by remember { mutableStateOf<String?>(null) }
    var confirm by remember { mutableStateOf<SitePlan?>(null) }
    val scope = rememberCoroutineScope()
    val enabled = !busy && !writing
    val plans = remember(catalog) { catalog.orEmpty().associateBy { it.id } }
    LaunchedEffect(tab, refresh, member, retry) {
        setBusy(true)
        error = null
        records = emptyList()
        try {
            when (tab) {
                MembershipTab.Mine -> {
                    mine = null
                    mine = account.mine()
                }
                MembershipTab.Catalog -> {
                    catalog = null
                    catalog = account.plans()
                }
                MembershipTab.Member -> member?.let { records = account.forMember(it) }
            }
        } catch (failure: Exception) {
            error = billingError(failure)
        } finally {
            setBusy(false)
        }
    }
    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        MembershipTab.entries.filter { admin || it != MembershipTab.Member }.forEach { item ->
            FilterChip(tab == item, onClick = { tab = item; notice = null }, label = { Text(item.title) }, enabled = enabled)
        }
    }
    if (tab == MembershipTab.Member) {
        var draft by remember { mutableStateOf(member?.toString().orEmpty()) }
        val id = draft.toLongOrNull()?.takeIf { it > 0 }
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(draft, { draft = it }, singleLine = true, modifier = Modifier.weight(1f), enabled = enabled,
                label = { Text("用户 ID") }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
            TextButton(enabled = enabled && id != null, onClick = {
                if (id == member) retry++ else member = id
            }) { Text("查询") }
        }
    }
    notice?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.primary) }
    error?.let { BillingRetry(it) { retry++ } }
    key(tab, member) {
        LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(10.dp), contentPadding = PaddingValues(bottom = 16.dp)) {
            when (tab) {
                MembershipTab.Mine -> mine?.let { current ->
                    item {
                        PreferenceCard(current, enabled) { selection ->
                            if (writing) return@PreferenceCard
                            setWriting(true)
                            notice = null
                            scope.launch {
                                try {
                                    val saved = account.save(selection)
                                    mine = current.copy(preference = saved.wire)
                                    notice = "站点已保存 · ${saved.label}"
                                } catch (failure: Exception) {
                                    notice = "未确认保存。${billingError(failure)}"
                                } finally {
                                    setWriting(false)
                                }
                            }
                        }
                    }
                    if (current.records.isEmpty()) item { BillingNote("暂无订阅，可在「可购套餐」查看站点提供的套餐。") }
                    items(current.records) { SubscriptionCard(it, plans[it.planId], rate) }
                }
                MembershipTab.Catalog -> catalog?.let { available ->
                    if (available.isEmpty()) item { BillingNote("站点暂无可购套餐") }
                    items(available) { plan ->
                        val limitReached = plan.limit > 0 && mine?.records.orEmpty().count { it.planId == plan.id } >= plan.limit
                        PlanCard(plan, rate, enabled, limitReached) { confirm = plan }
                    }
                }
                MembershipTab.Member -> member?.let { id ->
                    item { Text("用户 ID $id · 订阅记录") }
                    if (!busy && error == null && records.isEmpty()) item { BillingNote("该用户暂无订阅") }
                    items(records) { SubscriptionCard(it, plans[it.planId], rate) }
                }
            }
        }
    }
    confirm?.let { plan ->
        AlertDialog(onDismissRequest = { confirm = null }, title = { Text("确认余额订阅") }, text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("${account.user.username}（ID ${account.user.id}）将使用钱包余额购买「${plan.title}」${plan.period}，价格 ${plan.price.content} ${plan.currency}。确认后立即扣款。")
                Text("当前余额 · ${rate.balance(account.user.quota)}")
                Text(if (plan.total > 0) "套餐额度 · ${rate.balance(plan.total)}" else "套餐额度 · 不限额")
            }
        }, dismissButton = { TextButton(onClick = { confirm = null }) { Text(Str.cancel) } }, confirmButton = {
            TextButton(enabled = enabled, onClick = {
                if (confirm == null) return@TextButton
                confirm = null
                setWriting(true)
                notice = null
                scope.launch {
                    try {
                        account.purchase(plan)
                        notice = "已订阅「${plan.title}」"
                        onPurchased()
                    } catch (failure: Exception) {
                        val reason = billingError(failure, purchase = true).trimEnd('。')
                        notice = "$reason。请先核对订阅记录与余额，避免重复扣款。"
                    } finally {
                        tab = MembershipTab.Mine
                        setWriting(false)
                    }
                }
            }) { Text("确认扣款") }
        })
    }
}

@Composable
private fun PreferenceCard(current: MySubscriptions, enabled: Boolean, save: (BillingPreference) -> Unit) {
    val saved = BillingPreference.parse(current.preference)
    var editing by remember { mutableStateOf(false) }
    Agent567Card {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("计费偏好 · ${saved?.label ?: "未知"}", Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
            TextButton(enabled = enabled, onClick = { editing = true }) { Text("修改偏好") }
        }
        if (current.subscriptions.isEmpty()) BillingNote("当前没有可用订阅，可选择钱包优先或仅用钱包。")
    }
    if (editing) {
        var choice by remember { mutableStateOf(saved) }
        AlertDialog(onDismissRequest = { editing = false }, title = { Text("计费偏好") }, text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                BillingPreference.entries.forEach { pref ->
                    val available = current.subscriptions.isNotEmpty() || pref == BillingPreference.WalletFirst || pref == BillingPreference.WalletOnly
                    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).selectable(choice == pref, available, Role.RadioButton) { choice = pref },
                        verticalAlignment = Alignment.CenterVertically) {
                        RadioButton(selected = choice == pref, onClick = null, enabled = available)
                        Spacer(Modifier.width(12.dp))
                        Text(pref.label, color = MaterialTheme.colorScheme.onSurface.copy(alpha = if (available) 1f else 0.4f))
                    }
                }
                BillingNote(when (choice) {
                    BillingPreference.WalletFirst -> "余额不足时尝试使用订阅。"
                    BillingPreference.SubscriptionFirst -> "优先使用订阅，额度不足时能否使用钱包取决于套餐设置。"
                    BillingPreference.WalletOnly -> "余额不足时请求会失败。"
                    BillingPreference.SubscriptionOnly -> "没有可用订阅额度时请求会失败。"
                    null -> "请选择计费方式。"
                })
            }
        }, dismissButton = { TextButton(onClick = { editing = false }) { Text(Str.cancel) } }, confirmButton = {
            TextButton(enabled = enabled && choice != null && choice != saved, onClick = {
                editing = false
                choice?.let(save)
            }) { Text("保存偏好") }
        })
    }
}

@Composable
private fun SubscriptionCard(record: SiteSubscription, plan: SitePlan?, rate: BillingRate?) = with(record) {
    val state = when (status) {
        "active" -> "生效中"
        "expired" -> "已到期"
        "cancelled" -> "已作废"
        else -> status
    }
    Agent567Card {
        Text("${plan?.title ?: "套餐 #$planId"} · $state", style = MaterialTheme.typography.titleMedium)
        BillingNote("订阅 #$id · ${billingTime(start)} 生效")
        val consumed = if (used == Long.MIN_VALUE) Long.MAX_VALUE else kotlin.math.abs(used)
        val usage = rate?.amount(used, consumption = true) ?: "${used.consumptionUnits()} 额度"
        if (total > 0) {
            val remaining = (total - consumed).coerceAtLeast(0)
            LinearProgressIndicator(progress = { (consumed.toFloat() / total).coerceIn(0f, 1f) }, modifier = Modifier.fillMaxWidth().padding(vertical = 10.dp))
            Text("已用 $usage / ${rate.balance(total)} · 剩余 ${rate.balance(remaining)}")
        } else {
            Text("已用 $usage · 不限额")
        }
        if (reset > 0 && status == "active") BillingNote("下次重置 · ${billingTime(reset)}")
        if (end > 0) BillingNote("到期 · ${billingTime(end)}")
        if (overflow == false) BillingNote("额度耗尽后不转用钱包")
    }
}

private val SitePlan.period get() = when (unit) {
    "custom" -> "$customSeconds 秒"
    "year" -> "$duration 年"
    "month" -> "$duration 个月"
    "day" -> "$duration 天"
    "hour" -> "$duration 小时"
    else -> "$duration $unit"
}

@Composable
private fun PlanCard(plan: SitePlan, rate: BillingRate?, enabled: Boolean, limitReached: Boolean, purchase: () -> Unit) = with(plan) {
    val resetLabel = when (reset) {
        "daily" -> "每日重置"
        "weekly" -> "每周重置"
        "monthly" -> "每月重置"
        "custom" -> "每 $resetSeconds 秒重置"
        "never" -> "不重置"
        else -> reset
    }
    Agent567Card {
        Text(title, style = MaterialTheme.typography.titleMedium)
        if (subtitle.isNotBlank()) BillingNote(subtitle)
        Text("${price.content} $currency / $period", style = MaterialTheme.typography.titleLarge)
        if (total > 0) Text("套餐额度 · ${rate.balance(total)}")
        BillingNote(if (total == 0L) "不限额" else resetLabel)
        if (group.isNotBlank()) BillingNote("生效后分组 · $group")
        if (overflow == false) BillingNote("额度耗尽后不转用钱包")
        if (limit > 0) BillingNote("每人限购 $limit 次")
        when {
            limitReached -> BillingNote("已达购买上限")
            !canPurchase -> BillingNote("此套餐暂不支持余额订阅")
            else -> Button(enabled = enabled, onClick = purchase, modifier = Modifier.fillMaxWidth()) { Text("使用余额订阅") }
        }
    }
}
