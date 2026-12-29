package org.agent567.android.ui.chat

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import org.agent567.android.core.model.LlmModel
import org.agent567.android.core.model.ModelReasoningOption
import org.agent567.android.core.model.ModelReferenceCapabilities
import org.agent567.android.ui.formatting.formatTokenCount

internal fun reasoningLabel(level: String): String = when (level) {
    "none", "off" -> "关闭"
    "minimal" -> "最低"
    "low" -> "低"
    "medium" -> "中"
    "high" -> "高"
    "xhigh" -> "极高"
    "max" -> "最大"
    else -> level
}

// The desktop may use a gateway identifier as the fallback group. Keep the routing values intact.
internal fun LlmModel.displayGroupName(): String {
    val label = groupName ?: providerName
    if (label != providerName) return label
    return when (label.trim().lowercase()) {
        "vetta-go", "vetta go", "agent567-go" -> "567 API"
        "vetta", "openvetta" -> "567 Agent"
        else -> label
    }
}

internal fun LlmModel.displayNameWithEffort(): String = selectedReasoningLevel?.let { "$name · 思考${reasoningLabel(it)}" } ?: name

internal fun LlmModel.capabilitySummary(): String? = buildList {
    contextWindow?.let { add("上下文 ${formatTokenCount(it)}") }
    if (reasoning) add(if (reasoningLevels.isEmpty()) "深度推理" else "可调思考")
    if ("image" in input) add("识图")
    if (supportsOfficeInput) add("Office 原件")
    if (tools == true) add("工具调用")
    if (tools == false) add("不支持工具")
    addAll(tags.take(3))
}.distinct().joinToString(" · ").ifBlank { null }

internal fun LlmModel.capabilityReference(reference: ModelReferenceCapabilities?): ModelReferenceCapabilities {
    val base = reference ?: ModelReferenceCapabilities(sourceUrl = "")
    val choices = when {
        !reasoning -> null
        reasoningLevels.isNotEmpty() -> listOf(ModelReasoningOption("effort", reasoningLevels))
        else -> base.reasoningOptions?.filterNot { it.type == "effort" }
    }
    return base.copy(
        input = input.ifEmpty { null }, output = output.ifEmpty { null }, tools = tools,
        reasoning = reasoning.takeIf { it || base.reasoning != null }, reasoningOptions = choices,
    )
}

@Composable
internal fun ReasoningSelector(model: LlmModel, enabled: Boolean, onSelect: (LlmModel, String?) -> Unit) {
    if (!model.reasoning || model.reasoningLevels.isEmpty()) return
    Column(Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp)) {
        Text("思考强度 · ${model.name}", style = MaterialTheme.typography.titleSmall)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            FilterChip(
                selected = model.selectedReasoningLevel == null,
                onClick = { onSelect(model, null) },
                enabled = enabled,
                label = { Text("跟随模型默认") },
            )
            model.reasoningLevels.forEach { level ->
                FilterChip(
                    selected = level == model.selectedReasoningLevel,
                    onClick = { onSelect(model, level) },
                    enabled = enabled,
                    label = { Text(reasoningLabel(level)) },
                )
            }
        }
    }
}
