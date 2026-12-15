package org.agent567.android.ui.remote

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.unit.dp
import org.agent567.android.domain.remote.RemoteScreenStage
import org.agent567.android.domain.remote.RemoteStreamStats
import org.agent567.android.domain.remote.RemoteVideoPreference
import org.agent567.android.ui.components.FilterChipRow
import org.agent567.android.ui.i18n.Str
import kotlin.math.roundToInt

internal fun RemoteScreenStage.label(): String = when (this) {
    RemoteScreenStage.Connecting -> Str.remoteStageConnecting
    RemoteScreenStage.WaitingForScreen -> Str.remoteStageWaiting
    RemoteScreenStage.Negotiating -> Str.remoteStageNegotiating
    RemoteScreenStage.WaitingForFrame -> Str.remoteWaitingFirstFrame
    RemoteScreenStage.Receiving -> Str.remoteStageReceiving
    RemoteScreenStage.Reconnecting -> Str.remoteStageRecovering
    RemoteScreenStage.Ended -> Str.remoteStageEnded
}

internal fun RemoteVideoPreference.label(): String = when (this) {
    RemoteVideoPreference.Auto -> Str.remoteVideoAuto
    RemoteVideoPreference.Smooth -> Str.remoteVideoSmooth
    RemoteVideoPreference.Clear -> Str.remoteVideoClear
}

/** Whitelist only transport measurements; never include signaling exceptions or target URLs. */
private data class Measurement(val name: String, val value: String?, val detail: Boolean = false)

private fun connectionMeasurements(stats: RemoteStreamStats?): List<Measurement> {
    fun measured(value: Double?, unit: String) = value?.takeIf { it.isFinite() && it >= 0 && it < Int.MAX_VALUE }
        ?.let { "${it.roundToInt()} $unit" }
    return listOf(
        Measurement(Str.remoteRoundTrip, measured(stats?.roundTripMs, "ms")),
        Measurement(Str.remoteFrameRate, measured(stats?.framesPerSecond, "FPS")),
        Measurement(Str.remoteResolution, if (stats?.frameWidth != null && stats.frameWidth > 0 && stats.frameHeight != null && stats.frameHeight > 0) {
            "${stats.frameWidth} × ${stats.frameHeight}"
        } else null),
        Measurement(Str.remoteJitter, measured(stats?.jitterBufferMs, "ms"), detail = true),
        Measurement(Str.remoteDecode, measured(stats?.decodeMs, "ms"), detail = true),
        Measurement(Str.remoteReceiveEstimate, measured(stats?.pictureDelayMs, "ms"), detail = true),
    )
}

@Composable
internal fun RemoteConnectionPanel(
    stage: RemoteScreenStage,
    stats: RemoteStreamStats?,
    inputEnabled: Boolean,
    preference: RemoteVideoPreference,
    preferenceSupported: Boolean,
    onPreference: (RemoteVideoPreference) -> Boolean,
    onReconnect: () -> Unit,
    onDismiss: () -> Unit,
) {
    val clipboard = LocalClipboardManager.current
    var expanded by remember { mutableStateOf(false) }
    var feedback by remember(preferenceSupported, stage) { mutableStateOf<String?>(null) }
    val measurements = connectionMeasurements(stats)
    val route = when (stats?.route) {
        RemoteStreamStats.Route.Lan -> Str.remoteHostRoute
        RemoteStreamStats.Route.Internet -> Str.remoteOtherDirectRoute
        RemoteStreamStats.Route.Relayed -> Str.remoteRelayedRoute
        null -> Str.remoteRouteChecking
    }
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(
            modifier = Modifier.padding(12.dp).widthIn(max = 660.dp),
            shape = MaterialTheme.shapes.extraLarge,
            color = MaterialTheme.colorScheme.surfaceContainer,
        ) {
            Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(Str.connectionStatus, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                    TextButton(onClick = { onDismiss(); onReconnect() }) { Text(Str.remoteReconnect) }
                    IconButton(onClick = onDismiss) { Icon(Icons.Default.Close, Str.close) }
                }
                HorizontalDivider()
                BoxWithConstraints(Modifier.weight(1f, fill = false)) {
                    FlowRow(
                        modifier = Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(vertical = 8.dp),
                        maxItemsInEachRow = if (maxWidth >= 480.dp) 2 else 1,
                        horizontalArrangement = Arrangement.spacedBy(20.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(stage.label(), style = MaterialTheme.typography.titleSmall)
                            FlowRow(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                Text(route, style = MaterialTheme.typography.bodySmall)
                                Text(if (inputEnabled) Str.remoteControlGranted else Str.viewOnly, style = MaterialTheme.typography.bodySmall)
                            }
                            Text(Str.remoteVideoPreference, style = MaterialTheme.typography.titleSmall)
                            val options = RemoteVideoPreference.entries
                            FilterChipRow(
                                options = options.map { it.label() },
                                selectedIndex = options.indexOf(preference),
                                isEnabled = { preferenceSupported },
                                onSelect = { index ->
                                    feedback = if (onPreference(options[index])) Str.remoteVideoSent else Str.remoteVideoPending
                                },
                            )
                            if (!preferenceSupported) Text(Str.remoteVideoUnsupported, style = MaterialTheme.typography.bodySmall)
                            feedback?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
                        }
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            measurements.forEach { measurement ->
                                if (measurement.detail || (measurement.value == null && !expanded)) return@forEach
                                MeasurementRow(measurement)
                            }
                            TextButton(
                                onClick = { expanded = !expanded },
                                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                            ) {
                                Text(Str.remoteConnectionDetails, Modifier.weight(1f))
                                Icon(if (expanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore, null)
                            }
                            if (expanded) {
                                measurements.filter { it.detail }.forEach { MeasurementRow(it) }
                                Text(Str.remoteEstimateHint, style = MaterialTheme.typography.bodySmall)
                                if (preferenceSupported) Text(Str.remoteVideoHint, style = MaterialTheme.typography.bodySmall)
                            }
                            TextButton(onClick = {
                                clipboard.setText(AnnotatedString(buildString {
                                    appendLine("567 Agent screen diagnostics v1")
                                    appendLine("stage=${stage.name}; route=${stats?.route?.name ?: "unknown"}; input=$inputEnabled; preference=${preference.wire}")
                                    measurements.forEach { (label, value) -> appendLine("$label: ${value ?: Str.remoteStatsUnavailable}") }
                                }))
                                feedback = Str.remoteDiagnosticsCopied
                            }, modifier = Modifier.heightIn(min = 48.dp)) { Text(Str.remoteCopyDiagnostics) }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun MeasurementRow(measurement: Measurement) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(measurement.name, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
        Text(measurement.value ?: Str.remoteStatsUnavailable, style = MaterialTheme.typography.bodySmall)
    }
}
