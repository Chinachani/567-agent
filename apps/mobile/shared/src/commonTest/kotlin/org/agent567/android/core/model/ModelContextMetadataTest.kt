package org.agent567.android.core.model

import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.agent567.android.core.chat.InferenceApi
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ModelContextMetadataTest {
    private fun parse(body: String) = parseModelContextMetadata(Json.parseToJsonElement(body))

    private fun resolve(raw: String, id: String = "route"): LlmModel {
        val metadata = parse("""[{"id":"$id",$raw}]""").getValue(id)
        return resolveModelContext(groupCatalogModel(id, "group"), metadata, null)
    }

    @Test
    fun providerEffortsKeepTheirOrderAndOnlyAcceptADeclaredDefault() {
        val models = parse(
            """{"data":[
                {"id":" route ","context_length":"131072","max_tokens":8192,
                 "architecture":{"input_modalities":["text","image"]},
                 "supported_reasoning_levels":["low",{"effort":"high"},{"level":"low"},{"name":" custom "},
                    {"value":"max"},{"type":"budget_tokens","values":["skip"]}],
                 "default_reasoning_level":"high"},
                {"id":"route","context_window":999999},
                {"id":"other","reasoning_options":[{"type":"effort","values":["none","medium","medium"]}],
                 "defaultReasoningLevel":"high"}
            ]}""",
        )
        assertEquals(
            ModelContextMetadata(
                131072, 8192, reasoning = true, reasoningLevels = listOf("low", "high", "custom", "max"),
                defaultReasoningLevel = "high", input = listOf("text", "image"),
            ),
            models["route"],
        )
        assertEquals(listOf("none", "medium"), models.getValue("other").reasoningLevels)
        assertNull(models.getValue("other").defaultReasoningLevel)
    }

    @Test
    fun limitsAndCapabilityOnlyRowsWorkAcrossProviderShapes() {
        val models = parse(
            """{"models":[
                {"name":"local","n_ctx":32768,"n_predict":1024,"capabilities":["thinking","tools","vision"]},
                {"model":"output-only","max_completion_tokens":"4096"},
                {"id":"sized","max_model_len":10000001,"context_size":8192,"max_output_tokens":512,"max_tokens":64000},
                {"id":"nested","top_provider":{"context_length":42000},"model_info":{"max_input_tokens":32000,"max_output_tokens":2048}},
                {"id":"flags","capabilities":{"reasoning":true,"tools":false,"multimodal":true}}
            ]}""",
        )
        assertEquals(
            ModelContextMetadata(32768, 1024, reasoning = true, input = listOf("text", "image"), tools = true),
            models["local"],
        )
        assertEquals(ModelContextMetadata(maxOutputTokens = 4096), models["output-only"])
        assertEquals(ModelContextMetadata(8192, 512), models["sized"])
        assertEquals(ModelContextMetadata(42000, 2048, maxInputTokens = 32000), models["nested"])
        assertEquals(ModelContextMetadata(reasoning = true, input = listOf("text", "image"), tools = false), models["flags"])
    }

    @Test
    fun officeOriginalsRequireAProviderFlagForTheCurrentRoute() {
        val entries = parse(
            """{"data":[
                {"id":"gateway","magpie_chat_office":true},
                {"id":"plugin","capabilities":{"input":{"office":true}}},
                {"id":"blocked","magpie_chat_office":false,"capabilities":{"input":{"office":true}}},
                {"id":"strings","magpie_chat_office":"true","capabilities":{"input":{"office":1}}},
                {"id":"hints","input":["office","pdf"],"capabilities":{"multimodal":true,"office":true}}
            ]}""",
        )
        val gateway = entries.getValue("gateway")
        val plugin = entries.getValue("plugin")
        assertEquals(true, gateway.officeInput)
        assertEquals(true, ModelContextMetadata(capacity = 8192).withFallback(plugin).officeInput)
        assertEquals(false, entries.getValue("blocked").withFallback(gateway).officeInput)
        assertNull(entries["strings"])
        val route = groupCatalogModel("gateway", "group")
        val selected = resolveModelContext(route, gateway, null)
        assertTrue(selected.supportsOfficeInput)
        assertFalse(resolveModelContext(selected, null, null, plugin).supportsOfficeInput)
        assertFalse(resolveModelContext(selected, entries.getValue("hints"), null).supportsOfficeInput)
    }

    @Test
    fun managementRefreshCannotRenewGatewayOfficeSupportOrMoveItToANewUpstream() {
        val primary = ModelContextMetadata(modelId = "first", capacity = 65536L)
        val gateway = ModelContextMetadata(modelId = "first", officeInput = true)
        val original = gateway.asGatewaySupplement(primary, now = 10L)
        val refreshed = CachedModelContext(primary.withGatewayDeclarations(original), fetchedAt = 500L)
        val restored = Json.decodeFromString<CachedModelContext>(Json.encodeToString(refreshed))
        assertEquals(true, restored.current(500L)?.officeInput)
        assertEquals(primary, restored.current(MODEL_CONTEXT_CACHE_TTL_MS + 10L))
        assertNull(primary.copy(modelId = "other").withGatewayDeclarations(original).officeInput)
        assertNull(gateway.asGatewaySupplement(primary.copy(modelId = "other"), now = 20L).officeInput)
        assertEquals(false, gateway.asGatewaySupplement(primary.copy(officeInput = false), now = 20L).officeInput)
        assertEquals(false, primary.copy(officeInput = false).withGatewayDeclarations(original).officeInput)
    }

    @Test
    fun automaticProtocolUsesKnownFamiliesAndOnlyCurrentRouteDeclarations() {
        for (id in listOf("vendor/DS-v4-pro", "deepseek-chat", "glm-5.1", "Qwen3.5", "Kimi-K2", "MiniMax-M2", "DS4")) {
            assertEquals(InferenceApi.Completions, InferenceApi.automatic(groupCatalogModel(id, "gpt")), id)
        }
        for (id in listOf("gpt-5-codex", "gemini-test", "friends", "dsh", "unknown")) {
            assertEquals(InferenceApi.Responses, InferenceApi.automatic(groupCatalogModel(id, "DeepSeek")), id)
        }
        val primary = ModelContextMetadata(modelId = "deepseek-chat", officeInput = true)
        val gateway = ModelContextMetadata(modelId = "deepseek-chat", inferenceApi = InferenceApi.Responses.wireValue)
        val supplemented = gateway.asGatewaySupplement(primary, 10L)
        val refreshed = CachedModelContext(primary.withGatewayDeclarations(supplemented), fetchedAt = 500L)
        assertEquals(gateway.inferenceApi, refreshed.current(500L)?.inferenceApi)
        assertEquals(primary, refreshed.current(MODEL_CONTEXT_CACHE_TTL_MS + 10L))
        assertNull(gateway.asGatewaySupplement(primary.copy(modelId = "other"), 20L).inferenceApi)
        assertNull(resolveModelContext(groupCatalogModel("alias", null), primary, null, gateway).api)
    }

    @Test
    fun routeKeysUseCatalogOrderAndSkipEmptyAliases() {
        val entries = parse(
            """[{"id":"first","model":"second","model_name":"third","name":"last","tool_call":true},
                {"id":" ","model":"second","model_name":"third","name":"last","context_length":8192},
                {"model":null,"model_name":"third","name":"last","max_input_tokens":4096},
                {"name":"last","n_ctx":32768}]""",
        )
        assertEquals(listOf("first", "second", "third", "last"), entries.keys.toList())
        assertEquals(true, entries.getValue("first").tools)
        assertEquals(8192L, entries.getValue("second").capacity)
        assertEquals(4096L, entries.getValue("third").maxInputTokens)
        assertEquals(32768L, entries.getValue("last").capacity)
    }

    @Test
    fun inputLimitHasItsOwnApiPublicAndBundledFallbacks() {
        val route = groupCatalogModel("gpt-5", null)
        val public = parse("""[{"id":"gpt-5","limit":{"context":200000,"input":160000,"output":40000}}]""").getValue("gpt-5")
        val api = parse(
            """[{"id":"gpt-5","context_window":128000,"max_input_tokens":"96000","limit":{"input":80000}}]""",
        ).getValue("gpt-5")
        assertEquals(96000L, api.withFallback(public).maxInputTokens)
        assertEquals(160000L, api.copy(maxInputTokens = -1).withFallback(public).maxInputTokens)
        val model = resolveModelContext(route, api, 64000, public)
        assertEquals(64000L, model.contextWindow)
        assertEquals(96000L, model.maxInputTokens)
        assertEquals(40000L, model.maxTokens)
        assertEquals(160000L, resolveModelContext(route, null, null, public).maxInputTokens)
        assertEquals(272000L, resolveModelContext(route, null, null).maxInputTokens)
        val inputOnly = resolve(""""limit":{"input":32000}""")
        assertEquals(32000L, inputOnly.maxInputTokens)
        assertNull(inputOnly.contextWindow)
        assertNull(inputOnly.maxTokens)
    }

    @Test
    fun publicModalitiesPreserveMediaAndToolDenialWithoutChangingTheRoute() {
        val metadata = parse(
            """[{"id":"group/opaque","model_id":"gpt-5","tool_call":false,
                 "modalities":{"input":["text","image","audio","pdf"],"output":["image"]},
                 "limit":{"context":64000,"output":3072}}]""",
        ).getValue("group/opaque")
        val model = resolveModelContext(groupCatalogModel("group/opaque", "work"), null, null, metadata)
        assertEquals("group/opaque", model.id)
        assertEquals("gpt-5", model.modelId)
        assertEquals("work", model.groupName)
        assertEquals(listOf("text", "image", "audio", "pdf"), model.input)
        assertEquals(listOf("image"), model.output)
        assertEquals(false, model.tools)
        assertEquals(64000L, model.contextWindow)
        assertEquals("catalog", model.contextWindowSource)
        assertEquals(3072L, model.maxTokens)
    }

    @Test
    fun learningTheUpstreamIdDoesNotLoseARouteOutputRestriction() {
        val route = groupCatalogModel("opaque", "team", GroupModelKind.ImageOnly)
        val captions = ModelContextMetadata(modelId = "gpt-5", output = listOf("text"))
        val model = resolveModelContext(route, captions, null)
        assertEquals("opaque", model.id)
        assertEquals(listOf("image"), model.output)
        assertEquals(GroupModelKind.ImageOnly, model.outputKind())
        val tagged = groupCatalogModel("anonymous", null).copy(tags = listOf("image-generation"))
        assertEquals(listOf("image"), resolveModelContext(tagged, null, null, captions).output)
        val mixed = resolve(""""output":["text","image"]""")
        assertEquals(GroupModelKind.ConversationAndImage, mixed.outputKind())
    }

    @Test
    fun manualContextOverridesOnlyCapacityAndCanBeRemoved() {
        val route = groupCatalogModel("opaque", "team")
        val api = ModelContextMetadata(capacity = 65536, tools = false, modelId = "gpt-5")
        val public = ModelContextMetadata(
            32768, 2048, reasoning = true, reasoningLevels = listOf("slow", "fast"), defaultReasoningLevel = "fast",
            tools = true, modelId = "gpt-4o",
        )
        val manual = resolveModelContext(route, api, 16384, public)
        assertEquals(16384L, manual.contextWindow)
        assertEquals("manual", manual.contextWindowSource)
        assertEquals("opaque", manual.id)
        assertEquals("gpt-5", manual.modelId)
        assertEquals(false, manual.tools)
        assertEquals(2048L, manual.maxTokens)
        assertEquals(listOf("slow", "fast"), manual.reasoningLevels)
        assertEquals("fast", manual.defaultReasoningLevel)
        val automatic = resolveModelContext(manual, api, null, public)
        assertEquals(65536L, automatic.contextWindow)
        assertEquals("api", automatic.contextWindowSource)
        val fromCatalog = resolveModelContext(route, api.copy(capacity = 1), MAX_MODEL_CONTEXT + 1, public)
        assertEquals(32768L, fromCatalog.contextWindow)
        assertEquals("catalog", fromCatalog.contextWindowSource)
    }

    @Test
    fun explicitDenialClearsConflictingLevelsDefaultsAndPreviousSelection() {
        val disabled = parse(
            """[{"id":"route","modelId":"gpt-5","reasoning":false,"thinking":true,
                 "reasoningLevels":["high"],"defaultReasoningLevel":"high","capabilities":["thinking"]}]""",
        ).getValue("route")
        val lower = ModelContextMetadata(reasoning = true, reasoningLevels = listOf("high"), defaultReasoningLevel = "high")
        assertEquals(ModelContextMetadata(reasoning = false, modelId = "gpt-5"), disabled.withFallback(lower))
        val previous = groupCatalogModel("route", null).copy(reasoning = true, selectedReasoningLevel = "high")
        val result = resolveModelContext(previous, disabled, null, lower)
        assertFalse(result.reasoning)
        assertTrue(result.reasoningLevels.isEmpty())
        assertNull(result.defaultReasoningLevel)
        assertNull(result.selectedReasoningLevel)
    }

    @Test
    fun explicitLevelsReplaceRatherThanExtendCatalogLevels() {
        val lower = ModelContextMetadata(reasoning = true, reasoningLevels = listOf("low", "high"), defaultReasoningLevel = "high")
        val primary = ModelContextMetadata(reasoningLevels = listOf("low", "native"))
        val merged = primary.withFallback(lower)
        assertEquals(true, merged.reasoning)
        assertEquals(primary.reasoningLevels, merged.reasoningLevels)
        assertNull(merged.defaultReasoningLevel)
        val model = groupCatalogModel("gpt-5", null).copy(selectedReasoningLevel = "native")
        val resolved = resolveModelContext(model, primary, null, lower)
        assertEquals("native", resolved.selectedReasoningLevel)
        assertEquals(primary.reasoningLevels, resolved.reasoningLevels)
    }

    @Test
    fun onlyPlainReasoningUsesTheStandardPresetAfterBundledLookup() {
        val plain = resolve(""""supports_reasoning":true""")
        assertTrue(plain.reasoning)
        assertEquals(listOf("minimal", "low", "medium", "high"), plain.reasoningLevels)
        assertEquals("medium", plain.defaultReasoningLevel)
        assertNull(plain.selectedReasoningLevel)
        val bundled = resolve(""""modelId":"gpt-5.2","reasoning":true""")
        assertEquals(listOf("none", "low", "medium", "high", "xhigh"), bundled.reasoningLevels)
        assertEquals(400000L, bundled.contextWindow)
        assertEquals(128000L, bundled.maxTokens)
        assertEquals(true, bundled.tools)
        assertEquals("catalog", bundled.contextWindowSource)
        val budget = resolve(""""reasoning":true""", "gemini-2.5-pro")
        assertTrue(budget.reasoning)
        assertTrue(budget.reasoningLevels.isEmpty())
        assertNull(budget.defaultReasoningLevel)
    }

    @Test
    fun nonEffortModesSurviveCachingAndPreventLowerPriorityPresets() {
        for (type in listOf("fixed", "toggle", "budget_tokens")) {
            val item = parse(
                """[{"id":"gpt-5","reasoning":true,"reasoning_options":[{"type":"$type","values":["skip"]}]}]""",
            ).getValue("gpt-5")
            val restored = Json.decodeFromString<ModelContextMetadata>(Json.encodeToString(item))
            val model = resolveModelContext(groupCatalogModel("gpt-5", null), restored, null)
            assertTrue(model.reasoning, type)
            assertTrue(model.reasoningLevels.isEmpty(), type)
            assertNull(model.defaultReasoningLevel, type)
        }
        val mixed = resolve(""""reasoning_options":[{"type":"toggle"},{"type":"effort","values":["custom"]}]""")
        assertEquals(listOf("custom"), mixed.reasoningLevels)
    }

    @Test
    fun refreshedCatalogReplacesAnEarlierPresetAndInvalidatesItsSelection() {
        val previous = resolve(""""reasoning":true""").copy(selectedReasoningLevel = "medium")
        val fixed = parse("""[{"id":"route","reasoning":true,"reasoning_options":[{"type":"fixed"}]}]""").getValue("route")
        val refreshed = resolveModelContext(previous, ModelContextMetadata(reasoning = true), null, fixed)
        assertTrue(refreshed.reasoning)
        assertTrue(refreshed.reasoningLevels.isEmpty())
        assertNull(refreshed.selectedReasoningLevel)
        assertNull(refreshed.defaultReasoningLevel)
        val denied = resolveModelContext(previous, null, null, ModelContextMetadata(reasoning = false))
        assertFalse(denied.reasoning)
        assertTrue(denied.reasoningLevels.isEmpty())
        val remapped = resolveModelContext(previous, ModelContextMetadata(modelId = "gpt-4o"), null)
        assertEquals("route", remapped.id)
        assertFalse(remapped.reasoning)
    }

    @Test
    fun legacyCacheDecodesAndUnrecognizedNamesDoNotImplyCapabilities() {
        val old = Json.decodeFromString<CachedModelContext>("""{"metadata":{"capacity":4096,"maxOutputTokens":512},"fetchedAt":42}""")
        assertEquals(ModelContextMetadata(4096, 512), old.metadata)
        val name = "console-thinking-o3-reasoner-r1"
        val unknown = resolveModelContext(groupCatalogModel(name, null), null, null)
        assertFalse(unknown.reasoning)
        assertTrue(unknown.reasoningLevels.isEmpty())
        assertNull(unknown.contextWindow)
        assertNull(unknown.tools)
        assertEquals("unknown", unknown.contextWindowSource)
        assertTrue(parse("""["$name",{"id":"$name"}]""").isEmpty())
    }

    @Test
    fun untrustedFieldsAreBoundedAndInvalidValuesStayUnknown() {
        val entries = (1..70).joinToString { "\"level-$it\"" }
        val result = parse(
            """[null,{"id":12,"reasoning":true},{"id":"${"a".repeat(1025)}","tools":true},
              {"id":"valid","reasoning":"false","tools":"true","context_length":-1,"max_output_tokens":10000001,
               "input":[null,"text"],"output":["${"a".repeat(33)}"],
               "reasoning_levels":[false,null,"${"b".repeat(65)}",$entries]}]""",
        )
        assertEquals(setOf("valid"), result.keys)
        assertEquals(ModelContextMetadata(reasoning = true, reasoningLevels = (1..32).map { "level-$it" }), result["valid"])
    }
}
