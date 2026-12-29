package org.agent567.android.core.api

import androidx.lifecycle.viewModelScope
import com.russhwolf.settings.MapSettings
import com.russhwolf.settings.Settings
import com.sun.net.httpserver.HttpServer
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.InetSocketAddress
import java.nio.file.Files
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.agent567.android.app.StartupPage
import org.agent567.android.app.AppContainer
import org.agent567.android.app.AppPreferences
import org.agent567.android.core.auth.InMemoryTokenStore
import org.agent567.android.core.chat.InferenceApi
import org.agent567.android.core.model.ChatRole
import org.agent567.android.core.net.Agent567Json
import org.agent567.android.core.net.NetworkAvailability
import org.agent567.android.data.session.AndroidMessageImageFileStore
import org.agent567.android.data.session.InMemoryMessageImageFileStore
import org.agent567.android.data.session.SettingsSessionStore
import org.agent567.android.domain.session.LocalMessage
import org.agent567.android.domain.session.MessageImage
import org.agent567.android.domain.session.MessageStatus
import org.agent567.android.domain.session.PendingFileAttachment
import org.agent567.android.domain.session.SessionDraft
import org.agent567.android.domain.session.SessionStore
import org.agent567.android.domain.session.SharedDraftContent
import org.agent567.android.domain.session.QueuedInput
import org.agent567.android.ui.AppViewModel
import org.agent567.android.ui.i18n.Str
import org.agent567.android.ui.navigation.AppRoute
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class ChatQueueHostTest {
    @Test
    fun directSourceFileSurvivesRestartAndStaysInItsConversation() = withHost {
        val source = "/* first */\n".padEnd(108 * 1024 - 15, ' ') + "int last = 42;\n"
        val bytes = source.encodeToByteArray()
        val sid = withChat { vm, store, id ->
            vm.addPendingDocument(PendingFileAttachment("source", "示例.c", "text/x-csrc", bytes, "检查最后一行"))
            vm.onDraftChange("你看一下")
            vm.sendMessage()
            val request = nextRequest()
            val prompt = request.lastUserText()
            assertTrue(prompt.startsWith("你看一下"))
            assertTrue(prompt.contains("示例.c"))
            assertTrue(prompt.contains("检查最后一行"))
            assertTrue(prompt.contains(source))
            request.finish("checked")
            vm.state.first { state -> !state.isStreaming && state.messages.last().content.endsWith("checked") }
            assertTrue(vm.state.value.pendingFiles.isEmpty())
            val sent = store.getMessages(id).single { it.files.isNotEmpty() }
            assertEquals("你看一下", sent.content)
            assertTrue(sent.files.single().textTokens > 32_768)
            assertTrue(sent.files.single().pendingBytes == null)
            id
        }
        withChat(existing = sid) { vm, _, _ ->
            vm.loadSessionWorkbenchDetail("attachment", "source")
            val preview = requireNotNull(vm.state.first { it.workbenchDetail != null }.workbenchDetail)
            assertEquals("text", preview.previewStatus)
            assertEquals(32_768, preview.text.length)
            assertTrue(vm.readWorkbenchAttachment(sid, "source").contentEquals(bytes))
            vm.onDraftChange("最后一行是什么？")
            vm.sendMessage()
            val followup = nextRequest()
            assertEquals("最后一行是什么？", followup.lastUserText())
            assertTrue(followup.messages.any { it.getValue("content").jsonPrimitive.content.contains(source) })
            followup.finish("42")
            vm.state.first { !it.isStreaming && it.messages.last().content == "42" }
        }
        withChat { vm, _, _ ->
            vm.onDraftChange("另一条会话")
            vm.sendMessage()
            val request = nextRequest()
            assertFalse(request.messages.toString().contains("示例.c"))
            request.finish("ok")
            vm.state.first { !it.isStreaming && it.messages.last().content == "ok" }
        }
    }

    @Test
    fun largeAttachmentCanBeSearchedThenReadAfterRestartWithoutAProject() = withHost {
        val source = "开头\n" + "abcdef\n".repeat(30_000) + "发货单号 8534\n结尾"
        val document = PendingFileAttachment("input", "订单.txt", "text/plain", source.encodeToByteArray(), "找发货单号")
        val sid = withChat { vm, store, id ->
            vm.addPendingDocument(document)
            vm.sendMessage()
            val request = nextRequest()
            val prompt = request.lastUserText()
            assertTrue("开头" in prompt && "找发货单号" in prompt && "mobile_attachment_read" in prompt)
            assertTrue("按行读取或搜索，无需绑定项目" in request.messages.toString())
            assertFalse("8534" in prompt)
            val file = store.getMessages(id).single { it.files.isNotEmpty() }.files.single()
            assertTrue(file.textTokens in 1..1_000)
            val key = requireNotNull(file.sha256).take(16)
            assertTrue(key in prompt)
            request.tool("lookup", name = "mobile_attachment_read", arguments = """{"id":"$key","query":"发货单号"}""")
            val result = nextRequest()
            val reply = result.messages.last()
            assertEquals("tool", reply.getValue("role").jsonPrimitive.content)
            assertTrue("发货单号 8534" in reply.getValue("content").jsonPrimitive.content)
            result.finish("found")
            vm.state.first { !it.isStreaming && it.messages.last().content == "先看🔎found" }
            id
        }
        withChat(existing = sid, protocol = InferenceApi.Responses) { vm, store, _ ->
            val key = requireNotNull(store.getMessages(sid).single { it.files.isNotEmpty() }.files.single().sha256).take(16)
            vm.onDraftChange("读最后两行")
            vm.sendMessage()
            val request = nextRequest()
            assertFalse("8534" in request.messages.toString())
            request.tool("read", name = "mobile_attachment_read", arguments = """{"id":"$key","line":30002}""")
            val result = nextRequest()
            val output = result.messages.last()
            assertEquals("function_call_output", output.getValue("type").jsonPrimitive.content)
            assertTrue("结尾" in output.getValue("output").jsonPrimitive.content)
            result.finish("done")
            vm.state.first { !it.isStreaming && it.messages.last().content == "done" }
        }
        withChat { vm, _, _ ->
            vm.onDraftChange("新的会话")
            vm.sendMessage()
            val request = nextRequest()
            assertFalse("mobile_attachment_read" in requests.last())
            request.finish("ok")
            vm.state.first { !it.isStreaming && it.messages.last().content == "ok" }
        }
    }

    private fun docx(content: String): ByteArray {
        val output = ByteArrayOutputStream()
        ZipOutputStream(output).use { zip ->
            zip.putNextEntry(ZipEntry("word/document.xml"))
            zip.write("<document><p><t>$content</t></p></document>".encodeToByteArray())
            zip.closeEntry()
        }
        return output.toByteArray()
    }

    @Test
    fun anExplicitOfficeRefusalKeepsAnUnreadableDocumentInTheDraft() = withHost {
        groupCatalog = """{"data":[{"id":"test-model","capabilities":{"input":{"office":false}}}]}"""
        withChat { vm, _, _ ->
            vm.state.first { it.models.singleOrNull()?.officeInput == false }
            vm.onDraftChange("读这个表格")
            vm.addPendingDocument(PendingFileAttachment("table", "表格.xls", "application/vnd.ms-excel", byteArrayOf(0, 1, 2)))
            vm.sendMessage()
            val state = vm.state.first { it.chatError?.title == Str.officeReadFailed }
            assertEquals("表格.xls", state.pendingFiles.single().fileName)
            assertTrue(requests.isEmpty())
        }
    }

    @Test
    fun officeInputFollowsTheActiveCatalogForNewAndRestoredMessages() = withHost {
        val content = "季度销售明细".repeat(200)
        val bytes = docx(content)
        val document = PendingFileAttachment("report", "报告.DOCX", "application/zip", bytes, "核对销售额")
        val mime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        val expected = "data:$mime;base64," + java.util.Base64.getEncoder().encodeToString(bytes)
        groupCatalog = """{"data":[{"id":"test-model","context_window":32768,"tools":false}]}"""
        gatewayCatalog = """{"data":[{"id":"test-model","magpie_chat_office":true}]}"""
        val sid = withChat { vm, _, id ->
            vm.state.first { it.models.singleOrNull()?.supportsOfficeInput == true }
            groupCatalog = """{"data":[{"id":"test-model","context_window":65536,"tools":false}]}"""
            vm.setActive567Group("")
            vm.state.first { it.models.singleOrNull()?.contextWindow == 65536L }
            vm.addPendingDocument(document)
            vm.sendMessage()
            val request = nextRequest()
            val parts = request.messages.last().getValue("content").jsonArray
            assertTrue("核对销售额" in parts.first().jsonObject.getValue("text").jsonPrimitive.content)
            val file = parts.last().jsonObject.getValue("file").jsonObject
            assertEquals("报告.DOCX", file.getValue("filename").jsonPrimitive.content)
            assertEquals(expected, file.getValue("file_data").jsonPrimitive.content)
            assertFalse("文档提取文字" in parts.toString())
            request.finish("ok")
            vm.state.first { !it.isStreaming && it.messages.last().content.endsWith("ok") }
            id
        }
        groupCatalog = """{"data":["test-model"]}"""
        gatewayCatalog = """{"data":[]}"""
        withChat(existing = sid, protocol = InferenceApi.Responses) { vm, _, _ ->
            assertTrue(vm.state.value.models.single().supportsOfficeInput)
            vm.onDraftChange("再看一遍")
            vm.sendMessage()
            val followUp = nextRequest()
            val original = followUp.messages.flatMap { it.getValue("content").jsonArray }
                .single { it.jsonObject["type"] == JsonPrimitive("input_file") }.jsonObject
            assertEquals(expected, original.getValue("file_data").jsonPrimitive.content)
            followUp.finish("received")
            vm.state.first { !it.isStreaming && it.messages.last().content == "received" }

            groupCatalog = """{"data":[{"id":"test-model","tools":false,"capabilities":{"input":{"office":false}}}]}"""
            vm.setActive567Group("")
            vm.state.first { !it.catalogLoading && !it.models.single().supportsOfficeInput }
            vm.onDraftChange("核对原文")
            vm.sendMessage()
            val local = nextRequest()
            assertFalse("input_file" in local.messages.toString())
            assertTrue(content in local.messages.toString())
            local.finish("checked")
            vm.state.first { !it.isStreaming && it.messages.last().content == "checked" }
        }
    }

    @Test
    fun longOfficeDocumentUsesTheReaderUntilTheRouteSupportsOriginals() = withHost {
        groupCatalog = """{"data":[{"id":"test-model","context_window":8192,"tools":true}]}"""
        val bytes = docx("明细".repeat(6000) + "单号 1024")
        withChat { vm, store, sid ->
            vm.state.first { it.models.singleOrNull()?.contextWindow == 8192L }
            vm.addPendingDocument(PendingFileAttachment("bill", "账单.docx", "application/octet-stream", bytes))
            vm.sendMessage()
            val first = nextRequest()
            assertTrue("文档提取文字" in first.lastUserText())
            assertFalse("单号 1024" in first.lastUserText())
            val file = store.getMessages(sid).single { it.files.isNotEmpty() }.files.single()
            val key = requireNotNull(file.sha256).take(16)
            first.tool("lookup", name = "mobile_attachment_read", arguments = """{"id":"$key","query":"单号"}""")
            val result = nextRequest()
            assertTrue("单号 1024" in result.messages.last().getValue("content").jsonPrimitive.content)
            result.finish("found")
            vm.state.first { !it.isStreaming && it.messages.last().content.endsWith("found") }

            groupCatalog = """{"data":[{"id":"test-model","context_window":8192,"capabilities":{"input":{"office":true}}}]}"""
            vm.setActive567Group("office")
            vm.state.first { it.models.singleOrNull()?.supportsOfficeInput == true }
            vm.onDraftChange("重新核对排版")
            vm.sendMessage()
            val followUp = nextRequest()
            assertTrue(java.util.Base64.getEncoder().encodeToString(bytes) in followUp.messages.toString())
            val tools = Agent567Json.parseToJsonElement(requests.last()).jsonObject["tools"]
            assertFalse("mobile_attachment_read" in tools.toString())
            followUp.finish("ok")
            vm.state.first { !it.isStreaming && it.messages.last().content == "ok" }
        }
    }

    @Test
    fun sendsOriginalBinaryWithoutRequiringTextOnBothProtocols() = withHost {
        val bytes = "%PDF-1.7\n".encodeToByteArray()
        for (protocol in listOf(InferenceApi.Completions, InferenceApi.Responses)) {
            withChat(protocol = protocol) { vm, _, _ ->
                vm.addPendingDocument(PendingFileAttachment("pdf", "paper.pdf", "application/octet-stream", bytes))
                vm.sendMessage()
                val request = nextRequest()
                val part = request.messages.last().getValue("content").jsonArray.single().jsonObject
                val file = if (protocol == InferenceApi.Responses) {
                    assertEquals("input_file", part.getValue("type").jsonPrimitive.content)
                    assertFalse(part.containsKey("file"))
                    part
                } else {
                    assertEquals("file", part.getValue("type").jsonPrimitive.content)
                    part.getValue("file").jsonObject
                }
                assertEquals("paper.pdf", file.getValue("filename").jsonPrimitive.content)
                assertEquals("data:application/pdf;base64,JVBERi0xLjcK", file.getValue("file_data").jsonPrimitive.content)
                request.finish("received")
                vm.state.first { !it.isStreaming && it.messages.last().content.endsWith("received") }
            }
        }
    }

    @Test
    fun responsesIncludesTextAndImagesWithTheFileAndKeepsDrawingDrafts() = withHost {
        withChat(protocol = InferenceApi.Responses, drawing = true) { vm, _, _ ->
            vm.onDraftChange("/image 用这份文件绘图")
            vm.addPendingDocument(PendingFileAttachment("src", "main.c", "text/x-csrc", "// 示例\n".encodeToByteArray()))
            vm.sendMessage()
            assertEquals(Str.drawingFilesTitle, vm.state.value.chatError?.title)
            assertEquals("main.c", vm.state.value.pendingFiles.single().fileName)
            assertTrue(drawingRequests.isEmpty())

            vm.onDraftChange("解释这段代码")
            vm.addPendingImages(listOf(MessageImage("img", "image/png", base64Data = ImageGenerationHostTest.PNG)))
            vm.sendMessage()
            val request = nextRequest()
            val parts = request.messages.last().getValue("content").jsonArray.map { it.jsonObject }
            assertEquals(listOf("input_text", "input_image", "input_text"), parts.map { it.getValue("type").jsonPrimitive.content })
            assertEquals("解释这段代码", parts.first().getValue("text").jsonPrimitive.content)
            assertTrue(parts.last().getValue("text").jsonPrimitive.content.contains("// 示例"))
            request.finish("done")
            vm.state.first { !it.isStreaming && it.messages.last().content == "done" }
        }
    }

    @Test
    fun oversizedSystemShareLeavesPhoneConversationsAndDraftsIntact() = withHost {
        withChat { vm, store, id ->
            vm.onDraftChange("original")
            val first = PendingFileAttachment("one", "a.bin", "application/octet-stream", ByteArray(7 * 1024 * 1024))
            val second = first.copy(id = "two", fileName = "b.bin")
            vm.openSharedContent(SharedDraftContent("share", "shared", listOf(first, second)))
            for (target in listOf(null, id)) {
                vm.placeSharedText(target)
                val state = vm.state.first { !it.sharedContentBusy }
                assertEquals(Str.directFilesLimit, state.sharedContentError)
                assertEquals("share", state.sharedContentToPlace?.id)
                assertEquals("original", state.draft)
                assertTrue(state.pendingFiles.isEmpty())
                assertEquals(1, store.sessions.value.size)
            }
            vm.dismissSharedText()
            vm.openSharedText("shared", id)
            val placed = vm.state.first { !it.sharedContentBusy }
            assertEquals("original\n\nshared", placed.draft)
            assertEquals(null, placed.sharedContentError)
            assertTrue(requests.isEmpty())
        }
    }

    @Test
    fun legacyChineseCsvIsReadableInBothThePromptAndTheSavedPreview() = withHost {
        val bytes = byteArrayOf(0xd6.toByte(), 0xd0.toByte(), 0xce.toByte(), 0xc4.toByte())
        withChat { vm, _, id ->
            vm.addPendingDocument(PendingFileAttachment("csv", "report.csv", "application/octet-stream", bytes))
            vm.sendMessage()
            val request = nextRequest()
            assertTrue(request.lastUserText().contains("中文"))
            request.finish("received")
            vm.state.first { !it.isStreaming && it.messages.last().content.endsWith("received") }
            vm.loadSessionWorkbenchDetail("attachment", "csv")
            val preview = requireNotNull(vm.state.first { it.workbenchDetail != null }.workbenchDetail)
            assertEquals("中文", preview.text)
            assertTrue(vm.readWorkbenchAttachment(id, "csv").contentEquals(bytes))
        }
    }

    @Test
    fun oversizedDirectFilesKeepTheFirstDraftAndCanBeRemovedBeforeSend() = withHost {
        withChat { vm, store, _ ->
            vm.openNewPhoneDraft()
            vm.onDraftChange("检查文件")
            val bytes = ByteArray(7 * 1024 * 1024)
            vm.addPendingDocument(PendingFileAttachment("one", "one.bin", "application/octet-stream", bytes))
            vm.addPendingDocument(PendingFileAttachment("two", "two.bin", "application/octet-stream", bytes))
            vm.sendMessage()
            val failed = vm.state.first { it.chatError?.title == Str.directFilesTooLarge }
            assertEquals("检查文件", failed.draft)
            assertEquals(2, failed.pendingFiles.size)
            assertTrue(requests.isEmpty())
            assertEquals(1, store.sessions.value.size)
            vm.removePendingDocument("one")
            vm.removePendingDocument("two")
            vm.addPendingDocument(PendingFileAttachment("src", "hello.txt", "text/plain", "Hello!".encodeToByteArray()))
            vm.sendMessage()
            val request = nextRequest()
            assertTrue(request.lastUserText().contains("Hello!"))
            request.finish("done")
            vm.state.first { !it.isStreaming && it.messages.lastOrNull()?.content?.endsWith("done") == true }
        }
    }

    @Test
    fun retryRestoresTheOriginalAsADraftAndDoesNotReplayTheFailedFile() = withHost {
        withChat { vm, _, _ ->
            val source = "void test() {}"
            vm.addPendingDocument(PendingFileAttachment("src", "test.c", "application/octet-stream", source.encodeToByteArray()))
            vm.onDraftChange("review")
            vm.sendMessage()
            val first = nextRequest()
            assertTrue(first.lastUserText().contains(source))
            first.response.complete("data: {\"error\":{\"message\":\"unsupported file type\"}}\n\n")
            vm.state.first { !it.isStreaming && it.messages.last().status == MessageStatus.Error }
            vm.retryLastError()
            val restored = vm.state.first { it.pendingFiles.isNotEmpty() || it.retryFileSelection != null }
            assertEquals("review", restored.draft)
            assertTrue(restored.retryFileSelection == null)
            assertEquals(source, restored.pendingFiles.single().bytes.decodeToString())
            assertEquals(1, requests.size)
            vm.sendMessage()
            val retry = nextRequest()
            assertEquals(1, retry.messages.count { it.getValue("content").jsonPrimitive.content.contains(source) })
            retry.finish("done")
            vm.state.first { !it.isStreaming && it.messages.last().content == "done" }
        }
    }

    @Test
    fun earlyTypingSurvivesALateAccountLookupWithoutSending() = withHost {
        val lookup = CompletableFuture<Unit>()
        accountLookup = lookup
        val prefs = AppPreferences(MapSettings()).apply {
            setServerUrl(hostUrl)
            setStartupPage(StartupPage.NewChat)
        }
        val store = SettingsSessionStore(settings, Dispatchers.IO)
        val container = AppContainer(
            prefs, InMemoryTokenStore("sk-test", "sk-test"), store,
            networkAvailability = network, loadServiceRoutes = { emptyList() },
        )
        val vm = AppViewModel(container)
        try {
            vm.state.first { it.bootstrapped && it.accountVerifying }
            vm.onDraftChange("typed while loading")
            assertEquals(Str.draftAccountPending, vm.state.value.chatError?.title)
            lookup.complete(Unit)
            val ready = vm.state.first { it.user?.id == 7L && it.chatError == null }
            assertEquals("typed while loading", ready.draft)
            assertEquals("typed while loading", store.getDraft(SessionStore.NEW_CHAT_DRAFT, "7").text)
            assertEquals("", store.getDraft(SessionStore.NEW_CHAT_DRAFT, "local").text)
            assertTrue(store.sessions.value.isEmpty())
            assertTrue(requests.isEmpty())
        } finally {
            lookup.complete(Unit)
            vm.viewModelScope.coroutineContext.job.cancelAndJoin()
            container.close()
        }
    }

    @Test
    fun directDrawingInTheDefaultGroupDoesNotBlockAnotherConversation() = withHost {
        withChat(drawing = true) { vm, store, previous ->
            vm.openNewPhoneDraft()
            vm.onDraftChange("/image mountains")
            vm.sendMessage()
            val drawing = vm.state.first { it.isStreaming || it.chatError != null }
            assertEquals(null, drawing.chatError)
            val drawingId = requireNotNull(drawing.currentSessionId)
            assertTrue(requests.isEmpty())
            vm.openChat(previous)
            vm.onDraftChange("separate conversation")
            vm.sendMessage()
            val chat = nextRequest()
            assertEquals("separate conversation", chat.lastUserText())
            assertTrue(drawingId in vm.state.value.runningSessionIds)
            chat.finish("chat complete")
            finishDrawing.complete(Unit)
            vm.state.first { it.runningSessionIds.isEmpty() }
            assertEquals(previous, vm.state.value.currentSessionId)
            assertEquals(1, requests.size)
            assertTrue(requests.single().contains("test-model"))
            assertEquals(1, drawingRequests.size)
            assertTrue(drawingRequests.single().contains("gpt-image-2"))
            val reply = store.getMessages(drawingId).last()
            assertEquals(MessageStatus.Complete, reply.status, reply.errorMessage)
            assertTrue(requireNotNull(store.readMessageImageBytes(reply.images.single())).isNotEmpty())
        }
    }

    @Test
    fun firstTurnStorageFailuresKeepTheDraftAndRetryPublishesExactlyOnePair() = withHost {
        val backing = MapSettings()
        var failIndex = false
        var failReply = false
        val unreliable = object : Settings by backing {
            override fun putString(key: String, value: String) {
                if (failIndex && key == "agent567.session.index") throw IOException("full")
                if (failReply && ".item." in key && "assistant" in value) throw IOException("full")
                backing.putString(key, value)
            }
        }
        withChat(storage = unreliable) { vm, store, _ ->
            vm.openNewPhoneDraft()
            vm.onDraftChange("first request")
            failIndex = true
            vm.sendMessage()
            vm.state.first { it.chatError?.title == Str.outgoingSaveFailed }
            assertEquals(AppRoute.NewChat, vm.state.value.route)
            assertEquals("first request", vm.state.value.draft)
            assertEquals(1, store.sessions.value.size)
            assertTrue(requests.isEmpty())

            failIndex = false
            failReply = true
            vm.sendMessage()
            val failed = vm.state.first { it.currentSessionId != null && it.chatError?.title == Str.outgoingSaveFailed }
            val created = requireNotNull(failed.currentSessionId)
            assertEquals("first request", failed.draft)
            assertTrue(store.getMessages(created).isEmpty())
            assertTrue(SettingsSessionStore(backing, Dispatchers.IO).getMessages(created).isEmpty())
            assertTrue(backing.keys.none { "$created.item." in it })
            assertTrue(requests.isEmpty())
            vm.flushComposerDrafts()
            awaitDraft(store, SessionStore.NEW_CHAT_DRAFT) { it.text == "first request" }

            failReply = false
            vm.sendMessage()
            val actual = nextRequest()
            assertEquals("first request", actual.lastUserText())
            actual.finish("done")
            vm.state.first { state -> !state.isStreaming && state.messages.any { it.content.endsWith("done") } }
            assertEquals(1, requests.size)
            assertEquals(listOf(ChatRole.User, ChatRole.Assistant), store.getMessages(created).map { it.role })
            awaitDraft(store, SessionStore.NEW_CHAT_DRAFT) { it == SessionDraft() }
            vm.openNewPhoneDraft()
            assertEquals("", vm.state.value.draft)
        }
    }

    @Test
    fun firstTurnBelongsToOneChatAndLateCompletionLeavesTheNextDraftAlone() = withHost {
        withChat { vm, store, previous ->
            vm.onDraftChange("earlier draft")
            vm.openNewPhoneDraft()
            vm.onDraftChange("first request")
            vm.sendMessage()
            vm.sendMessage()
            val request = nextRequest()
            assertEquals("first request", request.lastUserText())
            val created = requireNotNull(vm.state.value.currentSessionId)
            assertTrue(created != previous)
            assertEquals(AppRoute.Chat(sessionId = created, isEntry = true), vm.state.value.route)
            assertEquals("", vm.state.value.draft)
            vm.openNewPhoneDraft()
            assertEquals("", vm.state.value.draft)
            vm.onDraftChange("next idea")
            vm.flushComposerDrafts()
            request.finish("finished elsewhere")
            vm.state.first { created !in it.runningSessionIds }
            assertEquals(AppRoute.NewChat, vm.state.value.route)
            assertEquals("next idea", vm.state.value.draft)
            assertTrue(vm.state.value.messages.isEmpty())
            assertEquals(1, requests.size)
            assertEquals(2, store.sessions.value.size)
            assertEquals(listOf("first request", "先看🔎finished elsewhere"), store.getMessages(created).map { it.content })
            awaitDraft(store, SessionStore.NEW_CHAT_DRAFT) { it.text == "next idea" }
            awaitDraft(store, previous) { it.text == "earlier draft" }
            awaitDraft(store, created) { it == SessionDraft() }
        }
    }

    @Test
    fun networkHandoffKeepsTheOriginalRequestAndInsertsBeforeNormalFollowups() = withHost {
        withChat { vm, _, _ ->
            val running = startStreaming(vm)
            vm.enqueue("normal", insert = false)
            vm.enqueue("priority", insert = true)
            network.value = NetworkAvailability.Unavailable
            delay(250)
            assertTrue(vm.state.value.isStreaming)
            network.value = NetworkAvailability.Available
            vm.recoverConnections()
            running.finish("first-complete")
            val priority = nextRequest()
            assertEquals("priority", priority.lastUserText())
            priority.finish("priority-complete")
            val normal = nextRequest()
            assertEquals("normal", normal.lastUserText())
            normal.finish("last-complete")
            vm.state.first { state -> !state.isStreaming && state.messages.any { it.content == "last-complete" } }
            assertEquals(3, requests.size)
        }
    }

    @Test
    fun sustainedLossPreservesTextAndPausesQueueWithoutReplayingOnResume() = withHost {
        withChat { vm, store, sid ->
            val running = startStreaming(vm)
            vm.enqueue("not-yet", insert = false)
            vm.onDraftChange("keep-draft")
            network.value = NetworkAvailability.Unavailable
            val offline = withTimeout(9_000) {
                vm.state.first { state ->
                    !state.isStreaming && state.messages.any { it.status == MessageStatus.Error && it.content == "先看🔎" }
                }
            }
            assertEquals("keep-draft", offline.draft)
            assertEquals("not-yet", offline.queuedInputs.single().text)
            running.finish("late")
            network.value = NetworkAvailability.Available
            vm.recoverConnections()
            vm.recoverConnections()
            awaitDraft(store, sid) { it.text == "keep-draft" && it.queue == offline.queuedInputs }
            assertEquals(1, requests.size)
            assertFalse(vm.state.value.isStreaming)
            assertEquals(offline.queuedInputs, vm.state.value.queuedInputs)
        }
    }

    @Test
    fun queueRecoverySkipsMessagesAndInsertionsAlreadyCommittedBeforeProcessExit() = withHost {
        withChat { _, store, sid ->
            val queued = QueuedInput("sent", "queued-text", false)
            val inserted = QueuedInput("consumed", "inserted-text", true)
            val pending = QueuedInput("new", "new-text", false)
            store.saveDraft(sid, "7", SessionDraft("unsent", queue = listOf(queued, inserted, pending)))
            store.upsertMessage(LocalMessage(
                queued.id, sid, ChatRole.User, "queued-text\n\n补充：inserted-text", MessageStatus.Complete, 2,
                insertedInputIds = listOf(inserted.id),
            ))
            val reloaded = SettingsSessionStore(settings, Dispatchers.IO)
            assertEquals(SessionDraft("unsent", queue = listOf(pending)), reloaded.getDraft(sid, "7"))
            assertTrue(requests.isEmpty())
        }
    }

    @Test
    fun steeringReachesNextToolRoundBeforeFifoTurnsAndToolOffsetsSurviveReload() = withHost {
        withChat { vm, store, sid ->
            val initial = startStreaming(vm)
            vm.enqueue("fifo-one", insert = false)
            vm.enqueue("steer-now", insert = true)
            vm.enqueue("fifo-two", insert = false)
            val queued = vm.state.value.queuedInputs
            assertEquals(listOf("steer-now", "fifo-one", "fifo-two"), queued.map { it.text })
            vm.onDraftChange("private-draft")
            vm.addPendingImages(listOf(MessageImage("draft-image", "image/png", "draft.png", ImageGenerationHostTest.PNG)))
            assertEquals(1, requests.size)
            initial.tool("lookup-one")

            val steered = nextRequest()
            val batch = steered.messages.takeLast(3)
            assertEquals(listOf("assistant", "tool", "user"), batch.map { it.getValue("role").jsonPrimitive.content })
            assertEquals("lookup-one", batch[0].getValue("tool_calls").jsonArray.single().jsonObject.getValue("id").jsonPrimitive.content)
            assertEquals("lookup-one", batch[1].getValue("tool_call_id").jsonPrimitive.content)
            assertEquals("steer-now", steered.lastUserText())
            assertEquals(queued.drop(1), vm.state.value.queuedInputs)
            steered.tool("lookup-two", prefix = "再确认")

            val afterTools = nextRequest()
            assertEquals("lookup-two", afterTools.messages.last().getValue("tool_call_id").jsonPrimitive.content)
            assertEquals(1, afterTools.messages.count { it["content"]?.jsonPrimitive?.content == "steer-now" })
            assertTrue(requests.none { "fifo-one" in it || "fifo-two" in it })
            afterTools.finish("完成")

            val first = nextRequest()
            assertEquals("fifo-one", first.lastUserText())
            assertFalse("fifo-two" in requests.last())
            assertEquals(listOf(queued.last()), vm.state.value.queuedInputs)
            first.finish("reply-one")
            val second = nextRequest()
            assertEquals("fifo-two", second.lastUserText())
            assertTrue(second.messages.any { it["content"]?.jsonPrimitive?.content == "reply-one" })
            second.finish("reply-two")
            val done = vm.state.first { state ->
                !state.isStreaming && state.messages.any { it.content == "reply-two" && it.status == MessageStatus.Complete }
            }
            assertTrue(done.queuedInputs.isEmpty())
            assertEquals("private-draft", done.draft)
            assertEquals("draft-image", done.pendingImages.single().id)
            assertEquals(5, requests.size)
            assertTrue(requests.none { "private-draft" in it || ImageGenerationHostTest.PNG in it })
            vm.flushComposerDrafts()
            awaitDraft(store, sid) { it.text == "private-draft" && it.queue.isEmpty() && it.images.singleOrNull()?.id == "draft-image" }

            val reply = done.messages.first { it.role == ChatRole.Assistant }
            assertEquals("先看🔎再确认完成", reply.content)
            assertEquals(listOf("lookup-one", "lookup-two"), reply.toolEvents.map { it.toolCallId })
            assertEquals(listOf("先看🔎".length, "先看🔎再确认".length), reply.toolEvents.map { it.textOffset })
            assertTrue(reply.toolEvents.all { it.phase == "completed" && !it.result.isNullOrBlank() })
            val restored = SettingsSessionStore(settings, Dispatchers.IO).getMessages(sid)
            assertEquals(reply.toolEvents, restored.single { it.id == reply.id }.toolEvents)
            val prompts = restored.filter { it.role == ChatRole.User && it.id != "earlier" }
            assertEquals(listOf("original\n\n补充：steer-now", "fifo-one", "fifo-two"), prompts.map { it.content })
            assertEquals(queued.drop(1).map { it.id }, prompts.drop(1).map { it.id })
        }
    }

    @Test
    fun stopPausesTheQueueAndReopeningRequiresAnExplicitResume() = withHost {
        val (sid, savedQueue) = withChat { vm, store, sessionId ->
            val running = startStreaming(vm)
            vm.enqueue("wait-first", insert = false)
            vm.enqueue("wait-second", insert = false)
            vm.onDraftChange("still-editing")
            val queued = vm.state.value.queuedInputs
            vm.stopStreaming()
            running.finish("late-response")
            val stopped = vm.state.first { state ->
                !state.isStreaming && sessionId !in state.runningSessionIds &&
                    state.messages.any { it.role == ChatRole.Assistant && it.status == MessageStatus.Aborted }
            }
            assertEquals(queued, stopped.queuedInputs)
            assertEquals("still-editing", stopped.draft)
            vm.flushComposerDrafts()
            awaitDraft(store, sessionId) { it == SessionDraft("still-editing", queue = queued) }
            assertEquals(1, requests.size)
            sessionId to queued
        }
        withChat(sid) { vm, store, sessionId ->
            val reopened = vm.state.first { it.draft == "still-editing" }
            val pending = reopened.queuedInputs
            assertEquals(savedQueue, pending)
            assertEquals(listOf("wait-first", "wait-second"), pending.map { it.text })
            assertTrue(pending.none { it.insert })
            assertFalse(reopened.isStreaming)
            assertEquals(1, requests.size)
            vm.onDraftChange("manual-after-restart")
            vm.sendMessage()
            val manual = nextRequest()
            assertEquals("manual-after-restart", manual.lastUserText())
            assertTrue(requests.none { "wait-first" in it || "wait-second" in it })
            manual.finish("manual-reply")
            val idle = vm.state.first { state -> !state.isStreaming && state.messages.any { it.content == "manual-reply" } }
            assertEquals(pending, idle.queuedInputs)
            assertEquals(2, requests.size)

            vm.resumeQueuedInputs()
            val first = nextRequest()
            assertEquals("wait-first", first.lastUserText())
            first.finish("resumed-first")
            val second = nextRequest()
            assertEquals("wait-second", second.lastUserText())
            second.finish("resumed-second")
            vm.state.first { state -> !state.isStreaming && state.messages.any { it.content == "resumed-second" } }
            assertEquals(4, requests.size)
            assertTrue(requests.none { "still-editing" in it })
            awaitDraft(store, sessionId) { it.queue.isEmpty() }
            val persisted = SettingsSessionStore(settings, Dispatchers.IO).getMessages(sessionId)
            assertEquals(pending.map { it.id }, persisted.filter { it.content.startsWith("wait-") }.map { it.id })
        }
    }

    private fun AppViewModel.enqueue(text: String, insert: Boolean) {
        onDraftChange(text)
        queueMessage(insert = insert)
        assertEquals("", state.value.draft)
    }

    private suspend fun awaitDraft(store: SettingsSessionStore, sid: String, matches: (SessionDraft) -> Boolean) {
        withTimeout(5_000) {
            while (!matches(store.getDraft(sid, "7"))) yield()
        }
    }

    private class ChatRequest(body: String, private val responses: Boolean) {
        val messages = Agent567Json.parseToJsonElement(body).jsonObject
            .getValue(if (responses) "input" else "messages").jsonArray.map { it.jsonObject }
        val response = CompletableFuture<String>()

        fun lastUserText(): String {
            assertEquals("user", messages.last().getValue("role").jsonPrimitive.content)
            return messages.last().getValue("content").jsonPrimitive.content
        }

        fun tool(id: String, prefix: String = "", name: String = "workspace_project_info", arguments: String = "{}") {
            if (responses) {
                val call = """{"type":"function_call","status":"completed","call_id":"$id","name":"$name","arguments":${JsonPrimitive(arguments)}}"""
                val event = """{"type":"response.completed","response":{"status":"completed","output":[$call]}}"""
                response.complete("data: $event\n\n")
                return
            }
            val call = """{"index":0,"id":"$id","function":{"name":"$name","arguments":${JsonPrimitive(arguments)}}}"""
            val frame = """{"choices":[{"delta":{"content":"$prefix","tool_calls":[$call]},"finish_reason":"tool_calls"}]}"""
            response.complete("data: $frame\n\ndata: [DONE]\n\n")
        }

        fun finish(text: String) {
            if (responses) {
                val event = """{"type":"response.completed","response":{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"$text"}]}]}}"""
                response.complete("data: $event\n\n")
                return
            }
            val event = """{"choices":[{"delta":{"content":"$text"},"finish_reason":"stop"}]}"""
            response.complete("data: $event\n\ndata: [DONE]\n\n")
        }
    }

    private class Host {
        val settings = MapSettings()
        val network = MutableStateFlow(NetworkAvailability.Available)
        val requests = CopyOnWriteArrayList<String>()
        val drawingRequests = CopyOnWriteArrayList<String>()
        val finishDrawing = CompletableFuture<Unit>()
        private val pending = Channel<ChatRequest>(Channel.UNLIMITED)
        private val workers = Executors.newCachedThreadPool()
        private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val hostUrl = "http://127.0.0.1:${server.address.port}"
        @Volatile var accountLookup: CompletableFuture<Unit>? = null
        @Volatile var groupCatalog = """{"success":true,"data":["test-model","gpt-image-2"]}"""
        @Volatile var gatewayCatalog = """{"data":[]}"""
        private val preferences = MapSettings()
        private val attachmentDirectory = Files.createTempDirectory("chat-attachments-").toFile()
        private val imageFiles = InMemoryMessageImageFileStore()

        init {
            server.executor = workers
            server.createContext("/") { exchange ->
                val path = exchange.requestURI.path
                val body = exchange.requestBody.use { it.readBytes().toString(Charsets.UTF_8) }
                if (path == "/v1/chat/completions" || path == "/v1/responses") {
                    val request = ChatRequest(body, responses = path == "/v1/responses")
                    requests.add(body)
                    exchange.responseHeaders.add("Content-Type", "text/event-stream")
                    exchange.sendResponseHeaders(200, 0)
                    try {
                        exchange.responseBody.use { output ->
                            if (requests.size == 1 && path == "/v1/chat/completions") {
                                output.write(delta("先看🔎").toByteArray())
                                output.flush()
                            }
                            pending.trySend(request).getOrThrow()
                            output.write(request.response.get(15, TimeUnit.SECONDS).toByteArray())
                        }
                    } catch (_: IOException) {
                        exchange.close()
                    }
                } else {
                    val json = when (path) {
                        "/v1/images/generations" -> {
                            drawingRequests.add(body)
                            finishDrawing.get(15, TimeUnit.SECONDS)
                            """{"data":[{"b64_json":"${ImageGenerationHostTest.PNG}"}]}"""
                        }
                        "/api/user/models" -> groupCatalog
                        "/v1/models" -> gatewayCatalog
                        "/api/user/self" -> {
                            accountLookup?.get(15, TimeUnit.SECONDS)
                            """{"success":true,"data":{"id":7,"username":"test","quota":500000,"group":"default"}}"""
                        }
                        "/api/user/self/groups" -> """{"success":true,"data":{"":{"desc":"","ratio":1},"office":{}}}"""
                        else -> """{"success":true,"data":{}}"""
                    }
                    val bytes = json.toByteArray()
                    exchange.responseHeaders.add("Content-Type", "application/json")
                    exchange.sendResponseHeaders(200, bytes.size.toLong())
                    exchange.responseBody.use { it.write(bytes) }
                }
            }
            server.start()
        }

        suspend fun nextRequest() = withTimeout(10_000) { pending.receive() }

        suspend fun startStreaming(vm: AppViewModel): ChatRequest {
            vm.onDraftChange("original")
            vm.sendMessage()
            val initial = nextRequest()
            assertEquals("original", initial.lastUserText())
            vm.state.first { state -> state.isStreaming && state.messages.any { it.content == "先看🔎" } }
            return initial
        }

        suspend fun <Result> withChat(
            existing: String? = null,
            storage: Settings = settings,
            drawing: Boolean = false,
            protocol: InferenceApi = InferenceApi.Completions,
            block: suspend (AppViewModel, SettingsSessionStore, String) -> Result,
        ): Result {
            val prefs = AppPreferences(preferences).apply {
                setServerUrl(hostUrl)
                authUserId = 7L
                active567Group = ""
                setModelInferenceApi("", "test-model", protocol)
                setCachedGroupModels("", listOf("test-model"))
                if (drawing) {
                    activeImageGroup = ""
                    activeImageModel = "gpt-image-2"
                    setCachedGroupModels("", listOf("test-model", "gpt-image-2"))
                }
                setInputPredictionEnabled(false)
                setStartupPage(StartupPage.NewChat)
            }
            val attachments = AndroidMessageImageFileStore(attachmentDirectory, extension = "bin")
            val store = SettingsSessionStore(storage, Dispatchers.IO, imageFiles, attachments)
            val container = AppContainer(
                prefs, InMemoryTokenStore("sk-test", "sk-test"), store,
                networkAvailability = network, loadServiceRoutes = { emptyList() },
            )
            val vm = AppViewModel(container)
            try {
                vm.state.first { it.bootstrapped && !it.catalogLoading }
                val sid = existing ?: store.createSession("Queue", modelId = "test-model").id.also {
                    store.upsertMessage(LocalMessage("earlier", it, ChatRole.User, "Earlier message", MessageStatus.Complete, 1))
                }
                vm.openChat(sid)
                vm.state.first { state -> state.currentSessionId == sid && state.messages.any { it.id == "earlier" } }
                return block(vm, store, sid)
            } finally {
                withContext(NonCancellable) {
                    vm.viewModelScope.coroutineContext.job.cancelAndJoin()
                    container.close()
                }
            }
        }

        fun close() {
            server.stop(0)
            workers.shutdownNow()
            pending.close()
            attachmentDirectory.deleteRecursively()
        }
    }

    private fun withHost(block: suspend Host.() -> Unit) {
        Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { main ->
            runBlocking(main) {
                Dispatchers.setMain(main)
                try {
                    val host = Host()
                    try {
                        withTimeout(30_000) { host.block() }
                    } finally {
                        host.close()
                    }
                } finally {
                    Dispatchers.resetMain()
                }
            }
        }
    }

    private companion object {
        fun delta(text: String) = "data: " + """{"choices":[{"delta":{"content":"$text"}}]}""" + "\n\n"
    }
}
