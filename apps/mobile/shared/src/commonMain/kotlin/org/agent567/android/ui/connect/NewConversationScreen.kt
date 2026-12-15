package org.agent567.android.ui.connect

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Computer
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import org.agent567.android.domain.device.DesktopDevice
import org.agent567.android.domain.device.DeviceStatus
import org.agent567.android.ui.components.FilterChipRow
import org.agent567.android.ui.components.EmptyState
import org.agent567.android.ui.components.Agent567Card
import org.agent567.android.ui.components.PrimaryActionButton
import org.agent567.android.ui.components.SectionHeader
import org.agent567.android.ui.i18n.Str
import org.agent567.android.ui.theme.agent567Extra

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NewConversationScreen(
    devices: List<DesktopDevice>,
    channelIndex: Int,
    onChannelChange: (Int) -> Unit,
    onBack: () -> Unit,
    onStartDesktop: (deviceId: String) -> Unit,
    onStartCloud: () -> Unit,
    onConnectDesktop: () -> Unit,
) {
    var requestedId by rememberSaveable { mutableStateOf<String?>(null) }
    val firstOnlineId = devices.firstOrNull { it.status == DeviceStatus.Online }?.id
    // Keep the first visible selection even if another computer reconnects ahead of it.
    LaunchedEffect(channelIndex, firstOnlineId) {
        if (channelIndex == 0 && requestedId == null) requestedId = firstOnlineId
    }
    val channels = listOf(Str.pairDesktop, Str.channelCloud)

    Scaffold(
        containerColor = MaterialTheme.agent567Extra.pageBackground,
        topBar = {
            TopAppBar(
                title = { Text(Str.newConversation, style = MaterialTheme.typography.titleLarge) },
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
        Box(Modifier.padding(padding).fillMaxSize(), contentAlignment = Alignment.TopCenter) {
            Column(
                Modifier.widthIn(max = 640.dp).fillMaxWidth()
                    .verticalScroll(rememberScrollState()).padding(16.dp),
            ) {
                FilterChipRow(options = channels, selectedIndex = channelIndex.coerceIn(0, 1), onSelect = onChannelChange)
                Spacer(Modifier.height(16.dp))
                if (channelIndex == 1) {
                    Text(Str.featureCloudDesc, style = MaterialTheme.typography.bodyMedium)
                    Spacer(Modifier.height(8.dp))
                    Text(Str.cloudToolsHint, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.agent567Extra.secondaryText)
                    Spacer(Modifier.height(20.dp))
                    PrimaryActionButton(text = Str.startConversation, onClick = onStartCloud)
                } else if (firstOnlineId == null) {
                    EmptyState(
                        title = Str.noAvailableDesktop,
                        subtitle = Str.noAvailableDesktopHint,
                        icon = Icons.Default.Computer,
                        actionLabel = Str.connectDesktop,
                        onAction = onConnectDesktop,
                        modifier = Modifier.fillMaxWidth().heightIn(min = 240.dp),
                    )
                } else {
                    val selected = devices.firstOrNull { it.id == requestedId && it.status == DeviceStatus.Online }
                    Text(Str.desktopToolsTitle, style = MaterialTheme.typography.titleSmall)
                    Spacer(Modifier.height(4.dp))
                    Text(Str.desktopToolsDesc, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.agent567Extra.secondaryText)
                    Spacer(Modifier.height(16.dp))
                    SectionHeader(title = Str.selectDevice)
                    Agent567Card(contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp)) {
                        DesktopTargetPicker(devices, requestedId, onSelectDevice = { requestedId = it })
                    }
                    if (requestedId != null && selected == null) {
                        Spacer(Modifier.height(8.dp))
                        Text(Str.selectedDesktopUnavailable, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.agent567Extra.secondaryText)
                    }
                    Spacer(Modifier.height(20.dp))
                    PrimaryActionButton(
                        text = Str.startConversation,
                        enabled = selected != null,
                        onClick = { selected?.let { onStartDesktop(it.id) } },
                    )
                }
            }
        }
    }
}
