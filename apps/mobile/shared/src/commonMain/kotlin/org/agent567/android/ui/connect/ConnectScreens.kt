package org.agent567.android.ui.connect

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.Computer
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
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
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import org.agent567.android.domain.device.DesktopDevice
import org.agent567.android.domain.device.DeviceStatus
import org.agent567.android.domain.remote.remoteDesktopViewerTarget
import org.agent567.android.ui.components.MobileIconTile
import org.agent567.android.ui.components.Agent567Card
import org.agent567.android.ui.components.Agent567ConfirmDialog
import org.agent567.android.ui.components.Agent567ErrorBanner
import org.agent567.android.ui.components.SecondaryOutlineButton
import org.agent567.android.ui.components.FilterChipRow
import org.agent567.android.ui.components.EmptyState
import org.agent567.android.ui.components.ListRow
import org.agent567.android.ui.components.PageActionButton
import org.agent567.android.ui.components.PrimaryActionButton
import org.agent567.android.ui.components.SectionHeader
import org.agent567.android.ui.components.StatusChip
import org.agent567.android.ui.components.StatusDot
import org.agent567.android.ui.components.Agent567TextField
import org.agent567.android.ui.i18n.Str
import org.agent567.android.ui.theme.agent567Extra
import org.agent567.android.ui.remote.RemotePreviewPhase
import org.agent567.android.ui.remote.RemoteDesktopSurface
import org.agent567.android.ui.remote.PairingScannerButton
import org.agent567.android.ui.remote.rememberOpenPairingScanner

private const val AddDeviceLabel = "添加设备"

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DiscoverConnectScreen(
    devices: List<DesktopDevice>,
    channelIndex: Int,
    onChannelChange: (Int) -> Unit,
    onOpenDevice: (String) -> Unit,
    onConnectManual: (String) -> Unit,
    onUseCloud: () -> Unit,
    remoteConnecting: Boolean = false,
    error: org.agent567.android.domain.error.UiError? = null,
    onClearError: () -> Unit = {},
    onBack: (() -> Unit)? = null,
    onOpenDrawer: (() -> Unit)? = null,
    onContinueDesktopSession: ((String, String) -> Unit)? = null,
    identityWarnings: Set<String> = emptySet(),
    errorDeviceId: String? = null,
) {
    var addingDevice by rememberSaveable { mutableStateOf(false) }
    var host by remember { mutableStateOf("") }
    val listState = rememberLazyListState()
    val labels = remember(devices) { duplicateDeviceLabels(devices) }
    val rowErrorId = errorDeviceId?.takeIf { id -> devices.any { it.id == id } }
    val pageError = error.takeIf { rowErrorId == null }
    val showConnecting = remoteConnecting && devices.none { it.status == DeviceStatus.Online }
    LaunchedEffect(pageError, showConnecting) {
        if (pageError != null || showConnecting) listState.scrollToItem(0)
    }

    Scaffold(
        containerColor = MaterialTheme.agent567Extra.pageBackground,
        topBar = {
            TopAppBar(
                navigationIcon = {
                    if (onOpenDrawer != null) IconButton(onClick = onOpenDrawer) { Icon(Icons.Default.Menu, "打开导航") }
                    else if (onBack != null) IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, Str.back) }
                },
                title = { Text(Str.tabDiscover, style = MaterialTheme.typography.titleLarge) },
                actions = {
                    PageActionButton(
                        onClick = { addingDevice = true },
                        label = AddDeviceLabel,
                        modifier = Modifier.padding(end = 12.dp),
                    )
                },
                colors =
                    TopAppBarDefaults.topAppBarColors(
                        containerColor = MaterialTheme.agent567Extra.pageBackground,
                    ),
            )
        },
    ) { padding ->
        Box(Modifier.padding(padding).fillMaxSize(), contentAlignment = Alignment.TopCenter) {
            LazyColumn(
                modifier = Modifier.widthIn(max = 640.dp).fillMaxSize(),
                state = listState,
                contentPadding = PaddingValues(start = 16.dp, top = 8.dp, end = 16.dp, bottom = 24.dp),
            ) {
                if (pageError != null) {
                    item {
                        Agent567ErrorBanner(error = pageError, onDismiss = onClearError, modifier = Modifier.padding(bottom = 12.dp))
                    }
                }
                if (showConnecting) {
                    item {
                        Row(
                            Modifier.padding(start = 12.dp, bottom = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                            Text(Str.connectingDesktop, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.agent567Extra.secondaryText)
                        }
                    }
                }
                if (devices.isEmpty()) {
                    item {
                        EmptyState(
                            title = "还没有设备",
                            subtitle = Str.noRemoteDevicesHint,
                            icon = Icons.Default.Computer,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                } else {
                    item {
                        val online = devices.count { it.status == DeviceStatus.Online }
                        Text(
                            "共 ${devices.size} 台 · $online 台在线",
                            modifier = Modifier.padding(start = 16.dp, bottom = 8.dp),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.agent567Extra.secondaryText,
                        )
                    }
                    itemsIndexed(devices, key = { _, device -> device.id }) { index, device ->
                        DeviceRow(
                            device = device,
                            label = labels[device.id],
                            first = index == 0,
                            last = index == devices.lastIndex,
                            onClick = { onOpenDevice(device.id) },
                            onContinue = onContinueDesktopSession,
                            warning = if (device.status != DeviceStatus.Offline) null else when (device.id) {
                                in identityWarnings -> Str.remoteIdentityReview
                                rowErrorId -> error?.title
                                else -> null
                            },
                        )
                    }
                }
            }
        }
    }
    if (addingDevice) {
        ModalBottomSheet(
            onDismissRequest = { addingDevice = false },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = MaterialTheme.agent567Extra.pageBackground,
        ) {
            Column(
                Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp).padding(bottom = 20.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(AddDeviceLabel, Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
                    TextButton(onClick = { addingDevice = false }) { Text(Str.close) }
                }
                FilterChipRow(
                    options = listOf(Str.manualConnect, "扫码连接", Str.channelCloud),
                    selectedIndex = channelIndex,
                    onSelect = onChannelChange,
                )
                val connect: (String) -> Unit = { target ->
                    addingDevice = false
                    onConnectManual(target)
                }
                when (channelIndex) {
                    2 -> {
                        Text(Str.featureCloudDesc, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.agent567Extra.secondaryText)
                        PrimaryActionButton(text = Str.useCloudAi, onClick = {
                            addingDevice = false
                            onUseCloud()
                        })
                    }
                    1 -> {
                        val openScanner = rememberOpenPairingScanner(connect)
                        Text(Str.welcomeTaskDesktopDesc, style = MaterialTheme.typography.bodyMedium)
                        SecondaryOutlineButton(
                            text = Str.scanDesktop,
                            onClick = openScanner,
                            leadingIcon = { Icon(Icons.Default.QrCodeScanner, contentDescription = null) },
                        )
                    }
                    else -> {
                        Text(Str.manualDesktopHint, style = MaterialTheme.typography.bodyMedium)
                        Agent567TextField(
                            value = host,
                            singleLine = true,
                            onValueChange = { host = it },
                            modifier = Modifier.fillMaxWidth(),
                            placeholder = { Text(Str.lanAddressHint) },
                            trailingIcon = {
                                PairingScannerButton(onScanned = { value ->
                                    if (value.startsWith("vetta://pair") || value.startsWith("agent567://pair")) {
                                        connect(value)
                                    } else {
                                        host = value
                                    }
                                })
                            },
                        )
                        PrimaryActionButton(
                            text = Str.connectAction,
                            onClick = { connect(host.trim()) },
                            enabled = host.isNotBlank(),
                        )
                    }
                }
            }
        }
    }
}

internal fun duplicateDeviceLabels(devices: List<DesktopDevice>): Map<String, String> = buildMap {
    for (group in devices.groupBy { it.name }.values) {
        if (group.size < 2) continue
        for ((suffix, matches) in group.groupBy { it.id.takeLast(6) }) {
            matches.sortedBy { it.id }.forEachIndexed { index, device ->
                put(device.id, if (matches.size == 1) "ID $suffix" else "ID $suffix · ${index + 1}")
            }
        }
    }
}

internal fun List<DesktopDevice>.withDistinctDeviceNames(): List<DesktopDevice> {
    val labels = duplicateDeviceLabels(this)
    if (labels.isEmpty()) return this
    return map { device ->
        val label = labels[device.id]
        if (label == null) device else device.copy(name = "${device.name} · $label")
    }
}

@Composable
internal fun DesktopTargetPicker(
    devices: List<DesktopDevice>,
    selectedDeviceId: String?,
    enabled: Boolean = true,
    onSelectDevice: (String) -> Unit,
) {
    val labels = remember(devices) { duplicateDeviceLabels(devices) }
    for (candidate in devices) {
        val selected = candidate.id == selectedDeviceId
        val online = candidate.status == DeviceStatus.Online
        Row(
            modifier = Modifier.fillMaxWidth().selectable(
                selected = selected,
                enabled = online && enabled,
                role = Role.RadioButton,
                onClick = { onSelectDevice(candidate.id) },
            ).heightIn(min = 48.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            DeviceSummary(candidate, labels[candidate.id], Modifier.weight(1f).padding(vertical = 8.dp, horizontal = 4.dp))
            RadioButton(selected = selected, enabled = online && enabled, onClick = null)
        }
    }
}

@Composable
private fun DeviceSummary(device: DesktopDevice, label: String?, modifier: Modifier) {
    val status = when (device.status) {
        DeviceStatus.Online -> Str.online
        DeviceStatus.Connecting -> Str.draftHandoffDeviceConnecting
        DeviceStatus.Offline -> Str.offline
    }
    val secondary = MaterialTheme.agent567Extra.secondaryText
    Column(modifier, verticalArrangement = Arrangement.spacedBy(3.dp)) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(device.name, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
            if (label != null) {
                Text(label, modifier = Modifier.align(Alignment.CenterVertically), style = MaterialTheme.typography.bodySmall, color = secondary)
            }
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                StatusDot(online = device.status == DeviceStatus.Online)
                Text(status, style = MaterialTheme.typography.bodySmall, color = secondary)
            }
            Text(device.osLabel.ifBlank { Str.desktopDevice }, style = MaterialTheme.typography.bodySmall, color = secondary)
            if (device.temporary) Text(Str.temporaryDesktop, style = MaterialTheme.typography.bodySmall, color = secondary)
        }
    }
}

@Composable
private fun DeviceRow(
    device: DesktopDevice,
    label: String?,
    first: Boolean,
    last: Boolean,
    onClick: () -> Unit,
    onContinue: ((String, String) -> Unit)?,
    warning: String?,
) {
    val top = if (first) 22.dp else 0.dp
    val bottom = if (last) 22.dp else 0.dp
    Column(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(top, top, bottom, bottom))
            .background(MaterialTheme.colorScheme.surface),
    ) {
        if (!first) {
            HorizontalDivider(Modifier.padding(start = 68.dp), thickness = Dp.Hairline, color = MaterialTheme.colorScheme.outlineVariant)
        }
        Row(
            Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick)
                .padding(horizontal = 12.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            MobileIconTile(Icons.Default.Computer)
            Column(Modifier.weight(1f)) {
                DeviceSummary(device, label, Modifier.fillMaxWidth())
                if (warning != null) {
                    Text(warning, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                }
            }
            Icon(Icons.Default.ChevronRight, contentDescription = null, modifier = Modifier.size(20.dp), tint = MaterialTheme.agent567Extra.secondaryText)
        }
        val active = device.activeConversation
        if (onContinue != null && device.status == DeviceStatus.Online && active != null) {
            TextButton(onClick = { onContinue(device.id, active.id) }, modifier = Modifier.padding(start = 54.dp, end = 12.dp)) {
                val action = when (active.status) {
                    "waiting" -> Str.desktopWaiting
                    "running" -> Str.desktopRunning
                    "failed", "interrupted" -> Str.desktopFailed
                    else -> Str.desktopOpenConversation
                }
                Text("$action · ${active.title}", maxLines = 2, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DeviceDetailScreen(
    device: DesktopDevice,
    autoRequestDesktopScreen: Boolean,
    onBack: () -> Unit,
    onDisconnect: () -> Unit,
    onNewChat: () -> Unit,
    onOpenCapabilities: () -> Unit,
    onReconnect: (() -> Unit)? = null,
    identityWarning: Boolean = false,
) {
    var confirmingRemoval by remember(device.id) { mutableStateOf(false) }
    var desktopPreviewRequested by remember(device.id) { mutableStateOf(autoRequestDesktopScreen) }
    var desktopPreviewPhase by remember(device.id) { mutableStateOf(RemotePreviewPhase.Waiting) }
    val resetOverlayPositions = org.agent567.android.ui.remote.rememberResetRemoteOverlayPositions()
    var positionsRestored by remember(device.id) { mutableStateOf(false) }
    androidx.compose.runtime.LaunchedEffect(positionsRestored) {
        if (positionsRestored) { kotlinx.coroutines.delay(2500); positionsRestored = false }
    }
    val desktopTarget = remoteDesktopViewerTarget(device.host)
    val statusLabel =
        when (device.status) {
            DeviceStatus.Online -> Str.deviceConnected
            DeviceStatus.Connecting -> Str.connectingDesktop
            DeviceStatus.Offline -> Str.disconnected
        }
    if (confirmingRemoval) {
        Agent567ConfirmDialog(
            title = "移除设备？",
            message = if (device.temporary) "将结束与「${device.name}」的临时连接。"
                else "将断开与「${device.name}」的连接，并删除本机上的配对记录。再次连接需要重新配对。",
            confirmLabel = "确认移除",
            onConfirm = {
                confirmingRemoval = false
                onDisconnect()
            },
            onDismiss = { confirmingRemoval = false },
            destructive = true,
        )
    }
    Scaffold(
        containerColor = MaterialTheme.agent567Extra.pageBackground,
        topBar = {
            TopAppBar(
                title = { Text(device.name, style = MaterialTheme.typography.titleLarge, maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis) },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = Str.back)
                    }
                },
                colors =
                    TopAppBarDefaults.topAppBarColors(
                        containerColor = MaterialTheme.agent567Extra.pageBackground,
                    ),
            )
        },
    ) { padding ->
        Column(
            Modifier
                .padding(padding)
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(16.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                StatusChip(text = statusLabel, positive = device.status == DeviceStatus.Online)
                Spacer(Modifier.width(12.dp))
                Text(device.osLabel, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.agent567Extra.secondaryText, modifier = Modifier.weight(1f))
            }
            if (device.temporary) {
                Spacer(Modifier.height(8.dp))
                Text(Str.temporaryDesktopHint, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.agent567Extra.secondaryText)
            } else if (device.status == DeviceStatus.Offline && onReconnect != null) {
                if (identityWarning) {
                    Spacer(Modifier.height(8.dp))
                    Text(Str.remotePairingChangedHint, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                }
                Spacer(Modifier.height(12.dp))
                PrimaryActionButton(text = Str.remoteReconnect, onClick = onReconnect)
            }
            Spacer(Modifier.height(12.dp))
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Metric(Str.duration, device.connectedDuration ?: Str.notAvailable)
                Metric(Str.latency, device.latencyMs?.let { "${it}ms" } ?: Str.notAvailable)
            }

            Spacer(Modifier.height(20.dp))
            Agent567Card {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Column(Modifier.weight(1f)) {
                        Text(Str.deviceConversationTitle, style = MaterialTheme.typography.titleSmall)
                        Text(Str.deviceConversationHint, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.agent567Extra.secondaryText)
                    }
                    FilledTonalButton(
                        onClick = onNewChat,
                        enabled = device.status == DeviceStatus.Online,
                        modifier = Modifier.heightIn(min = 48.dp),
                        contentPadding = PaddingValues(horizontal = 14.dp),
                        shape = MaterialTheme.shapes.medium,
                    ) { Text(Str.startConversation, maxLines = 1) }
                }
            }

            AnimatedVisibility(
                visible = desktopTarget != null,
                enter = fadeIn(),
                exit = fadeOut(),
            ) {
                desktopTarget?.let {
                    Column {
                        Spacer(Modifier.height(20.dp))
                        Agent567Card {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(Str.desktopPreview, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                                if (desktopPreviewRequested) {
                                    TextButton(onClick = { desktopPreviewRequested = false }) {
                                        Text(when (desktopPreviewPhase) {
                                            RemotePreviewPhase.Waiting -> Str.cancel
                                            RemotePreviewPhase.Failed -> Str.remoteClosePreview
                                            RemotePreviewPhase.Ready -> Str.mobileStopPreview
                                        })
                                    }
                                }
                            }
                            if (!desktopPreviewRequested) {
                                Text(
                                    Str.mobilePreviewHint,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.agent567Extra.secondaryText,
                                )
                                Spacer(Modifier.height(8.dp))
                                SecondaryOutlineButton(text = Str.mobileRequestPreview, onClick = { desktopPreviewPhase = RemotePreviewPhase.Waiting; desktopPreviewRequested = true }, enabled = device.status == DeviceStatus.Online)
                            } else {
                                RemoteDesktopSurface(
                                    target = it.url,
                                    deviceId = device.id,
                                    modifier = Modifier.fillMaxWidth(),
                                    onExit = { desktopPreviewRequested = false },
                                    onStateChange = { desktopPreviewPhase = it },
                                )
                            }
                            TextButton(onClick = { resetOverlayPositions(); positionsRestored = true }) {
                                Text(if (positionsRestored) Str.remotePositionsRestored else Str.remoteRestorePositions)
                            }
                        }
                    }
                }
            }

            Spacer(Modifier.height(20.dp))
            Agent567Card {
                ListRow(title = Str.mobileCapabilities, subtitle = Str.deviceCapabilitiesHint, trailing = { Icon(Icons.Default.ChevronRight, contentDescription = null) }, onClick = onOpenCapabilities, showDivider = false)
            }
            if (!device.cpu.isNullOrBlank() || !device.ram.isNullOrBlank()) {
                Spacer(Modifier.height(20.dp))
                SectionHeader(title = Str.systemInfo)
                Agent567Card {
                    device.cpu?.takeIf { it.isNotBlank() }?.let { SystemInfoRow(Str.processor, it) }
                    device.ram?.takeIf { it.isNotBlank() }?.let { SystemInfoRow(Str.memory, it) }
                }
            }

            Spacer(Modifier.height(20.dp))
            TextButton(onClick = { confirmingRemoval = true }, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) {
                Text("移除设备", color = MaterialTheme.colorScheme.error)
            }
            Spacer(Modifier.height(24.dp))
        }
    }

}

@Composable
private fun Metric(label: String, value: String) {
    Column {
        Text(label, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.agent567Extra.secondaryText)
        Text(value, style = MaterialTheme.typography.titleMedium)
    }
}

@Composable
private fun SystemInfoRow(label: String, value: String?) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(vertical = 12.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.agent567Extra.secondaryText, modifier = Modifier.weight(.35f))
        Text(value ?: Str.notAvailable, style = MaterialTheme.typography.bodySmall, textAlign = androidx.compose.ui.text.style.TextAlign.End, modifier = Modifier.weight(.65f))
    }
}
