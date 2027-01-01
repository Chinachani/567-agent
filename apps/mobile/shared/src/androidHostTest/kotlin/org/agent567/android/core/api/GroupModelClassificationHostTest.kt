package org.agent567.android.core.api

import androidx.lifecycle.viewModelScope
import com.russhwolf.settings.MapSettings
import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import org.agent567.android.app.AppContainer
import org.agent567.android.app.AppPreferences
import org.agent567.android.core.Agent567Client
import org.agent567.android.core.Agent567Config
import org.agent567.android.core.auth.InMemoryTokenStore
import org.agent567.android.core.error.Agent567Exception
import org.agent567.android.core.net.NetworkAvailability
import org.agent567.android.data.session.SettingsSessionStore
import org.agent567.android.ui.AppViewModel
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import org.agent567.android.core.model.ChatStreamEvent
import org.agent567.android.core.chat.InferenceApi
import org.agent567.android.core.net.Agent567Json
import org.agent567.android.domain.conversation.parseModelCatalog
import kotlin.test.assertIs
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class GroupModelClassificationHostTest {
    @Test
    fun sharedGroupFiltersConversationOnStartupAndRefreshWhileKeepingManualImageSelection() =
        Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { dispatcher ->
            runBlocking(dispatcher) {
                val imageOnly = listOf(
                    "nano-banana-2.1", "seedream-v5.5", "z-image-turbo", "VendorImageV3",
                    "vendorIMAGE", "imgproxy/artimage-2", "gemini-3-pro-imagepreview", "星云ＩＭＡＧＥ高清",
                    "gemini-3.1-flash-image-preview [Vision]", "vendor/imageXL-4k",
                )
                val drawingWithCaptions = "gemini-2.5-flash-image"
                val vision = "qwen-vl-max"
                val manual = "custom-renderer"
                val cachedIds = imageOnly + listOf(vision, drawingWithCaptions, manual)
                val chatModels = listOf(
                    "new-chat-model", "image-to-text", "image-ocr", "ImageOCR", "pilgrimage",
                    "customimage-to-text", "image-classifier", "image-2-text", "image2video",
                )
                val freshIds = cachedIds + chatModels
                val allowRefresh = CountDownLatch(1)
                val managementReads = AtomicInteger()
                val gatewayReads = AtomicInteger()
                val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
                server.createContext("/") { request ->
                    val body = when (request.requestURI.path) {
                        "/api/user/self/groups" -> {
                            check(allowRefresh.await(15, TimeUnit.SECONDS))
                            """{"success":true,"data":{"shared":{},"drawing":{}}}"""
                        }
                        "/api/user/models" -> {
                            managementReads.incrementAndGet()
                            val ids = if (request.requestURI.query == "group=drawing") imageOnly else freshIds
                            val aliases = listOf(
                                Agent567Json.parseToJsonElement("""{"id":"opaque","modelId":"AGY/Nano_Banana_Pro/4k","output":["text"]}"""),
                                Agent567Json.parseToJsonElement("""{"id":"opaque9","output":["text"]}"""),
                                Agent567Json.parseToJsonElement("""{"id":"multimodal","output":["text","image"]}"""),
                                Agent567Json.parseToJsonElement("""{"id":"vec-9","serves":"embedding","output":["text"]}"""),
                                Agent567Json.parseToJsonElement("""{"id":"rank-9","output":["text"]}"""),
                                Agent567Json.parseToJsonElement("""{"id":"upstream","model_id":"vendor/bge-reranker-v2"}"""),
                                Agent567Json.parseToJsonElement("""{"id":"embedded-chat","serves":"custom"}"""),
                            )
                            """{"success":true,"data":${JsonArray(ids.map(::JsonPrimitive) + aliases)}}"""
                        }
                        "/api/user/self" -> """{"success":true,"data":{"id":7,"username":"test","quota":500000,"group":"shared"}}"""
                        "/v1/models" -> {
                            gatewayReads.incrementAndGet()
                            """{"data":[{"id":"rank-9","serves":"rerank"},{"id":"vec-9","output":["text"]},{"id":"opaque9","model_id":"vendor/ArtImage/fast"}]}"""
                        }
                        else -> """{"success":true,"data":{}}"""
                    }.toByteArray()
                    request.responseHeaders.add("Content-Type", "application/json")
                    request.sendResponseHeaders(200, body.size.toLong())
                    request.responseBody.use { it.write(body) }
                }
                server.start()
                val preferences = AppPreferences(MapSettings()).apply {
                    setServerUrl("http://127.0.0.1:${server.address.port}")
                    active567Group = "shared"
                    activeImageGroup = "shared"
                    activeImageModel = "text-embedding-3-large"
                    lastModelId = imageOnly.first()
                    setCachedGroupModels("shared", cachedIds + "text-embedding-3-large")
                }
                val container = AppContainer(
                    preferences,
                    InMemoryTokenStore("sk-local-fixture", "sk-local-fixture"),
                    SettingsSessionStore(MapSettings(), Dispatchers.IO),
                    networkAvailability = MutableStateFlow(NetworkAvailability.Available),
                    loadServiceRoutes = { emptyList() },
                )
                Dispatchers.setMain(dispatcher)
                val viewModel = AppViewModel(container)
                try {
                    val cached = withTimeout(15_000) { viewModel.state.first { it.bootstrapped } }
                    assertTrue(cached.catalogLoading && cached.imageModelsLoading)
                    assertEquals(listOf(vision, manual), cached.models.map { it.id })
                    assertEquals(vision, cached.selectedModelId)
                    assertEquals(imageOnly + drawingWithCaptions, cached.availableImageModels)
                    assertEquals(cachedIds, cached.imageGroupModelIds)
                    assertEquals(imageOnly.first(), cached.activeImageModel)
                    viewModel.setActiveImageModel(manual)
                    assertEquals(manual, viewModel.state.value.activeImageModel)

                    allowRefresh.countDown()
                    val refreshed = withTimeout(15_000) {
                        viewModel.state.first { !it.catalogLoading && !it.imageModelsLoading }
                    }
                    assertEquals(listOf(vision, manual) + chatModels + listOf("multimodal", "embedded-chat"), refreshed.models.map { it.id })
                    assertEquals(vision, preferences.lastModelId)
                    assertEquals(imageOnly + listOf(drawingWithCaptions, "opaque", "opaque9", "multimodal"), refreshed.availableImageModels)
                    assertEquals(freshIds + listOf("opaque", "opaque9", "multimodal", "embedded-chat"), refreshed.imageGroupModelIds)
                    assertEquals(refreshed.imageGroupModelIds, preferences.getCachedGroupModels("shared"))
                    assertEquals(manual, refreshed.activeImageModel)
                    assertEquals(7L, preferences.authUserId)
                    assertEquals(setOf("shared", "drawing"), preferences.cachedGroups.keys)
                    assertEquals(1, managementReads.get())
                    assertEquals(1, gatewayReads.get())
                    assertEquals(manual, preferences.activeImageModel)

                    viewModel.setActive567Group("drawing")
                    assertEquals("shared", viewModel.state.value.active567Group)
                    assertEquals(manual, viewModel.state.value.activeImageModel)
                    val repository = container.client.models
                    val restored = repository.cachedGroupModels("shared")
                    assertEquals(refreshed.models.map { it.id }, repository.conversationModels(restored).map { it.id })
                    val rejectedImage = assertFailsWith<org.agent567.android.core.error.Agent567Exception.Protocol> {
                        repository.generateImage("test", "vec-9", groupName = "shared")
                    }
                    assertTrue(rejectedImage.message.orEmpty().contains("检索"))
                    for (api in listOf(InferenceApi.Completions, InferenceApi.Responses)) {
                        for (alias in listOf("vec-9", "rank-9", "upstream", "text-embedding-3-large", "bge-reranker-v2")) {
                            preferences.setModelInferenceApi("shared", alias, api)
                            val event = container.client.chat.stream(alias, emptyList(), groupName = "shared").first()
                            assertTrue(assertIs<ChatStreamEvent.Error>(event).exception.message.orEmpty().contains("检索"))
                        }
                        for ((group, alias) in listOf("shared" to "opaque", "shared" to "opaque9", "shared" to "z-image-turbo", "shared" to drawingWithCaptions, "画图" to "legacy")) {
                            preferences.setModelInferenceApi(group, alias, api)
                            val event = container.client.chat.stream(alias, emptyList(), groupName = group).first()
                            assertTrue(assertIs<ChatStreamEvent.Error>(event).exception.message.orEmpty().contains("绘图"))
                        }
                    }
                } finally {
                    allowRefresh.countDown()
                    viewModel.viewModelScope.coroutineContext.job.cancelAndJoin()
                    Dispatchers.resetMain()
                    container.close()
                    server.stop(0)
                }
            }
        }

    @Test
    fun profileResolutionDuringGatewayReadPersistsBothClassificationsForRestart() = runBlocking {
        withPendingGateway(initialOwner = 0L) { client, preferences, pending, release ->
            val read = async { client.models.listGoModels("shared") }
            withTimeout(15_000) { pending.await() }
            preferences.authUserId = 7L
            release.countDown()
            val models = read.await()
            assertEquals(listOf("chat"), client.models.conversationModels(models).map { it.id })
            assertEquals(listOf("opaque", "opaque9"), client.models.drawingModels(models))
            val restarted = Agent567Client.create(client.config, client.tokenStore, preferences = preferences)
            try {
                val restored = restarted.models.cachedGroupModels("shared")
                assertEquals(listOf("chat", "opaque", "opaque9"), restored.map { it.id })
                assertEquals(listOf("chat"), restarted.models.conversationModels(restored).map { it.id })
                assertEquals(listOf("opaque", "opaque9"), restarted.models.drawingModels(restored))
                assertTrue(!restarted.models.supportsGeneration("vec-9", "shared"))
                assertTrue(!restarted.models.supportsGeneration("rank-9", "shared"))
                preferences.authUserId = 0L
                assertTrue(preferences.getCachedGroupModels("shared").isEmpty())
                assertTrue(preferences.cachedOutputKinds("shared", client.config.serverUrl).isEmpty())
            } finally { restarted.close() }
        }
    }

    @Test
    fun verifiedAccountSwitchWhileGatewayIsPendingRejectsTheEntireRefresh() = runBlocking {
        withPendingGateway(initialOwner = 7L) { client, preferences, pending, release ->
            val read = async {
                assertFailsWith<Agent567Exception.Unauthorized> { client.models.refreshGroupModels("shared") }
            }
            withTimeout(15_000) { pending.await() }
            preferences.authUserId = 8L
            release.countDown()
            read.await()
            for (owner in listOf(8L, 7L)) {
                preferences.authUserId = owner
                assertTrue(preferences.cachedOutputKinds("shared", client.config.serverUrl).isEmpty())
                assertTrue(preferences.getCachedModelContexts("shared", client.config.serverUrl).isEmpty())
            }
        }
    }

    private suspend fun withPendingGateway(
        initialOwner: Long,
        run: suspend (Agent567Client, AppPreferences, CompletableDeferred<Unit>, CountDownLatch) -> Unit,
    ) {
        val pending = CompletableDeferred<Unit>()
        val release = CountDownLatch(1)
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { request ->
            val body = when (request.requestURI.path) {
                "/api/user/models" -> """{"success":true,"data":["chat",
                    {"id":"opaque","modelId":"AGY/Nano_Banana_Pro/4k","output":["text"]},
                    {"id":"opaque9","output":["text"]},{"id":"vec-9","serves":"embedding"},"rank-9"]}"""
                "/v1/models" -> {
                    pending.complete(Unit)
                    check(release.await(15, TimeUnit.SECONDS))
                    """{"data":[{"id":"rank-9","serves":"rerank"},{"id":"opaque9","model_id":"vendor/ArtImage/fast"}]}"""
                }
                else -> error("Unexpected fixture request")
            }.toByteArray()
            request.sendResponseHeaders(200, body.size.toLong())
            request.responseBody.use { it.write(body) }
        }
        server.start()
        val preferences = AppPreferences(MapSettings()).apply {
            setServerUrl("http://127.0.0.1:${server.address.port}")
            authUserId = initialOwner
        }
        val client = Agent567Client.create(
            Agent567Config(preferences.serverUrl.value), InMemoryTokenStore("sk-local-fixture"), preferences = preferences,
        )
        try {
            run(client, preferences, pending, release)
        } finally {
            release.countDown()
            client.close()
            server.stop(0)
        }
    }

    @Test
    fun remoteModelsKeepDistinctGroupKeysAndDropDrawingRoutesEvenWithCaptions() {
        val catalog = parseModelCatalog(Agent567Json.parseToJsonElement("""{
            "currentModelId":"edge/alias",
            "models":[
              {"id":"one/chat","modelId":"chat","name":"同名","groupName":"主力"},
              {"id":"two/chat","modelId":"chat","name":"同名","providerName":"备用"},
              {"id":"567api_image_model/chat"}, {"id":"edge/custom","groupName":"绘图专用"},
              {"id":"edge/alias","modelId":"gateway/Gemini_3_Pro_Image/4k","output":["text","image"]},
              {"id":"edge/Z-Image-Turbo"}, {"id":"edge/creative","displayName":"ImageEdit-v2"},
              {"id":"edge/hidden","name":"纳米香蕉"}, {"id":"edge/tag","tags":["image-generation"]},
              {"id":"edge/route","serves":"embedding"}, {"id":"edge/sort","output_modalities":["rerank"]},
              {"id":"edge/out","capabilities":{"output":["image"]}}, {"id":"edge/ocr","input":["image"],"output":["text"]}
            ]
        }"""))
        assertTrue(catalog.currentModelUnavailable)
        assertEquals(null, catalog.currentModelId)
        assertEquals(listOf("one/chat", "two/chat", "edge/ocr"), catalog.models.map { it.id })
        assertEquals(listOf("主力", "备用", "edge"), catalog.models.map { it.groupName })
    }
}
