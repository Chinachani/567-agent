package org.agent567.android.ui.chat

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import org.agent567.android.core.model.ChatQuestion
import org.agent567.android.core.model.ChatQuestionOption
import org.agent567.android.domain.session.PendingQuestion
import org.agent567.android.ui.i18n.Str
import org.agent567.android.ui.theme.agent567Extra

private val approvalLabels = mapOf("deny" to "拒绝", "allow_once" to "仅允许这一次")

private fun PendingQuestion.isAnswered(item: ChatQuestion): Boolean {
    val answers = selections[item.question].orEmpty()
    if (isSandboxApproval && (answers.size != 1 || answers.first() !in approvalLabels)) return false
    val hasCustom = !isSandboxApproval && !customAnswers[item.question].isNullOrBlank()
    if (answers.isEmpty()) return hasCustom
    if (!item.multiSelect && (hasCustom || answers.size != 1)) return false
    return answers.all { answer -> answer.isNotBlank() && item.options.any { it.label == answer } }
}

@Composable
internal fun QuestionPrompt(
    pending: PendingQuestion,
    submitting: Boolean,
    onToggle: (String, String) -> Unit,
    onSubmit: () -> Unit,
    onCustomAnswer: (String, String) -> Unit = { _, _ -> },
) {
    val questions = pending.questions
    val answered = questions.count { pending.isAnswered(it) }
    val approval = pending.isSandboxApproval
    val maxHeight = (LocalConfiguration.current.screenHeightDp * 0.46f).dp.coerceIn(180.dp, 440.dp)
    Surface(
        modifier = Modifier.fillMaxWidth().heightIn(max = maxHeight).padding(horizontal = 10.dp, vertical = 4.dp),
        shape = RoundedCornerShape(16.dp),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, MaterialTheme.agent567Extra.border),
    ) {
        Column {
            Column(
                modifier = Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                questions.forEachIndexed { index, item ->
                    if (index > 0) HorizontalDivider(color = MaterialTheme.agent567Extra.border)
                    QuestionText(item, approval)
                    val selected = pending.selections[item.question].orEmpty()
                    val multiSelect = !approval && item.multiSelect
                    if (item.options.isNotEmpty()) {
                        Column(
                            modifier = if (multiSelect) Modifier else Modifier.selectableGroup(),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            item.options.forEach { option ->
                                QuestionOptionRow(
                                    option = option,
                                    approval = approval,
                                    multiSelect = multiSelect,
                                    selected = option.label in selected,
                                    enabled = !submitting && (!approval || option.label in approvalLabels),
                                    onChoose = { onToggle(item.question, option.label) },
                                )
                            }
                        }
                    }
                    if (!approval) {
                        OutlinedTextField(
                            value = pending.customAnswers[item.question].orEmpty(),
                            onValueChange = { text -> onCustomAnswer(item.question, text) },
                            label = { Text(if (item.options.isEmpty()) "输入回答" else "其他") },
                            enabled = !submitting,
                            maxLines = 3,
                            shape = RoundedCornerShape(12.dp),
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
            }
            HorizontalDivider(color = MaterialTheme.agent567Extra.border)
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Column(Modifier.weight(1f)) {
                    Text(Str.pendingDesktopQuestionTitle, style = MaterialTheme.typography.titleSmall)
                    if (questions.size > 1) {
                        Text("已答 $answered / ${questions.size}", style = MaterialTheme.typography.labelMedium)
                    }
                }
                Button(
                    onClick = onSubmit,
                    enabled = !submitting && answered > 0 && answered == questions.size && (!approval || questions.size == 1),
                ) {
                    Text(if (submitting) Str.submittingAnswer else Str.submitAnswer)
                }
            }
        }
    }
}

@Composable
private fun QuestionText(item: ChatQuestion, approval: Boolean) {
    if (approval) {
        // Never interpret an authorization title or message as markup.
        Text("操作审批", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.agent567Extra.amberAccent)
        if (item.header.isNotBlank()) Text(item.header, style = MaterialTheme.typography.titleSmall)
        Text(item.question, style = MaterialTheme.typography.bodyMedium)
    } else {
        if (item.options.isNotEmpty() || item.header.isNotBlank()) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (item.options.isNotEmpty()) {
                    Text(
                        text = if (item.multiSelect) "多选" else "单选",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.primary,
                    )
                }
                if (item.header.isNotBlank()) MarkdownContent(item.header, modifier = Modifier.weight(1f), compact = true)
            }
        }
        MarkdownContent(item.question, compact = true)
    }
}

@Composable
private fun QuestionOptionRow(
    option: ChatQuestionOption,
    approval: Boolean,
    multiSelect: Boolean,
    selected: Boolean,
    enabled: Boolean,
    onChoose: () -> Unit,
) {
    val action = if (multiSelect) {
        Modifier.toggleable(value = selected, enabled = enabled, role = Role.Checkbox) { onChoose() }
    } else {
        Modifier.selectable(selected = selected, enabled = enabled, role = Role.RadioButton) {
            if (!selected) onChoose()
        }
    }
    Surface(
        shape = RoundedCornerShape(12.dp),
        color = if (selected) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.agent567Extra.border),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().then(action).heightIn(min = 48.dp).padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (multiSelect) Checkbox(checked = selected, enabled = enabled, onCheckedChange = null)
            else RadioButton(selected = selected, enabled = enabled, onClick = null)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                if (approval) {
                    Text(approvalLabels[option.label] ?: option.label, style = MaterialTheme.typography.bodyMedium)
                } else {
                    MarkdownContent(option.label, compact = true)
                    if (option.description.isNotBlank()) MarkdownContent(option.description, compact = true)
                }
            }
        }
    }
}
