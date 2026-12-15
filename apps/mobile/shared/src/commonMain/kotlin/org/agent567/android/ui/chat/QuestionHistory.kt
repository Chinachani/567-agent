package org.agent567.android.ui.chat

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import org.agent567.android.ui.i18n.Str
import org.agent567.android.ui.theme.agent567Extra

// Remote tool.end carries {content, details}, while older traces contain the result directly.
// A truncated preview must fall back to the original tool details, never imply an answer.
internal fun questionHistory(result: String?): ToolQuestionResolution? {
    if (result.isNullOrBlank()) return null
    return runCatching {
        val envelope = Json.parseToJsonElement(result) as? JsonObject ?: return null
        val details = envelope["details"] as? JsonObject
        parseToolQuestionResolution("ask_user_question", details?.toString() ?: result)
    }.getOrNull()?.takeIf { resolution ->
        resolution.cancelled || (resolution.answers.isNotEmpty() && resolution.answers.all { it.second.isNotEmpty() })
    }
}

@Composable
internal fun QuestionHistory(history: ToolQuestionResolution) {
    Surface(
        modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
        shape = RoundedCornerShape(12.dp),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, MaterialTheme.agent567Extra.border),
    ) {
        SelectionContainer {
            Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(
                    text = if (history.cancelled) Str.toolCancelled else Str.toolAnswer,
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.agent567Extra.secondaryText,
                )
                if (!history.cancelled) {
                    history.answers.forEachIndexed { index, (question, answers) ->
                        if (index > 0) HorizontalDivider(color = MaterialTheme.agent567Extra.border)
                        MarkdownContent(question, compact = true)
                        answers.forEach { answer ->
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Icon(Icons.Default.Check, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                                MarkdownContent(answer, modifier = Modifier.weight(1f), compact = true)
                            }
                        }
                    }
                }
            }
        }
    }
}
