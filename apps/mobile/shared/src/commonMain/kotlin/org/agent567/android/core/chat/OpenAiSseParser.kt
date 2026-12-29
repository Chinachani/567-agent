package org.agent567.android.core.chat

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import org.agent567.android.core.api.ChatCompletionChunkDto
import org.agent567.android.core.api.ChatUsageDto
import org.agent567.android.core.api.toDomain
import org.agent567.android.core.error.Agent567Exception
import org.agent567.android.core.model.ChatStreamEvent
import org.agent567.android.core.net.Agent567Json

private const val MAX_TOOL_CALLS = 16
private const val MAX_TOOL_ARGUMENT_CHARS = 1_000_000
private const val MAX_TOTAL_TOOL_ARGUMENT_CHARS = 4_000_000

/**
 * 解析 OpenAI 兼容 SSE 单行（`data: {...}` / `data: [DONE]`）
 * 同时支持非流式 JSON 回退解析，确保无论网关是否缓冲都能完整展示内容。
 */
object OpenAiSseParser {
    fun parseLine(line: String): ChatStreamEvent? {
        val trimmed = line.trim()
        if (trimmed.isEmpty() || trimmed.startsWith(":")) return null
        if (!trimmed.startsWith("data:")) return null

        val data = trimmed.removePrefix("data:").trim()
        if (data.isEmpty()) return null
        if (data == "[DONE]") return ChatStreamEvent.Done

        val chunk =
            runCatching {
                Agent567Json.decodeFromString(ChatCompletionChunkDto.serializer(), data)
            }.getOrElse { cause ->
                return ChatStreamEvent.Error(
                    Agent567Exception.Protocol("无法解析 SSE chunk", cause),
                )
            }

        return parseChunk(chunk)
    }

    private fun parseChunk(chunk: ChatCompletionChunkDto): ChatStreamEvent? {
        responseError(chunk.error)?.let { return it }
        val choice = chunk.choices.firstOrNull()
        val toolCalls = choice?.delta?.toolCalls
        if (!toolCalls.isNullOrEmpty()) {
            val first = toolCalls.first()
            val fnName = first.function?.name
            val fnArgs = first.function?.arguments
            if (!fnName.isNullOrBlank() || !fnArgs.isNullOrBlank()) {
                return ChatStreamEvent.Tool(
                    phase = "call",
                    toolCallId = first.id ?: "call-image-1",
                    toolName = fnName ?: "generate_image",
                    arguments = fnArgs,
                )
            }
        }

        textDelta(chunk)?.let { return it }

        val finishReason = choice?.finishReason
        if (finishReason != null) {
            return ChatStreamEvent.Finished(
                finishReason = finishReason,
                usage = chunk.usage?.toDomain(),
            )
        }

        return chunk.usage?.let { ChatStreamEvent.State(value = "usage", usage = it.toDomain()) }
    }

    internal fun textDelta(chunk: ChatCompletionChunkDto): ChatStreamEvent.Delta? {
        val choice = chunk.choices.firstOrNull() ?: return null
        val sources = providerSources(choice.delta?.annotations ?: choice.message?.annotations, nested = true)
        val text = choice.delta?.content?.takeIf(String::isNotEmpty)
            ?: choice.delta?.reasoningContent?.takeIf(String::isNotEmpty)
            ?: messageText(choice.message?.content).orEmpty()
        return if (text.isEmpty() && sources.isEmpty()) null else ChatStreamEvent.Delta(text, sources)
    }

    private fun messageText(content: JsonElement?): String? = when (content) {
        is JsonPrimitive -> content.contentOrNull
        is kotlinx.serialization.json.JsonArray -> content.mapNotNull { part ->
            ((part as? JsonObject)?.get("text") as? JsonPrimitive)?.contentOrNull
        }.joinToString("")
        else -> null
    }

    /**
     * 当网关或模型返回完整非流式 JSON 时（如 {"choices":[{"message":{"content":"..."}}]}），
     * 提取出完整的回复内容，避免前端因缺少 SSE data 前缀而展示空白内容。
     */
    fun parseNonStreamJson(jsonText: String): List<ChatStreamEvent> {
        val trimmed = jsonText.trim()
        if (!trimmed.startsWith("{")) return emptyList()
        return try {
            val root = Agent567Json.parseToJsonElement(trimmed) as? kotlinx.serialization.json.JsonObject ?: return emptyList()
            val usageEvents = root["usage"]?.let { value ->
                runCatching { Agent567Json.decodeFromJsonElement(ChatUsageDto.serializer(), value).toDomain() }.getOrNull()
            }?.let { listOf(ChatStreamEvent.State(value = "usage", usage = it)) }.orEmpty()
            responseError(root["error"])?.let { return usageEvents + it }
            val choices = root["choices"] as? kotlinx.serialization.json.JsonArray
            val firstChoice = choices?.firstOrNull() as? kotlinx.serialization.json.JsonObject
            val finishReason = (firstChoice?.get("finish_reason") as? JsonPrimitive)?.contentOrNull
            val message = firstChoice?.get("message") as? kotlinx.serialization.json.JsonObject
            val delta = firstChoice?.get("delta") as? kotlinx.serialization.json.JsonObject

            val reasoning = (message?.get("reasoning_content") as? JsonPrimitive)?.contentOrNull
                ?: (delta?.get("reasoning_content") as? JsonPrimitive)?.contentOrNull
            val content = messageText(message?.get("content")) ?: messageText(delta?.get("content"))
            val text = listOfNotNull(reasoning, content).filter(String::isNotBlank).joinToString("\n\n")
            val sources = providerSources(message?.get("annotations") ?: delta?.get("annotations"), nested = true)
            val events = mutableListOf<ChatStreamEvent>()
            if (text.isNotEmpty() || sources.isNotEmpty()) events += ChatStreamEvent.Delta(text, sources)
            val msgToolCalls = (message?.get("tool_calls") as? kotlinx.serialization.json.JsonArray)
            if (msgToolCalls != null && msgToolCalls.isNotEmpty()) {
                if (toolBatchInterrupted(finishReason)) {
                    return usageEvents + ChatStreamEvent.Error(Agent567Exception.Protocol(INTERRUPTED_TOOL_BATCH))
                }
                if (msgToolCalls.size > MAX_TOOL_CALLS) {
                    return listOf(ChatStreamEvent.Error(Agent567Exception.Protocol("工具调用数量超过安全上限")))
                }
                val ids = mutableSetOf<String>()
                var totalArgumentChars = 0
                for (value in msgToolCalls) {
                    val call = value as? kotlinx.serialization.json.JsonObject
                        ?: return listOf(ChatStreamEvent.Error(Agent567Exception.Protocol("工具调用格式无效")))
                    val function = call["function"] as? kotlinx.serialization.json.JsonObject
                    val name = (function?.get("name") as? JsonPrimitive)?.contentOrNull
                    val arguments = (function?.get("arguments") as? JsonPrimitive)?.contentOrNull
                    val id = (call["id"] as? JsonPrimitive)?.contentOrNull
                    if (id.isNullOrBlank() || '|' in id || name.isNullOrBlank() || arguments.isNullOrBlank() || !ids.add(id)) {
                        return usageEvents + ChatStreamEvent.Error(Agent567Exception.Protocol("工具调用信息缺失或重复"))
                    }
                    totalArgumentChars += arguments.length
                    if (arguments.length > MAX_TOOL_ARGUMENT_CHARS || totalArgumentChars > MAX_TOTAL_TOOL_ARGUMENT_CHARS) {
                        return listOf(ChatStreamEvent.Error(Agent567Exception.Protocol("工具参数超过安全长度限制")))
                    }
                    if (!validToolArguments(arguments)) {
                        return listOf(ChatStreamEvent.Error(Agent567Exception.Protocol("工具调用参数必须是有效 JSON 对象")))
                    }
                    events += ChatStreamEvent.Tool(
                        phase = "call",
                        toolCallId = id,
                        toolName = name,
                        arguments = arguments,
                    )
                }
            }
            events += usageEvents
            if (finishReason == "length") events += ChatStreamEvent.Finished(finishReason)
            if (choices != null) events += ChatStreamEvent.Done
            events
        } catch (_: Exception) {
            emptyList()
        }
    }
}

// Provider envelopes accept compatibility fields, but tool inputs must be complete JSON objects.
internal fun validToolArguments(arguments: String): Boolean =
    runCatching { Json.parseToJsonElement(arguments) }.getOrNull() is JsonObject

internal const val INTERRUPTED_TOOL_BATCH = "模型回复中断，工具调用已取消"

private fun toolBatchInterrupted(reason: String?): Boolean = reason == "length" || reason == "content_filter"

private fun responseError(value: JsonElement?): ChatStreamEvent.Error? {
    if (value == null || value is JsonNull) return null
    val message = ((value as? JsonObject)?.get("message") as? JsonPrimitive)?.contentOrNull
        ?: (value as? JsonPrimitive)?.contentOrNull
    return ChatStreamEvent.Error(Agent567Exception.Protocol(message?.take(500) ?: "模型返回了流式错误"))
}

/** Stateful parser for one HTTP stream. Tool calls are emitted only after the
 * provider signals a terminal tool-call chunk, so argument fragments cannot
 * trigger duplicate paid actions. */
class OpenAiSseStreamParser {
    private data class PendingToolCall(
        val arguments: StringBuilder = StringBuilder(),
        var id: String = "",
        var name: String = "",
    )
    private val pending = linkedMapOf<Int, PendingToolCall>()
    private var totalToolArgumentChars = 0
    private var lastToolCalls: List<org.agent567.android.core.model.ChatToolCall> = emptyList()
    internal var toolActivityCount = 0L
        private set

    internal fun completedToolCalls(): List<org.agent567.android.core.model.ChatToolCall> = lastToolCalls

    fun parseLine(line: String): List<ChatStreamEvent> {
        val trimmed = line.trim()
        if (!trimmed.startsWith("data:")) return emptyList()
        val data = trimmed.removePrefix("data:").trim()
        if (data == "[DONE]") {
            val tools = flushTools()
            return if (tools.any { it is ChatStreamEvent.Error }) tools else tools + ChatStreamEvent.Done
        }
        if (data.isEmpty()) return emptyList()
        val chunk = runCatching {
            Agent567Json.decodeFromString(ChatCompletionChunkDto.serializer(), data)
        }.getOrElse { cause ->
            return listOf(ChatStreamEvent.Error(Agent567Exception.Protocol("无法解析 SSE chunk", cause)))
        }
        responseError(chunk.error)?.let { error ->
            val usage = chunk.usage?.let { listOf(ChatStreamEvent.State(value = "usage", usage = it.toDomain())) }.orEmpty()
            return usage + error
        }
        val choice = chunk.choices.firstOrNull()
        val toolCalls = choice?.delta?.toolCalls.orEmpty()
        if (toolCalls.isNotEmpty()) toolActivityCount += 1
        for (part in toolCalls) {
            if (part.index < 0) return rejectTools("工具调用序号无效")
            if (!pending.containsKey(part.index) && pending.size >= MAX_TOOL_CALLS) {
                return rejectTools("工具调用数量超过安全上限")
            }
            val call = pending.getOrPut(part.index) { PendingToolCall() }
            val id = part.id?.takeIf(String::isNotBlank)
            val name = part.function?.name?.takeIf(String::isNotBlank)
            if ((id != null && call.id.isNotEmpty() && id != call.id) ||
                (name != null && call.name.isNotEmpty() && name != call.name)
            ) {
                return rejectTools("工具调用信息冲突")
            }
            if (id != null) call.id = id
            if (name != null) call.name = name
            part.function?.arguments?.let { fragment ->
                if (call.arguments.length + fragment.length > MAX_TOOL_ARGUMENT_CHARS ||
                    totalToolArgumentChars + fragment.length > MAX_TOTAL_TOOL_ARGUMENT_CHARS
                ) {
                    return rejectTools("工具参数超过安全长度限制")
                }
                call.arguments.append(fragment)
                totalToolArgumentChars += fragment.length
            }
        }
        val output = mutableListOf<ChatStreamEvent>()
        OpenAiSseParser.textDelta(chunk)?.let { output += it }
        chunk.usage?.let { output += ChatStreamEvent.State(value = "usage", usage = it.toDomain()) }
        val finishReason = choice?.finishReason?.takeIf(String::isNotBlank)
        if (finishReason != null) {
            val tools = flushTools(finishReason)
            output += tools
            if (tools.any { it is ChatStreamEvent.Error }) return output
            output += ChatStreamEvent.Finished(finishReason, chunk.usage?.toDomain())
        }
        return output
    }

    private fun flushTools(finishReason: String? = null): List<ChatStreamEvent> {
        // A trailing [DONE] must not clear the batch already flushed by finish_reason.
        if (pending.isEmpty()) return emptyList()
        if (toolBatchInterrupted(finishReason)) return rejectTools(INTERRUPTED_TOOL_BATCH)
        val calls = mutableListOf<ChatStreamEvent>()
        val ids = mutableSetOf<String>()
        for (call in pending.toSortedMap().values) {
            val arguments = call.arguments.toString()
            if (call.id.isBlank() || '|' in call.id || call.name.isBlank() || arguments.isBlank() || !ids.add(call.id)) {
                return rejectTools("工具调用信息缺失或重复")
            }
            if (!validToolArguments(arguments)) {
                return rejectTools("工具调用参数必须是有效 JSON 对象")
            }
            calls += ChatStreamEvent.Tool(
                phase = "call",
                toolCallId = call.id,
                toolName = call.name,
                arguments = arguments,
            )
        }
        lastToolCalls = calls.mapNotNull { event ->
            val tool = event as? ChatStreamEvent.Tool
            val id = tool?.toolCallId ?: return@mapNotNull null
            val name = tool.toolName
            val arguments = tool.arguments ?: return@mapNotNull null
            org.agent567.android.core.model.ChatToolCall(id, name, arguments)
        }
        clearTools()
        return calls
    }

    private fun rejectTools(message: String): List<ChatStreamEvent> {
        lastToolCalls = emptyList()
        clearTools()
        return listOf(ChatStreamEvent.Error(Agent567Exception.Protocol(message)))
    }

    private fun clearTools() {
        pending.clear()
        totalToolArgumentChars = 0
    }
}
