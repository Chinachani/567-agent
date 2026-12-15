package org.agent567.android.core.error

internal enum class ChatFailureStage { Chat, Image }

/** Retain enough metadata for ADB diagnosis without prompts, image bytes, keys or server bodies. */
internal fun chatFailureDiagnostic(stage: ChatFailureStage, error: Throwable): String = buildString {
    append("request_failed stage=").append(stage.name.lowercase())
    append(" type=").append(error::class.simpleName ?: "Unknown")
    if (isContextLimitError(error)) append(" category=context_limit")
    else if (error is Agent567Exception.Protocol) {
        val category = when (error.message) {
            "模型返回空响应，请重试", "Responses 未完成，未返回可显示的内容" -> "empty_reply"
            "流式响应意外结束，未收到完整响应标记" -> "stream_interrupted"
            "工具调用缺少完整参数", "工具调用缺少完整有效参数", "工具调用参数必须是有效 JSON 对象", "工具调用格式无效" -> "tool_arguments"
            "工具调用数量超过安全上限", "工具参数超过安全长度限制" -> "tool_payload_limit"
            "无法解析 SSE chunk", "无法解析模型响应", "无法解析 Responses 事件", "无法解析 Responses 响应" -> "parse_response"
            else -> "other_protocol"
        }
        append(" category=").append(category)
    }
    if (error is ImagePayloadException) append(" imagePayload=").append(error.problem.name.lowercase())
    (error as? Agent567Exception.Api)?.let {
        append(" httpStatus=").append(it.httpStatus)
        it.code?.let { code -> append(" code=").append(code) }
    }
}

internal expect fun recordChatFailure(stage: ChatFailureStage, error: Throwable)
