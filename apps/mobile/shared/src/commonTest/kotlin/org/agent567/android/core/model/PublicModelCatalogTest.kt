package org.agent567.android.core.model

import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class PublicModelCatalogTest {
    private fun parse(index: String, details: String) = publicModelMetadata(
        Json.parseToJsonElement(index).jsonObject,
        Json.parseToJsonElement(details).jsonObject,
    )

    @Test
    fun vendorSelectsTheRightPlanAndQualifiedNamesKeepTheirOwnEfforts() {
        // The two Volcengine plans in the Chinese feed share an ID but expose different efforts.
        val models = parse(
            """{"success":true,"data":[
                {"status":1,"name_rule":0,"model_name":"doubao-seed-evolving","vendor_name":"Volcengine Ark","tags":"推理,工具,多模态,1M"}
            ]}""",
            """{
                "volcengine-coding-plan":{"name":"Volcengine Ark Coding Plan","models":{
                    "doubao-seed-evolving":{"reasoning":true,"limit":{"context":1048576,"output":262144},
                        "reasoning_options":[{"type":"effort","values":["none","low","high"]}]}
                }},
                "volcengine":{"name":"Volcengine Ark","models":{
                    "doubao-seed-evolving":{"reasoning":true,"tool_call":true,
                        "modalities":{"input":["text","image","video","pdf"],"output":["text"]},
                        "limit":{"context":1048576,"input":1048576,"output":262144},
                        "reasoning_options":[{"type":"effort","values":["none","low","medium","high"]}]}
                }}
            }""",
        )
        val selected = models.getValue("doubao-seed-evolving")
        assertEquals(models.getValue("volcengine/doubao-seed-evolving"), selected)
        assertEquals(listOf("none", "low", "medium", "high"), selected.reasoningLevels)
        assertEquals(listOf("text", "image", "video", "pdf"), selected.input)
        assertEquals(listOf("text"), selected.output)
        assertEquals(true, selected.tools)
        assertEquals(1048576L, selected.capacity)
        assertEquals(1048576L, selected.maxInputTokens)
        assertEquals(262144L, selected.maxOutputTokens)
        val other = models.getValue("volcengine-coding-plan/doubao-seed-evolving")
        assertEquals(listOf("none", "low", "high"), other.reasoningLevels)
        assertNull(other.maxInputTokens)
    }

    @Test
    fun ambiguousShortIdsAndMismatchedVendorsCannotBorrowAnotherProvidersLimits() {
        val models = parse(
            """{"success":true,"data":[
                {"status":1,"name_rule":0,"model_name":"ambiguous","vendor_name":"Shared"},
                {"status":1,"name_rule":0,"model_name":"mismatch","vendor_name":"Other"},
                {"status":0,"name_rule":0,"model_name":"disabled","tags":"推理"},
                {"status":1,"name_rule":1,"model_name":"pattern","tags":"推理"}
            ]}""",
            """{
                "one":{"name":"Shared","models":{
                    "ambiguous":{"limit":{"context":8192}},"unlisted":{"tool_call":true},
                    "mismatch":{"limit":{"context":16384}},"old":{"status":"deprecated","reasoning":true}
                }},
                "two":{"name":"Shared","models":{
                    "ambiguous":{"limit":{"context":32768}},"unlisted":{"tool_call":false}
                }}
            }""",
        )
        assertEquals(setOf("one/ambiguous", "two/ambiguous", "one/unlisted", "two/unlisted", "one/mismatch"), models.keys)
        assertEquals(8192L, models.getValue("one/ambiguous").capacity)
        assertEquals(32768L, models.getValue("two/ambiguous").capacity)
        assertEquals(false, models.getValue("two/unlisted").tools)
    }

    @Test
    fun caseFallbackUsesOnlyTheIndexedVendorAndKeepsTheOriginalKeys() {
        val models = parse(
            """{"success":true,"data":[
                {"status":1,"name_rule":0,"model_name":"DeepSeek-V4-Pro","vendor_name":"DeepSeek","tags":"推理,工具,开源权重,1M"},
                {"status":1,"name_rule":0,"model_name":"DEEPSEEK-V4-PRO","vendor_name":"Unknown","tags":"推理"},
                {"status":1,"name_rule":0,"model_name":"Deepseek-v4-pro","tags":"推理"}
            ]}""",
            """{
                "other":{"name":"Other","models":{"deepseek-v4-pro":{"limit":{"context":8192}}}},
                "deepseek":{"name":"DeepSeek","models":{
                    "deepseek-v4-pro":{"reasoning":true,"tool_call":true,"limit":{"context":1048576,"output":393216},
                        "reasoning_options":[{"type":"toggle"},{"type":"effort","values":["low","high","max"]}]}
                }}
            }""",
        )
        val alias = models.getValue("DeepSeek-V4-Pro")
        assertEquals(models.getValue("deepseek/deepseek-v4-pro"), alias)
        assertEquals(1048576L, alias.capacity)
        assertEquals(393216L, alias.maxOutputTokens)
        assertEquals(true, alias.tools)
        assertEquals(listOf("low", "high", "max"), alias.reasoningLevels)
        assertEquals(8192L, models.getValue("other/deepseek-v4-pro").capacity)
        assertNull(models["deepseek-v4-pro"])
        assertNull(models["DEEPSEEK-V4-PRO"])
        assertNull(models["Deepseek-v4-pro"])
    }

    @Test
    fun exactCaseWinsButAmbiguousAliasesDoNotFallBackToTags() {
        val models = parse(
            """{"success":true,"data":[
                {"status":1,"name_rule":0,"model_name":"Route","vendor_name":"Shared"},
                {"status":1,"name_rule":0,"model_name":"ROUTE","vendor_name":"Shared","tags":"推理"}
            ]}""",
            """{"shared":{"name":"Shared","models":{
                "Route":{"limit":{"context":8192}},"route":{"limit":{"context":32768}}
            }}}""",
        )
        assertEquals(8192L, models.getValue("Route").capacity)
        assertEquals(32768L, models.getValue("route").capacity)
        assertNull(models["ROUTE"])
    }

    @Test
    fun deprecatedDetailsAndIndexTagsCannotReappearAsReasoningModels() {
        val models = parse(
            """{"success":true,"data":[
                {"status":1,"name_rule":0,"model_name":"old","vendor_name":"A","tags":"推理"},
                {"status":1,"name_rule":0,"model_name":"Flash","vendor_name":"A","tags":"推理"},
                {"status":1,"name_rule":0,"model_name":"retired","vendor_name":"A","tags":"推理， 已弃用"}
            ]}""",
            """{
                "a":{"name":"A","models":{
                    "old":{"status":"deprecated","reasoning":true},"Old":{"tool_call":true},
                    "flash":{"status":"deprecated","reasoning":true}
                }},
                "b":{"name":"B","models":{"old":{"reasoning":false}}}
            }""",
        )
        assertEquals(setOf("Old", "a/Old", "b/old"), models.keys)
        assertEquals(false, models.getValue("b/old").reasoning)
    }

    @Test
    fun reasoningTagsFillGapsButRespectDenialsAndProviderOptions() {
        val models = parse(
            """{"success":true,"data":[
                {"status":1,"name_rule":0,"model_name":"tagged","tags":"工具， 推理 ，1M"},
                {"status":1,"name_rule":0,"model_name":"disabled","tags":"推理,工具"},
                {"status":1,"name_rule":0,"model_name":"partial","tags":"推理增强"}
            ]}""",
            """{"deepseek":{"name":"DeepSeek","models":{
                "disabled":{"reasoning":false,"reasoning_options":[{"type":"effort","values":["high"]}]},
                "toggle":{"reasoning":true,"reasoning_options":[{"type":"toggle"}]}
            }}}""",
        )
        assertEquals(ModelContextMetadata(reasoning = true), models["tagged"])
        assertNull(models["partial"])
        assertEquals(ModelContextMetadata(reasoning = false), models["disabled"])
        val toggle = resolveModelContext(groupCatalogModel("toggle", null), null, null, models.getValue("toggle"))
        assertTrue(toggle.reasoning)
        assertTrue(toggle.reasoningLevels.isEmpty())
    }

    private val stale = PublicModelSnapshot(0L, mapOf("previous" to ModelContextMetadata(capacity = 8192)))
    private val replacement = mapOf("next" to ModelContextMetadata(
        capacity = 65536, maxInputTokens = 49152, maxOutputTokens = 16384, tools = false,
        reasoning = true, reasoningLevels = listOf("low", "high"), defaultReasoningLevel = "high",
    ))

    @Test
    fun freshSnapshotSkipsDownloadAndForcedSyncPersistsTheWholeReplacement() = runBlocking {
        var disk = Json.encodeToString(stale.copy(fetchedAt = System.currentTimeMillis()))
        fun open() = PublicModelCatalog(
            load = { Json.decodeFromString<PublicModelSnapshot>(disk) },
            save = { disk = Json.encodeToString(it) },
        )
        val catalog = open()
        var downloads = 0
        val fetch = suspend {
            downloads++
            replacement
        }
        assertTrue(catalog.refresh(force = false, fetch = fetch))
        assertEquals(0, downloads)
        assertEquals(stale.models["previous"], catalog.lookup("previous"))
        assertTrue(catalog.refresh(force = true, fetch = fetch))
        assertEquals(1, downloads)
        assertNull(catalog.lookup("previous"))
        val reopened = open()
        reopened.restore()
        assertEquals(replacement["next"], reopened.lookup("next"))
        assertNull(reopened.lookup("previous"))
        assertTrue(reopened.refresh(force = false, fetch = fetch))
        assertEquals(1, downloads)
    }

    @Test
    fun failedRefreshPreservesTheLastSnapshotAndForceBypassesBackoff() = runBlocking {
        var disk = stale
        var writes = 0
        val catalog = PublicModelCatalog(load = { disk }, save = { writes++; disk = it })
        assertFalse(catalog.refresh(force = false) { error("offline") })
        assertFalse(catalog.refresh(force = false) { replacement })
        assertFalse(catalog.refresh(force = true) { emptyMap() })
        assertFalse(catalog.refresh(force = true) {
            parse("""{"success":true,"data":[{"model_name":"next","name_rule":0,"status":1}]}""", "{}")
        })
        assertEquals(0, writes)
        assertEquals(stale, disk)
        assertEquals(stale.models["previous"], catalog.lookup("previous"))
        assertTrue(catalog.refresh(force = true) { replacement })
        assertEquals(1, writes)
        assertEquals(replacement, disk.models)
        assertEquals(replacement["next"], catalog.lookup("next"))
    }

    @Test
    fun failedSaveNeverPublishesAnUnpersistedSnapshot() = runBlocking {
        val catalog = PublicModelCatalog(load = { stale }, save = { error("disk full") })
        assertFalse(catalog.refresh(force = true) { replacement })
        assertEquals(stale.models["previous"], catalog.lookup("previous"))
        assertNull(catalog.lookup("next"))
    }

    @Test
    fun cancelledDownloadPropagatesAndAllowsImmediateRetry() = runBlocking {
        val catalog = PublicModelCatalog(load = { stale }, save = {})
        assertFailsWith<CancellationException> {
            catalog.refresh(force = false) { throw CancellationException("cancelled") }
        }
        assertEquals(stale.models["previous"], catalog.lookup("previous"))
        assertTrue(catalog.refresh(force = false) { replacement })
        assertEquals(replacement["next"], catalog.lookup("next"))
    }

    @Test
    fun simultaneousRefreshesShareOneRestoreDownloadAndSave() = runBlocking {
        val loads = AtomicInteger()
        val downloads = AtomicInteger()
        val saves = AtomicInteger()
        val started = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val catalog = PublicModelCatalog(
            load = { loads.incrementAndGet(); stale },
            save = { saves.incrementAndGet() },
        )
        withTimeout(10_000) {
            val requests = List(8) {
                async(start = CoroutineStart.UNDISPATCHED) {
                    catalog.refresh(force = false) {
                        downloads.incrementAndGet()
                        started.complete(Unit)
                        release.await()
                        replacement
                    }
                }
            }
            started.await()
            release.complete(Unit)
            assertTrue(requests.awaitAll().all { it })
        }
        assertEquals(1, loads.get())
        assertEquals(1, downloads.get())
        assertEquals(1, saves.get())
        assertEquals(replacement["next"], catalog.lookup("next"))
    }

    @Test
    fun restoreReadsThePreviousSnapshotWhileTheDownloadIsSuspended() = runBlocking {
        val started = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val catalog = PublicModelCatalog(load = { stale }, save = {})
        val download = async {
            catalog.refresh(force = true) {
                started.complete(Unit)
                release.await()
                replacement
            }
        }
        try {
            withTimeout(10_000) {
                started.await()
                catalog.restore()
                assertEquals(stale.models["previous"], catalog.lookup("previous"))
                assertNull(catalog.lookup("next"))
                assertFalse(download.isCompleted)
            }
        } finally {
            release.complete(Unit)
        }
        assertTrue(download.await())
        assertNull(catalog.lookup("previous"))
        assertEquals(replacement["next"], catalog.lookup("next"))
    }
}
