package org.agent567.android.ui.remote

import org.agent567.android.ui.i18n.Str
import org.agent567.android.ui.components.FilterChipRow
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ChevronLeft
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.FitScreen
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.DragHandle
import androidx.compose.material.icons.filled.Keyboard
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import android.view.WindowManager
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
internal fun RemoteImmersiveWindow() {
    val view = LocalView.current
    DisposableEffect(view) {
        val window = (view.parent as? DialogWindowProvider)?.window
        val controller = window?.let { WindowCompat.getInsetsController(it, view) }
        val previousSoftInputMode = window?.attributes?.softInputMode
        window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING)
        controller?.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        controller?.hide(WindowInsetsCompat.Type.systemBars())
        onDispose {
            controller?.show(WindowInsetsCompat.Type.systemBars())
            window?.let { it.setSoftInputMode(previousSoftInputMode ?: WindowManager.LayoutParams.SOFT_INPUT_ADJUST_UNSPECIFIED) }
        }
    }
}

@Composable
internal fun RemoteControlSurface(
    shape: Shape = MaterialTheme.shapes.large,
    content: @Composable () -> Unit,
) {
    Surface(
        shape = shape,
        color = MaterialTheme.colorScheme.surfaceContainer.copy(alpha = .92f),
        contentColor = MaterialTheme.colorScheme.onSurface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.onSurface.copy(alpha = .14f)),
        content = content,
    )
}

/** Overlay only: expanding controls never changes the video viewport or pointer mapping. */
@Composable
internal fun RemoteFullscreenToolbar(
    relativePointer: Boolean,
    directTouch: Boolean,
    canReset: Boolean,
    stats: String,
    details: String,
    onExit: () -> Unit,
    onDirectTouch: (Boolean) -> Unit,
    onReset: () -> Unit,
    onKeyboard: () -> Unit,
    modifier: Modifier = Modifier,
    onMouseButton: (String) -> Unit = {},
    inputEnabled: Boolean = true,
    onConnectionPanel: (() -> Unit)? = null,
    onMouseHold: (String) -> (() -> Unit)? = { null },
    pointerSpeed: Int = 1,
    onPointerSpeed: ((Int) -> Unit)? = null,
    handleModifier: Modifier = Modifier,
    showMouse: Boolean = false,
    onShowMouse: (Boolean) -> Unit = {},
    useDraft: Boolean = false,
    onUseDraft: ((Boolean) -> Unit)? = null,
    textAvailable: Boolean = true,
    onResetPositions: (() -> Unit)? = null,
    showKeyboardEntry: Boolean = true,
    onToggleKeyboardEntry: (() -> Unit)? = null,
    swipeToScroll: Boolean = true,
    onSwipeToScroll: ((Boolean) -> Unit)? = null,
) {
    var expanded by rememberSaveable { mutableStateOf(false) }
    var help by remember { mutableStateOf(false) }
    var chooseInput by remember { mutableStateOf(false) }
    var statistics by remember { mutableStateOf(false) }
    var more by remember { mutableStateOf(false) }
    LaunchedEffect(inputEnabled) {
        if (!inputEnabled) chooseInput = false
    }
    Box(modifier, contentAlignment = Alignment.CenterEnd) {
        if (!expanded) {
            RemoteControlSurface(CircleShape) {
                if (inputEnabled) {
                    IconButton(onClick = { expanded = true }, modifier = handleModifier.size(48.dp)) {
                        Icon(Icons.Default.ChevronLeft, Str.remoteExpandControls)
                    }
                } else {
                    Row(
                        modifier = handleModifier
                            .heightIn(min = 48.dp)
                            .clip(CircleShape)
                            .clickable(onClick = { expanded = true })
                            .semantics(mergeDescendants = true) {
                                contentDescription = "${Str.remoteExpandControls} · ${Str.viewOnly}"
                                role = Role.Button
                            }
                            .padding(start = 12.dp, end = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Icon(Icons.Default.Visibility, contentDescription = null, modifier = Modifier.size(16.dp))
                        Text(Str.viewOnly, style = MaterialTheme.typography.labelMedium, maxLines = 1)
                        Icon(Icons.Default.ChevronLeft, contentDescription = null)
                    }
                }
            }
        } else RemoteControlSurface {
            BoxWithConstraints(Modifier.padding(horizontal = 4.dp)) {
                val compact = inputEnabled && maxHeight >= 96.dp && maxWidth < (if (canReset) 448.dp else 400.dp)
                val pointerButtons: @Composable () -> Unit = {
                    IconButton(onClick = { expanded = false; onKeyboard() }) {
                        Icon(Icons.Default.Keyboard, Str.remoteSystemKeyboard)
                    }
                    RemoteMouseButton(Str.remoteLeftButton, true, { onMouseButton("left") }, { onMouseHold("left") })
                    RemoteMouseButton(Str.remoteRightButton, true, { onMouseButton("right") }, { onMouseHold("right") })
                }
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Row(Modifier.weight(1f, fill = false).horizontalScroll(rememberScrollState()), verticalAlignment = Alignment.CenterVertically) {
                            if (inputEnabled) {
                                TextButton(onClick = { chooseInput = true }, modifier = Modifier.heightIn(min = 48.dp)
                                    .semantics { onClick(label = Str.remoteChooseInput, action = null) }) {
                                    Text(if (relativePointer || !directTouch) Str.remoteTrackpad else Str.remoteTouch,
                                        style = MaterialTheme.typography.labelLarge, maxLines = 1)
                                    Icon(Icons.Default.ExpandMore, null, Modifier.size(18.dp))
                                }
                                if (!compact) pointerButtons()
                            } else {
                                Row(
                                    Modifier.padding(start = 8.dp, end = 4.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    Icon(Icons.Default.Visibility, contentDescription = null, modifier = Modifier.size(16.dp))
                                    Text(Str.viewOnly, style = MaterialTheme.typography.labelLarge, maxLines = 1)
                                }
                            }
                        }
                        if (canReset) IconButton(modifier = Modifier.size(48.dp), onClick = { expanded = false; onReset() }) {
                            Icon(Icons.Default.FitScreen, Str.remoteFitScreen)
                        }
                        Box {
                            IconButton(onClick = { more = true }) { Icon(Icons.Default.MoreVert, Str.remoteMoreControls) }
                            DropdownMenu(expanded = more, onDismissRequest = { more = false }) {
                                if (inputEnabled && onUseDraft != null) DropdownMenuItem(text = { Column {
                                    Text(Str.remoteUseDraft)
                                    Text(if (!textAvailable) Str.remoteTextInputUpdate else Str.remoteUseDraftHint, style = MaterialTheme.typography.labelSmall)
                                } },
                                    leadingIcon = { Checkbox(checked = useDraft || !textAvailable, onCheckedChange = null) },
                                    enabled = textAvailable, onClick = { more = false; onUseDraft(!useDraft) })
                                if (inputEnabled && onToggleKeyboardEntry != null) DropdownMenuItem(
                                    text = { Text(if (showKeyboardEntry) Str.remoteHideKeyboardEntry else Str.remoteShowKeyboardEntry) },
                                    onClick = { more = false; onToggleKeyboardEntry() })
                                if (onResetPositions != null) DropdownMenuItem(text = { Text(Str.remoteRestorePositions) },
                                    onClick = { more = false; onResetPositions() })
                                DropdownMenuItem(
                                    text = { Text(if (stats == Str.connectionStatus) stats else "${Str.connectionStatus} · $stats") },
                                    onClick = {
                                        more = false
                                        if (onConnectionPanel != null) onConnectionPanel() else statistics = true
                                    },
                                )
                                DropdownMenuItem(text = { Text(Str.remoteHelp) }, onClick = { more = false; help = true })
                                HorizontalDivider()
                                DropdownMenuItem(text = { Text(Str.exitRemoteDesktopFullscreen) }, onClick = { more = false; onExit() })
                            }
                        }
                        IconButton(onClick = { expanded = false }, modifier = handleModifier.size(48.dp)) { Icon(Icons.Default.ChevronRight, Str.collapse) }
                    }
                    if (compact) {
                        Row(
                            Modifier.horizontalScroll(rememberScrollState()),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) { pointerButtons() }
                    }
                }
            }
        }
    }
    if (chooseInput) AlertDialog(onDismissRequest = { chooseInput = false }, title = { Text(Str.remoteChooseInput) }, text = {
        Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            val tabletSelected = directTouch && !relativePointer
            if (relativePointer) Text(Str.remoteDirectUnavailable, style = MaterialTheme.typography.bodySmall)
            FilterChipRow(
                options = listOf(Str.remoteTrackpad, Str.remoteTouch),
                selectedIndex = if (tabletSelected) 1 else 0,
                isEnabled = { it == 0 || !relativePointer },
                onSelect = {
                    // Selecting the only available mode must not replace a saved tablet preference.
                    if (inputEnabled && !relativePointer) onDirectTouch(it == 1)
                    chooseInput = false
                },
            )
            if (!relativePointer) Text(
                if (tabletSelected) Str.remoteTouchOption else Str.remoteTrackpadOption,
                style = MaterialTheme.typography.bodySmall,
            )
            if (tabletSelected && onSwipeToScroll != null) {
                Row(Modifier.fillMaxWidth().heightIn(min = 48.dp)
                    .toggleable(swipeToScroll, role = Role.Checkbox, onValueChange = onSwipeToScroll),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Checkbox(checked = swipeToScroll, onCheckedChange = null)
                    Column {
                        Text(Str.remoteSwipeScroll)
                        Text(if (swipeToScroll) Str.remoteSwipeScrollHint else Str.remoteSwipeDragHint,
                            style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
            Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(showMouse, role = Role.Checkbox, onValueChange = onShowMouse),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Checkbox(checked = showMouse, onCheckedChange = null)
                Text(Str.remoteFloatingMouse)
            }
            if (!tabletSelected && onPointerSpeed != null) {
                HorizontalDivider()
                Text(Str.remotePointerSpeed, style = MaterialTheme.typography.labelLarge)
                Row(Modifier.horizontalScroll(rememberScrollState()).selectableGroup(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    listOf(Str.remotePointerPrecise, Str.remotePointerStandard, Str.remotePointerFast).forEachIndexed { index, label ->
                        FilterChip(selected = pointerSpeed == index, onClick = { onPointerSpeed(index) }, label = { Text(label) })
                    }
                }
            }
        }
    }, confirmButton = { TextButton(onClick = { chooseInput = false }, modifier = Modifier.heightIn(min = 48.dp)) { Text(Str.close) } })
    if (help) AlertDialog(onDismissRequest = { help = false }, title = { Text(Str.remoteHelp) }, text = {
        val trackpad = relativePointer || !directTouch
        Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (inputEnabled) {
                Text("${Str.remoteHelpComputer} · ${if (trackpad) Str.remoteTrackpad else Str.remoteTouch}",
                    Modifier.semantics { heading() }, style = MaterialTheme.typography.titleSmall)
                Text(when {
                    trackpad -> Str.remoteTrackpadHelp
                    swipeToScroll -> Str.remoteSwipeHelp
                    else -> Str.remoteTouchHelp
                })
                Text(Str.remoteHelpScroll)
            } else Text(Str.remoteHelpViewOnly)
            Text(Str.remoteHelpLocal, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleSmall)
            Text(Str.remoteHelpLocalGestures)
        }
    }, confirmButton = { TextButton(onClick = { help = false }, modifier = Modifier.heightIn(min = 48.dp)) { Text(Str.remoteGotIt) } },
        dismissButton = if (inputEnabled) ({ TextButton(onClick = { help = false; chooseInput = true }) { Text(Str.remoteChooseInput) } }) else null)
    if (statistics) AlertDialog(onDismissRequest = { statistics = false }, title = { Text(Str.connectionStatus) }, text = { Text(details.ifBlank { stats }) }, confirmButton = { TextButton(onClick = { statistics = false }, modifier = Modifier.heightIn(min = 48.dp)) { Text(Str.close) } })
}

@Composable
internal fun RemoteFloatingKeyboard(grip: Modifier, onOpen: () -> Unit) {
    RemoteControlSurface {
        Row(verticalAlignment = Alignment.CenterVertically) {
            RemoteKeyboardGrip(grip)
            IconButton(onClick = onOpen) { Icon(Icons.Default.Keyboard, Str.remoteSystemKeyboard) }
        }
    }
}

@Composable
internal fun RemoteFloatingMouse(grip: Modifier, onClick: (String) -> Unit, onHold: (String) -> (() -> Unit)?, onScroll: (Float) -> Unit) {
    var expanded by rememberSaveable { mutableStateOf(false) }
    RemoteControlSurface {
        if (!expanded) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(grip.size(28.dp, 48.dp), contentAlignment = Alignment.Center) {
                    Icon(Icons.Default.DragHandle, Str.remoteMoveMouse)
                }
                RemoteMouseButton(Str.remoteLeftButton, true, { onClick("left") }, { onHold("left") }, leftFace = true)
                Box(
                    Modifier
                        .size(48.dp)
                        .clip(CircleShape)
                        .clickable(role = Role.Button, onClickLabel = Str.remoteFloatingMouse) { expanded = true },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(Icons.Default.ExpandLess, Str.remoteFloatingMouse)
                }
            }
        } else {
            Column(Modifier.horizontalScroll(rememberScrollState())) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(grip.size(48.dp), contentAlignment = Alignment.Center) {
                        Icon(Icons.Default.DragHandle, Str.remoteMoveMouse)
                    }
                    RemoteWheelButton(Str.remoteScrollUp, Icons.Default.KeyboardArrowUp) { onScroll(-RemoteWheelUnit) }
                    IconButton(onClick = { expanded = false }) {
                        Icon(Icons.Default.ExpandMore, Str.collapse)
                    }
                }
                Row {
                    RemoteMouseButton(Str.remoteLeftButton, true, { onClick("left") }, { onHold("left") }, leftFace = true)
                    RemoteWheelButton(Str.remoteScrollDown, Icons.Default.KeyboardArrowDown) { onScroll(RemoteWheelUnit) }
                    RemoteMouseButton(Str.remoteRightButton, true, { onClick("right") }, { onHold("right") }, leftFace = false)
                }
            }
        }
    }
}

@Composable
private fun RemoteWheelButton(label: String, icon: ImageVector, scroll: () -> Unit) {
    val scope = rememberCoroutineScope()
    val currentScroll by rememberUpdatedState(scroll)
    RemoteHoldButton(label, true, scroll, hold = {
        currentScroll()
        val repeat = scope.launch {
            while (true) {
                delay(100)
                currentScroll()
            }
        }
        val release: () -> Unit = { repeat.cancel() }
        release
    }) { held ->
        Icon(icon, null, tint = if (held) MaterialTheme.colorScheme.tertiary else LocalContentColor.current)
    }
}
