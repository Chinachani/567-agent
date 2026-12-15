package org.agent567.android.ui.me

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.agent567.android.core.SubscriptionRepository
import kotlinx.coroutines.delay
import org.agent567.android.core.PayOrderResult
import org.agent567.android.core.api.BillingRate
import org.agent567.android.core.api.balance
import org.agent567.android.core.api.isPaymentUnavailable
import org.agent567.android.core.model.User
import org.agent567.android.ui.chat.RotatingRefreshIcon
import org.agent567.android.ui.components.PrimaryActionButton
import org.agent567.android.ui.i18n.Str
import org.agent567.android.ui.theme.agent567Extra

@Composable
internal fun AccountBalance(
    user: User,
    onRefreshQuota: () -> Unit,
    refreshing: Boolean,
    onTopupWithKey: (String, (Boolean, String) -> Unit) -> Unit,
    onCreatePayOrder: (Int, String, (PayOrderResult, Long) -> Unit, (String) -> Unit) -> Unit,
    showRefresh: Boolean = true,
    enabled: Boolean = true,
    repository: SubscriptionRepository? = null,
) = key(repository, repository?.billingSession?.collectAsState()?.value, user.id) {
    val account = remember { repository?.billing(user) }
    val rate = rememberBillingRate(account, refreshing)
    var open by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth().padding(vertical = 8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(Str.accountBalanceSection, Modifier.weight(1f), style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.agent567Extra.secondaryText)
            if (showRefresh) {
                IconButton(onClick = onRefreshQuota, enabled = !refreshing && enabled) {
                    RotatingRefreshIcon(isRefreshing = refreshing, contentDescription = Str.accountRefresh)
                }
            }
            FilledTonalButton(onClick = { open = true }, enabled = enabled) { Text(Str.mobileTopupAction) }
        }
        AmountText(rate.balance(user.quota))
    }
    if (open) TopupDialog(user, { open = false }, onTopupWithKey, onCreatePayOrder, onRefreshQuota, rate)
}

@Composable
internal fun AmountText(value: String) {
    var wrap by remember(value, LocalDensity.current) { mutableStateOf(false) }
    BasicText(
        value, Modifier.fillMaxWidth(),
        style = MaterialTheme.typography.headlineSmall.copy(fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurface),
        autoSize = TextAutoSize.StepBased(minFontSize = 12.sp, maxFontSize = 24.sp),
        maxLines = if (wrap) Int.MAX_VALUE else 1,
        onTextLayout = { if (it.hasVisualOverflow) wrap = true },
    )
}

private data class PendingPayment(val order: PayOrderResult, val initialQuota: Long, val amount: Int)

private fun UriHandler.openCheckout(order: PayOrderResult): Boolean {
    val scheme = order.urlScheme
    if (!scheme.isNullOrBlank() && runCatching { openUri(scheme) }.isSuccess) return true
    return runCatching { openUri(order.payUrl) }.isSuccess
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun TopupDialog(
    user: User?,
    onDismiss: () -> Unit,
    onTopupWithKey: (String, (Boolean, String) -> Unit) -> Unit,
    onCreatePayOrder: (Int, String, (PayOrderResult, Long) -> Unit, (String) -> Unit) -> Unit,
    onRefreshQuota: () -> Unit,
    rate: BillingRate? = null,
) {
    val uriHandler = LocalUriHandler.current
    var online by rememberSaveable { mutableStateOf(true) }
    var selected by rememberSaveable { mutableIntStateOf(20) }
    var custom by rememberSaveable { mutableStateOf("") }
    var method by rememberSaveable { mutableStateOf("alipay") }
    var code by remember { mutableStateOf("") }
    var loading by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var redeemed by remember { mutableStateOf<String?>(null) }
    var pending by remember { mutableStateOf<PendingPayment?>(null) }
    var opened by remember { mutableStateOf(false) }
    var expired by remember { mutableStateOf(false) }
    var credited by remember { mutableStateOf(false) }
    val payment = pending
    val unavailable = online && error?.let(::isPaymentUnavailable) == true
    val amount = if (custom.isBlank()) selected else custom.trim().toIntOrNull()
    val invalid = when {
        !online -> null
        amount == null -> Str.topupInvalidAmount
        amount < 1 -> Str.topupMinimumAmount
        else -> null
    }
    LaunchedEffect(payment, credited) {
        if (payment == null) return@LaunchedEffect
        if (credited) {
            delay(1500)
            onDismiss()
            return@LaunchedEffect
        }
        repeat(30) {
            delay(30_000)
            onRefreshQuota()
        }
        expired = true
    }
    LaunchedEffect(user?.quota, payment) {
        if (payment != null && user != null && user.quota > payment.initialQuota) credited = true
    }

    fun switchTab(toOnline: Boolean) {
        online = toOnline
        error = null
        redeemed = null
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = MaterialTheme.colorScheme.surface,
    ) {
        val focus = LocalFocusManager.current
        val scroll = rememberScrollState()
        LaunchedEffect(online, unavailable, payment, credited, error, redeemed) {
            if (redeemed != null || (error != null && !unavailable)) scroll.scrollTo(scroll.maxValue)
            else scroll.scrollTo(0)
        }
        Column(Modifier.fillMaxWidth().imePadding().padding(horizontal = 16.dp)) {
            Column(Modifier.weight(1f, fill = false).verticalScroll(scroll).padding(bottom = 12.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(Str.topupTitle, Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
                    IconButton(onClick = onDismiss) { Icon(Icons.Default.Close, Str.close) }
                }
                if (user != null) Text("${Str.accountBalanceSection} · ${rate.balance(user.quota)}", style = MaterialTheme.typography.bodyMedium)
                when {
                    credited -> {
                        Icon(Icons.Default.CheckCircle, Str.success, Modifier.size(40.dp), tint = MaterialTheme.colorScheme.primary)
                        Text(Str.topupSuccess, style = MaterialTheme.typography.titleMedium)
                        Text(Str.topupCredited)
                    }
                    payment != null -> {
                        Text(Str.topupPending, style = MaterialTheme.typography.titleMedium)
                        AmountText("¥${payment.amount}")
                        if (!opened) Text(Str.topupOpenFailed, color = MaterialTheme.colorScheme.error)
                        if (expired || opened) Text(if (expired) Str.topupManualHint else Str.topupExternalHint)
                        TextButton(onClick = { opened = uriHandler.openCheckout(payment.order) }) { Text(Str.topupReopen) }
                    }
                    else -> {
                        Row(Modifier.fillMaxWidth().selectableGroup(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            TopupChoice(Str.topupOnline, online, !loading, Role.Tab) { switchTab(true) }
                            TopupChoice(Str.topupRedeem, !online, !loading, Role.Tab) { switchTab(false) }
                        }
                        when {
                            unavailable -> {
                                Text(Str.topupUnavailable, style = MaterialTheme.typography.titleMedium)
                                Text(Str.topupUnavailableHint, style = MaterialTheme.typography.bodyMedium)
                                TextButton(onClick = { switchTab(false) }) { Text(Str.topupUseCode) }
                                TextButton(onClick = { error = null }) { Text(Str.topupChangePayment) }
                            }
                            online -> {
                                OnlineTopupFields(method, selected, custom, loading, invalid,
                                    onMethod = { method = it; error = null },
                                    onPreset = {
                                        focus.clearFocus()
                                        selected = it
                                        custom = ""
                                        error = null
                                    },
                                    onCustom = { custom = it; error = null },
                                )
                            }
                            else -> {
                                OutlinedTextField(code, { code = it; error = null; redeemed = null }, Modifier.fillMaxWidth(),
                                    label = { Text(Str.topupCodeLabel) }, singleLine = true, enabled = !loading)
                                redeemed?.let { Text(it, color = MaterialTheme.colorScheme.primary) }
                            }
                        }
                        if (!unavailable) error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                    }
                }
            }
            if (!credited && !unavailable) {
                PrimaryActionButton(
                    text = when {
                        payment != null -> Str.topupPaid
                        loading && online -> Str.topupCreating
                        loading -> Str.topupRedeeming
                        online -> Str.topupPay
                        else -> Str.topupRedeemAction
                    },
                    modifier = Modifier.padding(vertical = 8.dp),
                    enabled = !loading && invalid == null && (online || code.isNotBlank()),
                    onClick = {
                        focus.clearFocus()
                        if (payment != null) {
                            onRefreshQuota()
                        } else if (!loading && online && amount != null && amount > 0) {
                            loading = true
                            error = null
                            onCreatePayOrder(amount, method, { order, initialQuota ->
                                loading = false
                                pending = PendingPayment(order, initialQuota, amount)
                                opened = uriHandler.openCheckout(order)
                            }, { failure ->
                                loading = false
                                error = failure
                            })
                        } else if (!loading && !online && code.isNotBlank()) {
                            loading = true
                            error = null
                            onTopupWithKey(code.trim()) { ok, message ->
                                loading = false
                                if (ok) {
                                    code = ""
                                    redeemed = message
                                    onRefreshQuota()
                                } else error = message
                            }
                        }
                    },
                )
            }
        }
    }
}

@Composable
private fun OnlineTopupFields(
    method: String, selected: Int, custom: String, loading: Boolean, invalid: String?,
    onMethod: (String) -> Unit, onPreset: (Int) -> Unit, onCustom: (String) -> Unit,
) {
    Text(Str.topupChooseMethod, style = MaterialTheme.typography.titleSmall)
    Row(Modifier.fillMaxWidth().selectableGroup(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        listOf("alipay" to Str.topupAlipay, "wxpay" to Str.topupWechat).forEach { (id, label) ->
            TopupChoice(label, method == id, !loading) { onMethod(id) }
        }
    }
    Text(Str.topupAmount, style = MaterialTheme.typography.titleSmall)
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val columns = if (maxWidth >= 304.dp * LocalDensity.current.fontScale) 4 else 2
        Column(Modifier.selectableGroup(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf(10, 20, 50, 100).chunked(columns).forEach { row ->
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    row.forEach { preset ->
                        TopupChoice("¥$preset", selected == preset && custom.isBlank(), !loading) {
                            onPreset(preset)
                    }
                    }
                }
            }
        }
    }
    OutlinedTextField(custom, onCustom, Modifier.fillMaxWidth(),
        label = { Text(Str.topupCustom) }, singleLine = true, enabled = !loading,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
        isError = invalid != null)
    invalid?.let { Text(it, color = MaterialTheme.colorScheme.error) }
}

@Composable
private fun RowScope.TopupChoice(
    label: String, selected: Boolean, enabled: Boolean, role: Role = Role.RadioButton, onClick: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val shape = RoundedCornerShape(12.dp)
    val tab = role == Role.Tab
    Box(
        Modifier.weight(1f).heightIn(min = 48.dp).clip(shape)
            .background(when {
                tab && selected -> colors.primary
                selected -> colors.primaryContainer
                tab -> colors.surfaceContainerHigh
                else -> colors.surface
            })
            .then(if (tab) Modifier else Modifier.border(1.dp, if (selected) colors.primary else colors.outlineVariant, shape))
            .selectable(selected, enabled = enabled, role = role, onClick = onClick).padding(6.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(label, Modifier.fillMaxWidth(), style = MaterialTheme.typography.labelLarge, textAlign = TextAlign.Center,
            color = when {
                tab && selected -> colors.onPrimary
                selected -> colors.onPrimaryContainer
                else -> colors.onSurface
            })
    }
}
