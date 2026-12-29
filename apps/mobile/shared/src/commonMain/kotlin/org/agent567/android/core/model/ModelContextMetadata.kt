package org.agent567.android.core.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.longOrNull
import org.agent567.android.core.chat.InferenceApi

const val MAX_MODEL_CONTEXT = 10_000_000L
internal const val MODEL_CONTEXT_CACHE_TTL_MS = 12L * 60 * 60 * 1000

fun validModelContext(value: Long?): Long? = value?.takeIf { it in 1024L..MAX_MODEL_CONTEXT }

fun parseModelContextCapacityInput(value: String): Long? {
    val match = Regex("^(\\d{1,3}(?:,\\d{3})+|\\d+(?:\\.\\d+)?)\\s*(ki|mi|k|m)?$", RegexOption.IGNORE_CASE)
        .matchEntire(value.trim().replace('，', ',')) ?: return null
    val multiplier = when (match.groupValues[2].lowercase()) { "k" -> 1000.0; "m" -> 1000000.0; "ki" -> 1024.0; "mi" -> 1048576.0; else -> 1.0 }
    val result = (match.groupValues[1].replace(",", "").toDoubleOrNull() ?: return null) * multiplier
    return if (result.isFinite() && result % 1.0 == 0.0) validModelContext(result.toLong()) else null
}

data class ModelParameterRange(val min: Double, val max: Double, val minExclusive: Boolean = false, val maxExclusive: Boolean = false)
data class ModelReasoningOption(val type: String, val values: List<String>? = null, val min: Int? = null, val max: Int? = null)
data class ModelReferenceCapabilities(
    val input: List<String>? = null, val output: List<String>? = null,
    val tools: Boolean? = null, val reasoning: Boolean? = null,
    val temperature: Boolean? = null, val topP: Boolean? = null,
    val samplingConstraint: String? = null,
    val temperatureRange: ModelParameterRange? = null, val topPRange: ModelParameterRange? = null,
    val reasoningOptions: List<ModelReasoningOption>? = null,
    val sourceUrl: String, val parameterSourceUrl: String? = null,
)
internal data class BundledModelContext(val capacity: Long?, val maxOutputTokens: Long?, val modelId: String, val sourceUrl: String, val checkedAt: String, val alias: Boolean, val maxInputTokens: Long? = null, val capabilities: ModelReferenceCapabilities? = null)

internal fun modelContextReference(model: LlmModel): BundledModelContext? = bundledModelContexts[model.modelId] ?: bundledModelContexts[model.id]

@Serializable
data class ModelContextMetadata(
    val capacity: Long? = null,
    val maxOutputTokens: Long? = null,
    val reasoning: Boolean? = null,
    val reasoningLevels: List<String> = emptyList(),
    val defaultReasoningLevel: String? = null,
    val input: List<String> = emptyList(),
    val output: List<String> = emptyList(),
    val tools: Boolean? = null,
    val modelId: String? = null,
    val maxInputTokens: Long? = null,
    // An empty list alone cannot distinguish a budget/toggle/fixed model from an unspecified preset.
    val nonEffortReasoning: Boolean = false,
    val officeInput: Boolean? = null,
    // A management refresh must not extend the lifetime of a supplemental gateway declaration.
    val gatewayOfficeFetchedAt: Long? = null,
    val inferenceApi: String? = null,
    val gatewayApiFetchedAt: Long? = null,
)

@Serializable
internal data class CachedModelContext(val metadata: ModelContextMetadata, val fetchedAt: Long) {
    fun isFresh(now: Long): Boolean = now >= fetchedAt && now - fetchedAt < MODEL_CONTEXT_CACHE_TTL_MS

    fun current(now: Long): ModelContextMetadata? {
        if (!isFresh(now)) return null
        fun expired(time: Long?) = time != null && (now < time || now - time >= MODEL_CONTEXT_CACHE_TTL_MS)
        var current = metadata
        if (expired(current.gatewayOfficeFetchedAt)) current = current.copy(officeInput = null, gatewayOfficeFetchedAt = null)
        if (expired(current.gatewayApiFetchedAt)) current = current.copy(inferenceApi = null, gatewayApiFetchedAt = null)
        return current
    }
}

internal fun ModelContextMetadata.withGatewayDeclarations(previous: ModelContextMetadata?): ModelContextMetadata {
    if (previous == null || previous.modelId != modelId) return this
    var current = this
    if (officeInput == null && previous.gatewayOfficeFetchedAt != null) {
        current = current.copy(officeInput = previous.officeInput, gatewayOfficeFetchedAt = previous.gatewayOfficeFetchedAt)
    }
    if (inferenceApi == null && previous.gatewayApiFetchedAt != null) {
        current = current.copy(inferenceApi = previous.inferenceApi, gatewayApiFetchedAt = previous.gatewayApiFetchedAt)
    }
    return current
}

internal fun ModelContextMetadata.asGatewaySupplement(primary: ModelContextMetadata?, now: Long): ModelContextMetadata {
    val merged = primary?.withFallback(this) ?: this
    val remapped = primary?.modelId != null && modelId != null && primary.modelId != modelId
    val primaryOffice = primary?.officeInput?.takeIf { primary.gatewayOfficeFetchedAt == null }
    val primaryApi = primary?.inferenceApi?.takeIf { primary.gatewayApiFetchedAt == null }
    val gatewayOffice = officeInput.takeUnless { remapped || primaryOffice != null }
    val gatewayApi = inferenceApi.takeUnless { remapped || primaryApi != null }
    return merged.copy(
        officeInput = primaryOffice ?: gatewayOffice,
        gatewayOfficeFetchedAt = now.takeIf { gatewayOffice != null },
        inferenceApi = primaryApi ?: gatewayApi,
        gatewayApiFetchedAt = now.takeIf { gatewayApi != null },
    )
}

private fun JsonElement?.text(limit: Int = 1024): String? =
    (this as? JsonPrimitive)?.takeIf { it.isString && it.content.length <= limit }?.content?.trim()?.ifEmpty { null }

private fun JsonObject.firstValue(vararg keys: String): JsonElement? =
    keys.firstNotNullOfOrNull { get(it)?.takeUnless { value -> value is JsonNull } }

private fun JsonObject.flag(vararg keys: String): Boolean? = keys.firstNotNullOfOrNull {
    (get(it) as? JsonPrimitive)?.takeUnless { value -> value.isString }?.booleanOrNull
}

private fun Long?.validTokenLimit() = this?.takeIf { it in 1L..MAX_MODEL_CONTEXT }

private fun JsonElement?.tokenLimit(): Long? {
    val number = this as? JsonPrimitive ?: return null
    if (number.isString && !number.content.all { it in '0'..'9' }) return null
    return number.longOrNull.validTokenLimit()
}

private fun JsonElement?.modalities(): List<String> {
    val values = this as? JsonArray ?: return emptyList()
    if (values.size !in 1..16) return emptyList()
    return values.map { it.text(32)?.lowercase() ?: return emptyList() }.distinct()
}

private fun JsonElement?.supports(vararg aliases: String): Boolean = when (this) {
    is JsonArray -> any { it.text(32)?.lowercase() in aliases }
    is JsonObject -> aliases.any { flag(it) == true }
    else -> false
}

private val nonEffortTypes = setOf("fixed", "toggle", "budget", "budget_tokens")
private val standardEfforts = listOf("minimal", "low", "medium", "high")
private val visionAliases = setOf("vision", "image-input", "multimodal")

private fun JsonArray?.hasNonEffortOption(): Boolean =
    this != null && take(64).any { (it as? JsonObject)?.get("type").text() in nonEffortTypes }

private fun JsonArray.efforts(): List<String> {
    val levels = linkedSetOf<String>()
    fun addLevel(value: JsonElement?) {
        val name = value.text()?.takeIf { it.length <= 64 } ?: return
        if (levels.size < 32) levels.add(name)
    }
    for (item in take(64)) {
        if (levels.size == 32) break
        if (item is JsonObject) {
            if ("type" in item && item["type"].text() != "effort") continue
            addLevel(item.firstValue("effort", "level", "name", "value"))
            (item["values"] as? JsonArray)?.take(32)?.forEach(::addLevel)
        } else {
            addLevel(item)
        }
    }
    return levels.toList()
}

private fun JsonObject.modelMetadata(): ModelContextMetadata {
    val info = get("model_info") as? JsonObject
    val top = get("top_provider") as? JsonObject
    val limit = get("limit") as? JsonObject
    val capacity = listOf(
        get("context_window"), get("contextWindow"), get("context_length"), get("max_context_length"),
        get("max_model_len"), get("context_size"), get("n_ctx"), get("max_input_tokens"), get("inputTokenLimit"),
        top?.get("context_length"), info?.get("max_input_tokens"), limit?.get("context"),
    ).firstNotNullOfOrNull { validModelContext(it.tokenLimit()) }
    val maxInput = listOf(
        get("max_input_tokens"), get("maxInputTokens"), get("inputTokenLimit"), info?.get("max_input_tokens"), limit?.get("input"),
    ).firstNotNullOfOrNull { it.tokenLimit() }
    val maxOutput = listOf(
        get("max_output_tokens"), get("outputTokenLimit"), info?.get("max_output_tokens"), limit?.get("output"),
        firstValue("max_tokens", "max_completion_tokens", "n_predict"),
    ).firstNotNullOfOrNull { it.tokenLimit() }

    val capabilities = get("capabilities")
    val flags = capabilities as? JsonObject
    val modalities = get("modalities") as? JsonObject
    val architecture = get("architecture") as? JsonObject
    fun formats(direction: String) = (firstValue("${direction}_modalities", direction)
        ?: modalities?.get(direction) ?: architecture?.get("${direction}_modalities") ?: flags?.get(direction)).modalities()
    val inputs = formats("input")
    val hints = listOf(capabilities, get("input_modalities"), architecture?.get("input_modalities"), modalities?.get("input"))
    val vision = flag("vision") == true || flag("supports_vision") == true ||
        hints.any { it.supports("vision", "image", "image-input", "multimodal") }
    val input = when {
        !vision || ("image" in inputs && "text" in inputs) -> inputs
        else -> (listOf("text", "image") + inputs.filterNot { it in visionAliases }).distinct()
    }
    val tools = flag("tools", "supports_tools", "tool_call", "tool_calling", "supports_tool_calling", "supports_function_calling")
        ?: flags?.flag("tools", "tool_call", "tool_calling", "function_calling")
        ?: true.takeIf { capabilities.supports("tools", "tool_call", "tool_calling", "function_calling") }

    val declared = flag("reasoning", "supports_reasoning", "thinking") ?: flags?.flag("reasoning", "thinking")
    val options = firstValue("reasoning_options", "reasoningOptions") as? JsonArray
    val entries = firstValue("supported_reasoning_levels", "reasoning_levels", "reasoningLevels") as? JsonArray
    val levels = if (declared == false) emptyList() else (entries ?: options)?.efforts().orEmpty()
    val nonEffort = declared != false && levels.isEmpty() &&
        (options.hasNonEffortOption() || entries.hasNonEffortOption())
    val reasoning = declared ?: true.takeIf {
        levels.isNotEmpty() || nonEffort || hints.any { it.supports("reasoning", "thinking") }
    }
    return ModelContextMetadata(
        capacity = capacity,
        maxOutputTokens = maxOutput,
        reasoning = reasoning,
        reasoningLevels = levels,
        defaultReasoningLevel = firstValue("default_reasoning_level", "defaultReasoningLevel").text()?.takeIf { it in levels },
        input = input,
        output = formats("output"),
        tools = tools,
        officeInput = flag("magpie_chat_office") ?: (flags?.get("input") as? JsonObject)?.flag("office"),
        modelId = firstValue("modelId", "model_id").text(),
        inferenceApi = InferenceApi.fromGateway(firstValue("supported_endpoint_types", "supportedEndpointTypes").modalities())?.wireValue,
        nonEffortReasoning = nonEffort,
        maxInputTokens = maxInput,
    )
}

fun parseModelContextMetadata(root: JsonElement): Map<String, ModelContextMetadata> {
    val entries = when (root) {
        is JsonArray -> root
        is JsonObject -> root["data"] as? JsonArray ?: root["models"] as? JsonArray
        else -> null
    } ?: return emptyMap()
    val empty = ModelContextMetadata()
    return buildMap {
        for (entry in entries.take(10_000)) {
            val raw = entry as? JsonObject ?: continue
            val id = listOf("id", "model", "model_name", "name").firstNotNullOfOrNull { raw[it].text() } ?: continue
            if (id in this) continue
            val metadata = raw.modelMetadata()
            // ID-only listings must not erase metadata already fetched from /v1/models.
            if (metadata != empty) put(id, metadata)
        }
    }
}

private val ModelContextMetadata.reasoningSupport: Boolean?
    get() = reasoning ?: true.takeIf { reasoningLevels.isNotEmpty() || nonEffortReasoning }

internal fun ModelContextMetadata.withFallback(fallback: ModelContextMetadata?): ModelContextMetadata {
    val enabled = reasoningSupport ?: fallback?.reasoningSupport
    val nonEffort = enabled == true && reasoningLevels.isEmpty() && (nonEffortReasoning || fallback?.nonEffortReasoning == true)
    val levels = when {
        enabled == false || nonEffort -> emptyList()
        reasoningLevels.isNotEmpty() -> reasoningLevels
        fallback?.reasoning == false -> emptyList()
        else -> fallback?.reasoningLevels.orEmpty()
    }
    return ModelContextMetadata(
        capacity = validModelContext(capacity) ?: validModelContext(fallback?.capacity),
        maxOutputTokens = maxOutputTokens.validTokenLimit() ?: fallback?.maxOutputTokens.validTokenLimit(),
        maxInputTokens = maxInputTokens.validTokenLimit() ?: fallback?.maxInputTokens.validTokenLimit(),
        reasoning = enabled,
        reasoningLevels = levels,
        defaultReasoningLevel = (defaultReasoningLevel ?: fallback?.defaultReasoningLevel)?.takeIf { it in levels },
        input = input.ifEmpty { fallback?.input.orEmpty() },
        output = output.ifEmpty { fallback?.output.orEmpty() },
        tools = tools ?: fallback?.tools,
        officeInput = officeInput ?: fallback?.officeInput,
        modelId = modelId ?: fallback?.modelId,
        inferenceApi = inferenceApi ?: fallback?.inferenceApi,
        nonEffortReasoning = nonEffort,
    )
}

private fun BundledModelContext.metadata(): ModelContextMetadata {
    val options = capabilities?.reasoningOptions.orEmpty()
    val levels = options.firstOrNull { it.type == "effort" }?.values.orEmpty()
    return ModelContextMetadata(
        capacity = capacity,
        maxOutputTokens = maxOutputTokens,
        maxInputTokens = maxInputTokens,
        reasoning = capabilities?.reasoning,
        reasoningLevels = levels,
        input = capabilities?.input.orEmpty(),
        output = capabilities?.output.orEmpty(),
        tools = capabilities?.tools,
        nonEffortReasoning = levels.isEmpty() && options.any { it.type in nonEffortTypes },
    )
}

fun resolveModelContext(
    model: LlmModel,
    metadata: ModelContextMetadata?,
    manual: Long?,
    publicCatalog: ModelContextMetadata? = null,
): LlmModel {
    val override = validModelContext(manual)
    val upstream = metadata?.modelId ?: model.modelId.takeIf { it != model.id } ?: publicCatalog?.modelId ?: model.modelId
    val bundled = modelContextReference(model.copy(modelId = upstream))?.metadata()
    // Refreshes may pass a previously resolved model. Its old preset must not outrank new declarations.
    val fallback = if (upstream == model.modelId) {
        ModelContextMetadata(
            maxOutputTokens = model.maxTokens,
            maxInputTokens = model.maxInputTokens,
            reasoning = model.reasoning.takeIf { it },
            reasoningLevels = model.reasoningLevels,
            defaultReasoningLevel = model.defaultReasoningLevel,
            input = model.input,
            output = model.output,
            tools = model.tools,
        ).withFallback(bundled)
    } else {
        ModelContextMetadata().withFallback(bundled)
    }
    val catalog = publicCatalog?.withFallback(fallback) ?: fallback
    val resolved = (metadata ?: ModelContextMetadata()).withFallback(catalog)
    val usePreset = resolved.reasoning == true && resolved.reasoningLevels.isEmpty() && !resolved.nonEffortReasoning
    val levels = if (usePreset) standardEfforts else resolved.reasoningLevels
    // A gateway can report text captions even when the original route is restricted to drawing.
    val output = when {
        model.output.any { it.equals("image", true) } && model.output.none { it.equals("text", true) } -> model.output
        resolved.output.any { it.equals("text", true) } && model.outputKind() == GroupModelKind.ImageOnly -> listOf("image")
        else -> resolved.output
    }
    return model.copy(
        modelId = upstream,
        api = metadata?.inferenceApi,
        contextWindow = override ?: resolved.capacity,
        contextWindowSource = when {
            override != null -> "manual"
            validModelContext(metadata?.capacity) != null -> "api"
            resolved.capacity != null -> "catalog"
            else -> "unknown"
        },
        maxTokens = resolved.maxOutputTokens,
        maxInputTokens = resolved.maxInputTokens,
        reasoning = resolved.reasoning == true,
        reasoningLevels = levels,
        defaultReasoningLevel = if (usePreset) "medium" else resolved.defaultReasoningLevel,
        selectedReasoningLevel = model.selectedReasoningLevel?.takeIf { it in levels },
        input = resolved.input,
        output = output,
        tools = resolved.tools,
        // Only this route's current provider metadata can opt into sending document originals.
        officeInput = metadata?.officeInput,
    )
}
