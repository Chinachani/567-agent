package org.agent567.android.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.ChatBubble
import androidx.compose.material.icons.filled.Code
import androidx.compose.material.icons.filled.Devices
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.Code
import androidx.compose.material.icons.outlined.Devices
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import org.agent567.android.ui.i18n.Str
import org.agent567.android.ui.navigation.MainTab
import org.agent567.android.ui.theme.agent567Extra

private val assistant = TabItem(MainTab.Assistant, Str.tabAssistant, Icons.Default.AutoAwesome, Icons.Default.AutoAwesome)

private val mainTabs =
    listOf(
        TabItem(MainTab.Sessions, Str.tabSessions, Icons.Outlined.ChatBubbleOutline, Icons.Filled.ChatBubble),
        TabItem(MainTab.Programming, Str.tabDevelopment, Icons.Outlined.Code, Icons.Filled.Code),
        TabItem(MainTab.Devices, Str.tabDevices, Icons.Outlined.Devices, Icons.Filled.Devices),
    )

@Composable
fun Agent567BottomBar(
    selected: MainTab,
    onSelect: (MainTab) -> Unit,
    showLabels: Boolean = true,
    modifier: Modifier = Modifier,
    attentionCount: Int = 0,
) {
    Box(
        modifier = modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = 12.dp, vertical = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        Row(
            modifier = Modifier.widthIn(max = if (showLabels) 334.dp else 252.dp).fillMaxWidth().selectableGroup(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            NavigationCapsule {
                NavigationTab(assistant, selected == MainTab.Assistant, { onSelect(MainTab.Assistant) }, showLabels, 0,
                    Modifier.padding(4.dp).width(if (showLabels) 58.dp else 48.dp))
            }
            NavigationCapsule(Modifier.weight(1f)) {
                Row(Modifier.fillMaxWidth().padding(4.dp), verticalAlignment = Alignment.CenterVertically) {
                    mainTabs.forEach { item ->
                        NavigationTab(item, item.tab == selected, { onSelect(item.tab) }, showLabels, attentionCount, Modifier.weight(1f))
                    }
                }
            }
        }
    }
}

@Composable
fun Agent567NavigationRail(
    selected: MainTab,
    onSelect: (MainTab) -> Unit,
    attentionCount: Int = 0,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier.fillMaxHeight()
            .windowInsetsPadding(WindowInsets.systemBars.only(WindowInsetsSides.Start + WindowInsetsSides.Vertical))
            .padding(start = 12.dp, top = 8.dp, bottom = 8.dp)
            .width(72.dp).verticalScroll(rememberScrollState()).selectableGroup(),
        verticalArrangement = Arrangement.spacedBy(10.dp, Alignment.CenterVertically),
    ) {
        NavigationCapsule {
            NavigationTab(assistant, selected == MainTab.Assistant, { onSelect(MainTab.Assistant) }, true, 0,
                Modifier.fillMaxWidth().padding(4.dp))
        }
        NavigationCapsule {
            Column(Modifier.padding(4.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                mainTabs.forEach { item ->
                    NavigationTab(item, item.tab == selected, { onSelect(item.tab) }, true, attentionCount, Modifier.fillMaxWidth())
                }
            }
        }
    }
}

@Composable
private fun NavigationCapsule(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    Surface(
        modifier = modifier,
        shape = CircleShape,
        color = MaterialTheme.colorScheme.surface.copy(alpha = 0.94f),
        border = BorderStroke(0.5.dp, MaterialTheme.colorScheme.onSurface.copy(alpha = 0.10f)),
        shadowElevation = 1.dp,
        content = content,
    )
}

@Composable
private fun NavigationTab(
    item: TabItem,
    selected: Boolean,
    onClick: () -> Unit,
    showLabel: Boolean,
    attentionCount: Int,
    modifier: Modifier,
) {
    val hasAttention = item.tab == MainTab.Sessions && attentionCount > 0
    val colors = MaterialTheme.colorScheme
    val foreground = when {
        selected -> colors.onPrimaryContainer
        item.tab == MainTab.Assistant -> MaterialTheme.agent567Extra.amberAccent
        else -> colors.onSurfaceVariant
    }
    Column(
        modifier = modifier
            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
            .tourTarget(item.tab)
            .clip(CircleShape)
            .background(if (selected) colors.primaryContainer else Color.Transparent)
            .selectable(selected = selected, role = Role.Tab, onClick = onClick)
            .semantics {
                if (hasAttention) stateDescription = "${Str.taskCenterTitle}：$attentionCount"
            }
            .padding(vertical = 4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(2.dp, Alignment.CenterVertically),
    ) {
        Box {
            Icon(
                imageVector = if (selected) item.selectedIcon else item.icon,
                contentDescription = if (showLabel) null else item.label,
                tint = foreground,
                modifier = Modifier.size(22.dp),
            )
            if (hasAttention) {
                Box(
                    Modifier.align(Alignment.TopEnd)
                        .offset(x = 5.dp, y = (-1).dp)
                        .size(7.dp)
                        .background(MaterialTheme.agent567Extra.amberAccent, CircleShape),
                )
            }
        }
        if (showLabel) {
            Text(
                text = item.label,
                color = foreground,
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
            )
        }
    }
}

private data class TabItem(
    val tab: MainTab,
    val label: String,
    val icon: ImageVector,
    val selectedIcon: ImageVector,
)
