package org.agent567.android.core.chat

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.agent567.android.core.model.ChatContentPart
import org.agent567.android.core.model.ChatMessage
import org.agent567.android.core.model.ChatRole

/**
 * 将领域 [ChatMessage] 编码为 OpenAI Chat Completions 兼容的 messages 数组元素。
 * 纯函数，供 UI 发送路径与单元测试共用。
 */
object ChatRequestEncoder {
    fun encodeMessages(messages: List<ChatMessage>): List<JsonObject> =
        messages.map { encodeMessage(it) }

    fun encodeMessage(message: ChatMessage): JsonObject =
        buildJsonObject {
            put("role", message.role.toApiValue())
            if (message.role == ChatRole.Tool && !message.toolCallId.isNullOrBlank()) {
                put("tool_call_id", message.toolCallId.substringBefore('|'))
            }
            if (message.role == ChatRole.Assistant) {
                val toolCalls = message.replayState?.toolCalls.orEmpty()
                if (toolCalls.isNotEmpty()) {
                    put(
                        "tool_calls",
                        buildJsonArray {
                            toolCalls.forEach { toolCall ->
                                add(
                                    buildJsonObject {
                                        put("id", toolCall.id.substringBefore('|'))
                                        put("type", "function")
                                        put(
                                            "function",
                                            buildJsonObject {
                                                put("name", toolCall.name)
                                                put("arguments", toolCall.arguments)
                                            },
                                        )
                                    },
                                )
                            }
                        },
                    )
                }
            }
            put("content", encodeContent(message.parts))
        }

    fun encodeContent(parts: List<ChatContentPart>): JsonElement {
        val texts = parts.filterIsInstance<ChatContentPart.Text>()
        if (texts.size == parts.size) {
            return JsonPrimitive(texts.joinToString("") { it.text })
        }
        return buildJsonArray {
            for (part in parts) {
                if (part is ChatContentPart.Text && part.text.isEmpty()) continue
                add(buildJsonObject {
                    when (part) {
                        is ChatContentPart.Text -> {
                            put("type", "text")
                            put("text", part.text)
                        }
                        is ChatContentPart.Image -> {
                            put("type", "image_url")
                            put("image_url", buildJsonObject { put("url", part.dataUrl) })
                        }
                        is ChatContentPart.File -> {
                            put("type", "file")
                            put("file", buildJsonObject {
                                put("filename", part.fileName)
                                put("file_data", part.dataUrl)
                            })
                        }
                    }
                })
            }
        }
    }

    fun contentHasImageParts(content: JsonElement): Boolean {
        val arr = content as? JsonArray ?: return false
        return arr.any { el ->
            val obj = el as? JsonObject ?: return@any false
            (obj["type"] as? JsonPrimitive)?.content == "image_url"
        }
    }
}
