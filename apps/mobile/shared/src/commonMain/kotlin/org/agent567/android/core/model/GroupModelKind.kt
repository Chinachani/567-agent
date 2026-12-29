package org.agent567.android.core.model

import java.text.Normalizer
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

@Serializable
internal enum class GroupModelKind(val supportsChat: Boolean, val supportsDrawing: Boolean) {
    Conversation(true, false),
    ImageOnly(false, true),
    ConversationAndImage(true, true),
    Retrieval(false, false),
}

// Keep in sync with desktop/shared/model-output-kind. An image model may return text captions.
private val drawingFamily = Regex("""(?:^|-)(?:chatgpt-?image|gpt-?image|dall-?e|flux|sdxl|stable-?diffusion|imagen|ideogram|recraft|midjourney|seedream|nano-?banana(?:-?pro)?|banana-?pro|qwen-?image|agnes|image-?gen(?:eration)?|text-?to-?image|image-?to-?image)(?:-|\d|$)""")
private val imageMarker = Regex("""images?(?:edit(?:ing)?|gen(?:eration)?|preview|pro|turbo|fast|ultra|hd|xl|plus|max|lite)?(?:-|v?\d|$)""")
private val visionBadge = Regex("""\[vision\]|\(vision\)""")
private val camelBoundary = Regex("([a-z0-9])([A-Z][a-z])")
private val imageReader = Regex("""(?:(?:^|-)(?:pilgrimage|ocr|vision|embedding|video|caption(?:ing|er)?|vqa)|images?-?(?:(?:to|2)-?(?:text|video)|understanding|input|recognition|analysis|reader|chat|classifi(?:cation|er)|description|search))(?:-|\d|$)""")
private val drawingLabel = Regex("""画图|绘图|绘画|(?<!原)生图|作图|图像生成|图片生成|生成图片|生成图像|图像编辑|图片编辑|纳米香蕉|香蕉\s*pro""")
private val readingLabel = Regex("图片理解|图像理解|图像识别|图片识别|图生文")
private val drawingTag = Regex("image[-_ ](?:generation(?:[-_ ]only)?|gen)", RegexOption.IGNORE_CASE)
private val separators = Regex("[^a-z0-9]+")
private val retrievalFamily = Regex("(?:^|-)(?:embed(?:dings?)?|rerank(?:er)?)(?:-|[0-9]|$)")
private val retrievalOutputs = setOf("embedding", "embeddings", "rerank", "reranker")
private val groupPrefix = Regex("""^567(?:api[_-]| *· *)""")
private val groupRatio = Regex("""\s*\(\d+(?:\.\d+)?x\)$""")
private val groupSeparators = Regex("""[\s_.-]+""")
private val drawingGroup = Regex("""(?:ai|gemini|专用|专属|纯|仅限|仅)?(?:画图|绘图|绘画|生图|文生图|图生图|作图|图像生成|图片生成|图像|图片)(?:专用|专属|模型|通道|分组|组|专区|专线)*\d*""")
private val imageGroup = Regex("""(?:images?|imagegen(?:eration)?|draw(?:ing)?|paint(?:ing)?|texttoimage|dalle|flux|nanobanana(?:pro)?|bananapro|gptimage|geminiimage)(?:only|models?|group|专用|专属|分组|组)*\d*""")

private fun normalized(value: String) = Normalizer.normalize(value, Normalizer.Form.NFKC).lowercase().trim()

internal fun isImageOnlyGroup(name: String?): Boolean {
    if (name.isNullOrBlank()) return false
    val group = normalized(name).replace(groupPrefix, "").replace(groupRatio, "").replace(groupSeparators, "")
    return drawingGroup.matches(group) || imageGroup.matches(group)
}

private fun isDrawingName(value: String): Boolean {
    val name = Normalizer.normalize(value, Normalizer.Form.NFKC)
        .replace(camelBoundary, "$1-$2")
        .lowercase()
        .replace(visionBadge, "-")
    return name.split('/').any { label ->
        val key = label.replace(separators, "-")
        !imageReader.containsMatchIn(key) && !readingLabel.containsMatchIn(label) &&
            (drawingFamily.containsMatchIn(key) || imageMarker.containsMatchIn(key) || drawingLabel.containsMatchIn(label))
    }
}

private fun isRetrievalName(value: String): Boolean =
    retrievalFamily.containsMatchIn(normalized(value).replace(separators, "-"))

internal fun groupModelKind(
    id: String,
    aliases: List<String> = emptyList(),
    tags: List<String> = emptyList(),
    output: List<String> = emptyList(),
): GroupModelKind {
    if (isRetrievalName(id) || aliases.any { it != id && isRetrievalName(it) }) return GroupModelKind.Retrieval
    if (output.isNotEmpty() && output.all { normalized(it) in retrievalOutputs }) return GroupModelKind.Retrieval
    if (isDrawingName(id) || aliases.any { it != id && isDrawingName(it) } || tags.any(drawingTag::matches)) {
        return GroupModelKind.ImageOnly
    }
    val outputs = output.ifEmpty {
        (listOf(id) + aliases).firstNotNullOfOrNull { key ->
            (bundledModelContexts[key] ?: bundledModelContexts[key.substringAfterLast('/').lowercase()])?.capabilities?.output
        }.orEmpty()
    }
    if (outputs.none { it.equals("image", true) }) return GroupModelKind.Conversation
    return if (outputs.any { it.equals("text", true) }) GroupModelKind.ConversationAndImage else GroupModelKind.ImageOnly
}

internal fun LlmModel.outputKind(): GroupModelKind {
    val kind = groupModelKind(id, listOf(modelId, name), tags, output)
    if (kind == GroupModelKind.Retrieval) return kind
    if (isImageOnlyGroup(groupName) || isImageOnlyGroup(providerName)) return GroupModelKind.ImageOnly
    return kind
}

/** Both /api/user/models and /v1/models may describe the same opaque route. Input modalities are irrelevant. */
internal fun JsonObject.catalogOutputKind(id: String): GroupModelKind {
    val serves = (get("serves") as? JsonPrimitive)?.contentOrNull
    if (serves != null && normalized(serves) in retrievalOutputs) return GroupModelKind.Retrieval
    fun JsonObject.values(key: String) = (get(key) as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
    val aliases = listOf("modelId", "model_id", "model", "model_name", "name", "displayName", "display_name").mapNotNull {
        (get(it) as? JsonPrimitive)?.contentOrNull
    }
    val output = values("output").ifEmpty { values("output_modalities") }
        .ifEmpty { (get("modalities") as? JsonObject)?.values("output").orEmpty() }
        .ifEmpty { (get("capabilities") as? JsonObject)?.values("output").orEmpty() }
        .ifEmpty { (get("architecture") as? JsonObject)?.values("output_modalities").orEmpty() }
    return groupModelKind(id, aliases, values("tags"), output)
}
