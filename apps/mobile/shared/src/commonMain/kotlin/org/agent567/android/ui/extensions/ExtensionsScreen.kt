package org.agent567.android.ui.extensions

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Code
import androidx.compose.material.icons.filled.Extension
import androidx.compose.material.icons.filled.Language
import androidx.compose.material.icons.filled.Palette
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import org.agent567.android.ui.components.Agent567Card
import org.agent567.android.ui.components.ListRow
import org.agent567.android.ui.components.MobileIconTile
import org.agent567.android.ui.theme.agent567Extra

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ExtensionsScreen(
    registry: org.agent567.android.domain.ability.MobileAbilities,
    projectCount: Int,
    webSearchEnabled: Boolean,
    aiWriteEnabled: Boolean,
    aiExecuteEnabled: Boolean,
    onlineDeviceCount: Int,
    onBack: () -> Unit,
    onOpenWorkspace: () -> Unit,
    onOpenDevices: () -> Unit,
    onOpenSettings: () -> Unit,
    onWebSearchEnabled: (Boolean) -> Unit,
) {
    Scaffold(
        containerColor = MaterialTheme.agent567Extra.pageBackground,
        topBar = {
            TopAppBar(
                title = { Text("插件与能力") },
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "返回") } },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.agent567Extra.pageBackground),
            )
        },
    ) { padding ->
        val scroll = key(registry.accountKey()) { rememberScrollState() }
        Column(
            Modifier.padding(padding).fillMaxSize().verticalScroll(scroll).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            MobileAbilityPanel(registry, onInstalled = { scroll.scrollTo(0) })
            Agent567Card(contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp)) {
                ListRow(
                    title = "手机开发工具",
                    subtitle = "$projectCount 个项目 · 仅限对话绑定的项目\n写入${if (aiWriteEnabled) "已开启" else "已关闭"} · 命令执行${if (aiExecuteEnabled) "已开启" else "已关闭"}",
                    leading = { MobileIconTile(Icons.Default.Code, accent = true) },
                    trailing = { Button(onClick = onOpenWorkspace) { Text("管理") } },
                    onClick = onOpenWorkspace,
                    showDivider = false,
                )
            }
            Agent567Card(contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp)) {
                ListRow(
                    title = "联网搜索",
                    subtitle = "搜索词发给必应，备用 DuckDuckGo",
                    leading = { MobileIconTile(Icons.Default.Language, accent = webSearchEnabled) },
                    trailing = { Switch(checked = webSearchEnabled, onCheckedChange = onWebSearchEnabled) },
                    onClick = { onWebSearchEnabled(!webSearchEnabled) },
                    showDivider = false,
                )
            }
            Agent567Card(contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp)) {
                ListRow(
                    title = "图片生成",
                    subtitle = "支持主模型绘图和直接调用绘图模型",
                    leading = { MobileIconTile(Icons.Default.Palette, accent = true) },
                    trailing = { Icon(Icons.Default.Extension, contentDescription = null, tint = MaterialTheme.agent567Extra.secondaryText) },
                    onClick = onOpenSettings,
                    showDivider = false,
                )
            }
            Agent567Card(contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp)) {
                ListRow(
                    title = "远程电脑能力",
                    subtitle = "$onlineDeviceCount 台设备在线，可使用电脑端工具和会话",
                    leading = { MobileIconTile(Icons.Default.Extension, accent = onlineDeviceCount > 0) },
                    trailing = { Icon(Icons.Default.Settings, contentDescription = null, tint = MaterialTheme.agent567Extra.secondaryText) },
                    onClick = onOpenDevices,
                    showDivider = false,
                )
            }
        }
    }
}
