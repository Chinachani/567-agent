package org.agent567.android.core.api

import androidx.lifecycle.viewModelScope
import com.russhwolf.settings.MapSettings
import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.asCoroutineDispatcher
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
import org.agent567.android.core.auth.InMemoryTokenStore
import org.agent567.android.core.net.NetworkAvailability
import org.agent567.android.data.session.SettingsSessionStore
import org.agent567.android.ui.AppViewModel
import kotlin.test.Test
import kotlin.test.assertEquals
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
                val imageOnly = listOf("nano-banana-2.1", "seedream-v5.5")
                val drawingWithCaptions = "gemini-2.5-flash-image"
                val vision = "qwen-vl-max"
                val manual = "custom-renderer"
                val cachedIds = imageOnly + listOf(vision, drawingWithCaptions, manual)
                val freshIds = cachedIds + "new-chat-model"
                val allowRefresh = CountDownLatch(1)
                val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
                server.createContext("/") { request ->
                    val body = when (request.requestURI.path) {
                        "/api/user/self/groups" -> {
                            check(allowRefresh.await(15, TimeUnit.SECONDS))
                            """{"success":true,"data":{"shared":{},"drawing":{}}}"""
                        }
                        "/api/user/models" -> {
                            val ids = if (request.requestURI.query == "group=drawing") imageOnly else freshIds
                            val aliases = listOf(
                                Agent567Json.parseToJsonElement("""{"id":"opaque","modelId":"AGY/Nano_Banana_Pro/4k","output":["text"]}"""),
                                Agent567Json.parseToJsonElement("""{"id":"multimodal","output":["text","image"]}"""),
                            )
                            """{"success":true,"data":${JsonArray(ids.map(::JsonPrimitive) + aliases)}}"""
                        }
                        "/api/user/self" -> """{"success":true,"data":{"id":7,"username":"test","quota":500000,"group":"shared"}}"""
                        "/v1/models" -> """{"data":[]}"""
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
                    lastModelId = imageOnly.first()
                    setCachedGroupModels("shared", cachedIds)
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
                    assertEquals(listOf(vision, manual), cached.models.map { it.id })
                    assertEquals(vision, cached.selectedModelId)
                    assertEquals(imageOnly + drawingWithCaptions, cached.availableImageModels)
                    assertEquals(cachedIds, cached.imageGroupModelIds)
                    viewModel.setActiveImageModel(manual)
                    assertEquals(manual, viewModel.state.value.activeImageModel)

                    allowRefresh.countDown()
                    val refreshed = withTimeout(15_000) {
                        viewModel.state.first { !it.catalogLoading && !it.imageModelsLoading }
                    }
                    assertEquals(listOf(vision, manual, "new-chat-model", "multimodal"), refreshed.models.map { it.id })
                    assertEquals(vision, preferences.lastModelId)
                    assertEquals(imageOnly + listOf(drawingWithCaptions, "opaque", "multimodal"), refreshed.availableImageModels)
                    assertEquals(freshIds + listOf("opaque", "multimodal"), refreshed.imageGroupModelIds)
                    assertEquals(freshIds + listOf("opaque", "multimodal"), preferences.getCachedGroupModels("shared"))
                    assertEquals(manual, refreshed.activeImageModel)

                    viewModel.setActive567Group("drawing")
                    assertEquals("shared", viewModel.state.value.active567Group)
                    assertEquals(manual, viewModel.state.value.activeImageModel)
                    val repository = container.client.models
                    val restored = repository.cachedGroupModels("shared")
                    assertEquals(refreshed.models.map { it.id }, repository.conversationModels(restored).map { it.id })
                    for (api in listOf(InferenceApi.Completions, InferenceApi.Responses)) {
                        for ((group, alias) in listOf("shared" to "opaque", "shared" to drawingWithCaptions, "画图" to "legacy")) {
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
    fun remoteModelsKeepDistinctGroupKeysAndDropDrawingRoutesEvenWithCaptions() {
        val catalog = parseModelCatalog(Agent567Json.parseToJsonElement("""{
            "currentModelId":"edge/alias",
            "models":[
              {"id":"one/chat","modelId":"chat","name":"同名","groupName":"主力"},
              {"id":"two/chat","modelId":"chat","name":"同名","providerName":"备用"},
              {"id":"567api_image_model/chat"}, {"id":"edge/custom","groupName":"绘图专用"},
              {"id":"edge/alias","modelId":"gateway/Gemini_3_Pro_Image/4k","output":["text","image"]},
              {"id":"edge/hidden","name":"纳米香蕉"}, {"id":"edge/tag","tags":["image-generation"]},
              {"id":"edge/out","capabilities":{"output":["image"]}}, {"id":"edge/ocr","input":["image"],"output":["text"]}
            ]
        }"""))
        assertTrue(catalog.currentModelUnavailable)
        assertEquals(null, catalog.currentModelId)
        assertEquals(listOf("one/chat", "two/chat", "edge/ocr"), catalog.models.map { it.id })
        assertEquals(listOf("主力", "备用", "edge"), catalog.models.map { it.groupName })
    }
}
