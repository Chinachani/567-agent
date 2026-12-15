package org.agent567.android.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import org.agent567.android.ui.navigation.PlatformBackHandler
import org.agent567.android.ui.theme.agent567Extra

private enum class DemoStage { Draft, Approval, Allowed, Denied }

private const val DemoMessage = "明天上午订会议室，下午发邀请。帮我整理成清单并保存。"

@Composable
internal fun MobileTourDemo(
    onPrevious: () -> Unit,
    onNext: () -> Unit,
    onSkip: () -> Unit,
) {
    var stage by remember { mutableStateOf(DemoStage.Draft) }
    // 发送后从回复开始阅读，审批和重新选择时保留当前位置。
    val scroll = remember(stage == DemoStage.Draft) { ScrollState(0) }
    val extra = MaterialTheme.agent567Extra
    val type = MaterialTheme.typography
    PlatformBackHandler(enabled = true, onBack = onPrevious)

    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.surface) {
        Column(Modifier.safeDrawingPadding(), horizontalAlignment = Alignment.CenterHorizontally) {
            Row(
                Modifier.widthIn(max = 640.dp).fillMaxWidth().padding(horizontal = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                TextButton(onClick = onPrevious, contentPadding = PaddingValues(horizontal = 4.dp)) { Text("上一步") }
                Text(
                    "模拟对话",
                    modifier = Modifier.weight(1f).semantics { heading() },
                    style = type.titleMedium,
                    textAlign = TextAlign.Center,
                )
                TextButton(onClick = onSkip, contentPadding = PaddingValues(horizontal = 4.dp)) { Text("跳过") }
            }
            HorizontalDivider(color = extra.border)
            Column(
                modifier = Modifier.weight(1f).widthIn(max = 600.dp).fillMaxWidth()
                    .verticalScroll(scroll)
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.SpaceBetween,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text("仅在本机演示，不消耗额度", color = extra.secondaryText, style = type.bodySmall)
                if (stage == DemoStage.Draft) {
                    Column(
                        Modifier.padding(vertical = 20.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Agent567BrandIcon(Modifier.size(52.dp))
                        Text("试着发一条消息", style = type.headlineSmall, textAlign = TextAlign.Center)
                        Text(
                            "点「模拟发送」，让助理帮你整理明天的安排。",
                            style = type.bodyMedium,
                            color = extra.secondaryText,
                            textAlign = TextAlign.Center,
                        )
                    }
                } else {
                    DemoConversation()
                }
                Agent567Card(accentBorder = true) {
                    when (stage) {
                        DemoStage.Draft -> {
                            Text(DemoMessage, style = type.bodyLarge)
                            Spacer(Modifier.height(16.dp))
                            Button(
                                onClick = { stage = DemoStage.Approval },
                                modifier = Modifier.align(Alignment.End).heightIn(min = 48.dp),
                                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 10.dp),
                            ) {
                                Text("模拟发送")
                                Icon(Icons.Default.ArrowUpward, null, Modifier.padding(start = 6.dp).size(20.dp))
                            }
                        }
                        DemoStage.Approval -> {
                            Text("模拟审批", Modifier.semantics { heading() }, style = type.titleSmall, color = extra.amberAccent)
                            Spacer(Modifier.height(8.dp))
                            Text("允许助理创建「明日待办.md」吗？", style = type.bodyLarge)
                            Text("两种选择都不会写入真实文件。", style = type.bodyMedium, color = extra.secondaryText)
                            Spacer(Modifier.height(12.dp))
                            OutlinedButton(
                                onClick = { stage = DemoStage.Allowed },
                                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                            ) { Text("仅允许这一次") }
                            Spacer(Modifier.height(8.dp))
                            OutlinedButton(
                                onClick = { stage = DemoStage.Denied },
                                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                            ) { Text("拒绝") }
                        }
                        DemoStage.Allowed, DemoStage.Denied -> {
                            val allowed = stage == DemoStage.Allowed
                            Text("模拟结果", Modifier.semantics { heading() }, style = type.titleSmall, color = extra.secondaryText)
                            Text(
                                if (allowed) "已模拟保存「明日待办.md」。这次允许只对当前操作生效。"
                                else "已拒绝创建文件，清单只显示在对话里。",
                                modifier = Modifier.padding(vertical = 10.dp).semantics { liveRegion = LiveRegionMode.Polite },
                                style = type.bodyLarge,
                            )
                            Button(onClick = onNext, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) {
                                Text("下一步")
                            }
                            TextButton(onClick = { stage = DemoStage.Approval }, modifier = Modifier.align(Alignment.CenterHorizontally)) {
                                Text("重新选择")
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun DemoConversation() {
    val extra = MaterialTheme.agent567Extra
    Column(Modifier.fillMaxWidth().padding(vertical = 20.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        Surface(
            modifier = Modifier.align(Alignment.End).padding(start = 28.dp),
            shape = RoundedCornerShape(16.dp, 16.dp, 4.dp, 16.dp),
            color = extra.chipBackground,
            border = BorderStroke(1.dp, extra.border),
        ) {
            Text(DemoMessage, Modifier.padding(horizontal = 14.dp, vertical = 9.dp), style = MaterialTheme.typography.bodyLarge)
        }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Agent567BrandIcon(Modifier.size(28.dp))
            Text(
                "明天有两件待办。\n上午　预订会议室\n下午　发送邀请",
                style = MaterialTheme.typography.bodyLarge,
            )
        }
    }
}
