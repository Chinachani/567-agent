package org.agent567.android.core.chat

import org.agent567.android.core.model.LlmModel

enum class InferenceApi(val wireValue: String, val path: String) {
    Completions("openai-completions", "/v1/chat/completions"),
    Responses("openai-responses", "/v1/responses");

    companion object {
        fun fromWire(value: String?): InferenceApi? = entries.firstOrNull { it.wireValue == value }
        val DefaultChat: InferenceApi = Responses

        private val chatFamily = Regex(
            "(?:^|[^a-z0-9])(?:deep[-_ ]?seek|ds|(?:chat)?glm|qwen|kimi|moonshot|minimax)(?=$|[^a-z0-9]|v?[0-9])|深度求索|通义千问",
            RegexOption.IGNORE_CASE,
        )

        fun automatic(model: LlmModel): InferenceApi {
            fromWire(model.api)?.let { return it }
            val id = model.modelId.trim().ifEmpty { model.id }
            return if (chatFamily.containsMatchIn(id)) Completions else DefaultChat
        }

        fun fromGateway(endpoints: List<String>): InferenceApi? {
            val chat = "openai" in endpoints || Completions.wireValue in endpoints
            val responses = "openai-response" in endpoints || Responses.wireValue in endpoints
            if (chat == responses) return null
            return if (chat) Completions else Responses
        }
    }
}
