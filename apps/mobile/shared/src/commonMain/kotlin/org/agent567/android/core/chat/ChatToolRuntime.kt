package org.agent567.android.core.chat

import kotlinx.serialization.json.JsonObject
import org.agent567.android.core.model.ChatToolCall

/** A tool boundary owned by the mobile client. */
interface ChatToolExecutor {
    val definitions: List<JsonObject>

    /** Consume user steering only after a complete tool batch, before the next model request. */
    suspend fun takeSteering(): List<String> = emptyList()

    suspend fun execute(call: ChatToolCall): ToolExecutionResult

    suspend fun execute(call: ChatToolCall, onProgress: suspend (ToolExecutionResult) -> Unit): ToolExecutionResult =
        execute(call)
}

data class ToolExecutionResult(
    val result: String,
    val displayName: String = "本地工具",
)
