package org.agent567.android.data.session

import com.russhwolf.settings.MapSettings
import com.russhwolf.settings.set
import org.agent567.android.core.chat.InferenceApi
import org.agent567.android.core.model.AssistantReplayState
import org.agent567.android.core.model.ChatToolCall
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.agent567.android.core.model.ChatRole
import org.agent567.android.core.model.ChatQuestion
import org.agent567.android.core.model.ChatQuestionOption
import org.agent567.android.domain.session.LocalMessage
import org.agent567.android.domain.session.MessageImage
import org.agent567.android.domain.session.MessageFileAttachment
import org.agent567.android.domain.session.MessageImageFileStore
import org.agent567.android.domain.session.ConversationOrigin
import org.agent567.android.domain.session.MessageStatus
import org.agent567.android.domain.session.PendingQuestion
import org.agent567.android.domain.session.PendingRemoteTurn
import org.agent567.android.domain.session.SessionDraft
import org.agent567.android.domain.session.SessionStore
import org.agent567.android.domain.session.ToolTrace
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi

class SettingsSessionStoreTest {
    @Test
    fun documentWritesRollbackAndPrivateReferencesNeverTransferBetweenInstallations() = runBlocking {
        val settings = MapSettings()
        val files = InMemoryMessageImageFileStore()
        var writes = 0
        var firstKey = ""
        val failingStore = object : MessageImageFileStore by files {
            override fun writeBytes(key: String, bytes: ByteArray): Boolean {
                if (++writes == 2) return false
                firstKey = key
                return files.writeBytes(key, bytes)
            }
        }
        val store = SettingsSessionStore(settings, attachmentFiles = failingStore)
        val id = store.createSession().id
        val bytes = "private attachment data".encodeToByteArray()
        val file = MessageFileAttachment(
            "a", "main.c", "text/x-csrc", bytes.size.toLong(),
            sha256 = sha256MigrationArchive(bytes),
            pendingBytes = bytes,
        )
        val user = LocalMessage(
            "user", id, ChatRole.User, "review", MessageStatus.Complete, 1,
            files = listOf(file, file.copy(id = "b")),
        )
        val assistant = LocalMessage("reply", id, ChatRole.Assistant, "", MessageStatus.Streaming, 2)
        assertFailsWith<IllegalStateException> { store.appendTurn(user, assistant) }
        assertTrue(firstKey.isNotEmpty())
        assertTrue(files.readBytes(firstKey) == null)
        assertTrue(store.getMessages(id).isEmpty())

        val saved = store.appendTurn(user, assistant)
        store.finishStreamingMessage(assistant.copy(status = MessageStatus.Complete, content = "ok"))
        val key = requireNotNull(saved.files.first().storageKey)
        val second = requireNotNull(saved.files.last().storageKey)
        assertTrue(key != second)
        val record = settings.getStringOrNull("agent567.session.messages.v2.$id.item.user").orEmpty()
        assertTrue(record.contains(key))
        assertFalse(record.contains(bytes.decodeToString()))
        val archive = store.exportMigrationData(1_000_000)
        assertFalse(archive.contains(key))
        assertFalse(archive.contains(bytes.decodeToString()))
        val other = SettingsSessionStore(MapSettings(), attachmentFiles = files)
        val tampered = archive.replace("\"fileName\":\"main.c\"", "\"fileName\":\"main.c\",\"storageKey\":\"$key\"")
        assertFailsWith<IllegalArgumentException> { other.importMigrationData(tampered) }
        assertEquals(1, other.importMigrationData(archive))
        assertTrue(other.getMessages(id).first().files.all { it.storageKey == null })
        store.replaceMessages(id, listOf(saved.copy(files = saved.files.take(1))))
        assertTrue(files.readBytes(second) == null)
        assertTrue(store.readMessageFileBytes(saved.files.first())?.contentEquals(bytes) == true)
        files.writeBytes(key, ByteArray(bytes.size))
        assertTrue(store.readMessageFileBytes(saved.files.first()) == null)
        store.deleteSession(id)
        assertTrue(files.readBytes(key) == null)
    }

    @Test
    fun draftPreviewsOnlyReadComposerMetadataForTheRequestedAccount() = runBlocking {
        val settings = MapSettings()
        val files = InMemoryMessageImageFileStore()
        val store = SettingsSessionStore(settings, imageFiles = files)
        val chat = store.createSession()
        val photo = store.createSession()
        val queued = store.createSession()
        val damaged = store.createSession()
        val assistant = store.createSession(assistantOwnerId = 42)
        val desktop = store.createSession(origin = ConversationOrigin.Desktop)
        for (id in listOf(assistant.id, desktop.id, SessionStore.NEW_CHAT_DRAFT)) {
            store.saveDraft(id, "42", SessionDraft("单独存放"))
        }
        store.saveDraft(chat.id, "42", SessionDraft("  第一行\n 第二行  " + "长".repeat(150)))
        store.saveDraft(chat.id, "61", SessionDraft("另一个账号"))
        store.saveDraft(photo.id, "42", SessionDraft(images = listOf(MessageImage("img", "image/png", pendingBytes = byteArrayOf(1)))))
        store.saveDraft(queued.id, "42", SessionDraft(queue = listOf(org.agent567.android.domain.session.QueuedInput("a", "队列", false))))
        settings["agent567.session.drafts.v1.${damaged.id}"] = "{"
        val metadataOnly = object : MessageImageFileStore by files {
            override fun readBytes(key: String): ByteArray = error("预览不应加载附件")
        }
        val reopened = SettingsSessionStore(settings, imageFiles = metadataOnly)
        val previews = reopened.observeDraftPreviews("42")
        val initial = previews.first()
        assertEquals(setOf(chat.id, photo.id), initial.keys)
        assertEquals("第一行 第二行 " + "长".repeat(72), initial.getValue(chat.id).excerpt)
        assertEquals(1, initial.getValue(photo.id).images)
        assertEquals("另一个账号", reopened.observeDraftPreviews("61").first().getValue(chat.id).excerpt)
        reopened.saveDraft(chat.id, "42", SessionDraft("新的内容"))
        assertEquals("新的内容", previews.first().getValue(chat.id).excerpt)
        reopened.saveDraft(chat.id, "42", SessionDraft())
        reopened.deleteSession(photo.id)
        assertTrue(previews.first().isEmpty())
        assertEquals("另一个账号", reopened.observeDraftPreviews("61").first().getValue(chat.id).excerpt)
    }

    @Test
    fun migrationCannotTurnAnUnsentDraftIntoAConversation() = runBlocking {
        val store = SettingsSessionStore(MapSettings())
        val draft = SessionDraft("还在编辑")
        store.saveDraft(SessionStore.NEW_CHAT_DRAFT, "local", draft)
        val source = SettingsSessionStore(MapSettings())
        val chat = source.createSession("旅行计划")
        val archive = source.exportMigrationData(1_000_000).replace(chat.id, SessionStore.NEW_CHAT_DRAFT)
        assertFailsWith<IllegalArgumentException> { store.importMigrationData(archive) }
        assertTrue(store.sessions.value.isEmpty())
        assertEquals(draft, store.getDraft(SessionStore.NEW_CHAT_DRAFT, "local"))
    }

    @Test
    fun concurrentAssistantOpensReuseSelectionAndImportKeepsBothChatsPrivate() = runBlocking {
        val source = SettingsSessionStore(MapSettings())
        val concurrent = List(3) {
            async { source.createSession(title = "助理", assistantOwnerId = 7) }
        }
        val assistant = concurrent.first().await()
        concurrent.forEach { assertEquals(assistant.id, it.await().id) }
        source.upsertMessage(LocalMessage("old", assistant.id, ChatRole.User, "原对话", MessageStatus.Complete, 1))
        val archive = source.exportMigrationData(1_000_000L)
        val empty = SettingsSessionStore(MapSettings())
        empty.importMigrationData(archive)
        assertEquals(assistant.id, empty.createSession(assistantOwnerId = 7).id)

        val destination = SettingsSessionStore(MapSettings())
        val current = destination.createSession(assistantOwnerId = 7)
        assertEquals(1, destination.importMigrationData(archive))
        assertEquals(0, destination.importMigrationData(archive))
        assertEquals(current.id, destination.createSession(assistantOwnerId = 7).id)
        assertEquals(7L, destination.getSession(assistant.id)?.assistantOwnerId)
        assertEquals("原对话", destination.getMessages(assistant.id).single().content)
        assertTrue(destination.getMessages(current.id).isEmpty())
    }

    @Test
    fun firstUserMessageDoesNotReplaceAiGeneratedTitle() =
        runBlocking {
            val store = SettingsSessionStore(MapSettings())
            val session = store.createSession()
            assertEquals(SessionStore.DEFAULT_TITLE, session.title)

            store.upsertMessage(
                LocalMessage(
                    id = "m1",
                    sessionId = session.id,
                    role = ChatRole.User,
                    content = "帮我写一封邮件给同事说明进度",
                    status = MessageStatus.Complete,
                    createdAtEpochMs = 1,
                ),
            )
            val updated = store.getSession(session.id)
            assertEquals(SessionStore.DEFAULT_TITLE, updated?.title)
            assertTrue(store.getMessages(session.id).size == 1)
        }

    @Test
    fun remoteMetadataPersistsAndLegacySessionsDefaultToCloud() =
        runBlocking {
            val settings = MapSettings()
            val firstStore = SettingsSessionStore(settings)
            val remote =
                firstStore.createSession(
                    title = "Desktop chat",
                    origin = ConversationOrigin.Desktop,
                    remoteDeviceId = "desktop-1",
                    remoteSessionId = "remote-session-1",
                    remoteSessionCreatedOnMobile = true,
                )

            val pendingTurn = PendingRemoteTurn("turn-1", "desktop-1", "remote-session-1", "assistant-1", 3)
            firstStore.updateSession(remote.copy(pendingRemoteTurn = pendingTurn))
            val restored = SettingsSessionStore(settings).getSession(remote.id)
            assertEquals(ConversationOrigin.Desktop, restored?.origin)
            assertEquals("desktop-1", restored?.remoteDeviceId)
            assertEquals("remote-session-1", restored?.remoteSessionId)
            assertEquals(true, restored?.remoteSessionCreatedOnMobile)
            assertEquals(pendingTurn, restored?.pendingRemoteTurn)

            settings["vetta.session.index"] =
                """{"items":[{"id":"legacy","title":"Legacy","createdAtEpochMs":1,"updatedAtEpochMs":2}]}"""
            val legacySettings = MapSettings().apply { putString("vetta.session.index", settings.getString("vetta.session.index", "")) }
            val legacy = SettingsSessionStore(legacySettings).getSession("legacy")
            assertEquals(ConversationOrigin.Cloud, legacy?.origin)
            assertEquals(null, legacy?.remoteDeviceId)
        }

    @Test
    fun workspaceBindingSurvivesRestartAndCanBeExplicitlyCleared() =
        runBlocking {
            val settings = MapSettings()
            val firstStore = SettingsSessionStore(settings)
            val session = firstStore.createSession(title = "mobile project", workspaceProjectId = "project-a")

            val restored = SettingsSessionStore(settings).getSession(session.id)
            assertEquals("project-a", restored?.workspaceProjectId)
            assertEquals(true, restored?.workspaceBindingInitialized)

            firstStore.bindWorkspaceProject(session.id, null)
            val cleared = SettingsSessionStore(settings).getSession(session.id)
            assertEquals(null, cleared?.workspaceProjectId)
            assertEquals(true, cleared?.workspaceBindingInitialized)
        }

    @Test
    fun legacySessionWithoutWorkspaceFieldsCanInheritTheSelectedProject() =
        runBlocking {
            val settings = MapSettings().apply {
                putString(
                    "agent567.session.index",
                    """{"items":[{"id":"legacy-mobile","title":"Legacy","createdAtEpochMs":1,"updatedAtEpochMs":2}]}""",
                )
            }
            val store = SettingsSessionStore(settings)

            assertEquals(false, store.getSession("legacy-mobile")?.workspaceBindingInitialized)
            store.bindWorkspaceProject("legacy-mobile", "project-default")
            val migrated = SettingsSessionStore(settings).getSession("legacy-mobile")
            assertEquals("project-default", migrated?.workspaceProjectId)
            assertEquals(true, migrated?.workspaceBindingInitialized)
        }

    @Test
    fun pendingQuestionPersistsWithAssistantMessage() =
        runBlocking {
            val settings = MapSettings()
            val firstStore = SettingsSessionStore(settings)
            val session = firstStore.createSession(origin = ConversationOrigin.Desktop)
            val pending =
                PendingQuestion(
                    sessionId = session.id,
                    requestId = "request-1",
                    questions =
                        listOf(
                            ChatQuestion(
                                question = "继续吗？",
                                options = listOf(ChatQuestionOption("继续", "继续执行当前任务")),
                            ),
                        ),
                )
            firstStore.upsertMessage(
                LocalMessage(
                    id = "assistant-1",
                    sessionId = session.id,
                    role = ChatRole.Assistant,
                    content = "",
                    status = MessageStatus.Streaming,
                    createdAtEpochMs = 1,
                    pendingQuestion = pending,
                ),
            )

            val restored = SettingsSessionStore(settings).getMessages(session.id).single().pendingQuestion
            assertEquals(pending, restored)
        }

    @Test
    fun questionPatchPreservesNewerTextAndReconcilesStaleStreamingCheckpoint() = runBlocking {
        val settings = MapSettings()
        val store = SettingsSessionStore(settings)
        val session = store.createSession(origin = ConversationOrigin.Desktop)
        val question = PendingQuestion(session.id, "q", listOf(ChatQuestion("选择", options = listOf(ChatQuestionOption("A")))))
        val original = LocalMessage("assistant", session.id, ChatRole.Assistant, "开始", MessageStatus.Streaming, 1,
            pendingQuestion = question)
        store.upsertMessage(original)
        val latest = original.copy(content = "更新后的正文", contextPercent = 37)
        store.updateInMemoryStreamingMessage(latest)
        val selected = question.copy(selections = mapOf("选择" to listOf("A")), customAnswers = mapOf("选择" to "草稿"))
        store.updatePendingQuestion(session.id, "q", selected)
        val saved = latest.copy(pendingQuestion = selected.copy(customAnswers = emptyMap()))
        assertEquals(saved, store.getMessages(session.id).single())
        store.checkpointStreamingMessage(latest)
        assertEquals(saved.copy(status = MessageStatus.Aborted), SettingsSessionStore(settings).getMessages(session.id).single())
    }

    @Test
    fun lateQuestionPatchCannotResurrectResolvedReplacedOrDeletedMessages() = runBlocking {
        val settings = MapSettings()
        val store = SettingsSessionStore(settings)
        val session = store.createSession(origin = ConversationOrigin.Desktop)
        val question = PendingQuestion(session.id, "q", listOf(ChatQuestion("选择")))
        val row = LocalMessage("assistant", session.id, ChatRole.Assistant, "最新", MessageStatus.Streaming, 1,
            pendingQuestion = question)
        store.upsertMessage(row)
        store.checkpointStreamingMessage(row)
        store.updatePendingQuestion(session.id, "previous", null)
        store.updatePendingQuestion(session.id, "q", question.copy(questions = listOf(ChatQuestion("过期"))))
        assertEquals(row, store.getMessages(session.id).single())
        store.updatePendingQuestion(session.id, "q", null)
        store.updatePendingQuestion(session.id, "q", question)
        store.checkpointStreamingMessage(row)
        val restored = SettingsSessionStore(settings)
        assertEquals(null, restored.getMessages(session.id).single().pendingQuestion)
        restored.deleteSession(session.id)
        restored.updatePendingQuestion(session.id, "q", question)
        assertTrue(restored.getMessages(session.id).isEmpty())
    }

    @Test
    fun toolPhaseLabelPersistsWithAssistantMessage() =
        runBlocking {
            val settings = MapSettings()
            val store = SettingsSessionStore(settings)
            val session = store.createSession(origin = ConversationOrigin.Desktop)
            store.upsertMessage(
                LocalMessage(
                    id = "assistant-tool",
                    sessionId = session.id,
                    role = ChatRole.Assistant,
                    content = "读取完成",
                    status = MessageStatus.Complete,
                    createdAtEpochMs = 1,
                    toolEvents = listOf(ToolTrace("completed", "call-1", "read_file", phaseLabel = "读取文件内容")),
                    processingDurationMs = 129_400,
                ),
            )

            val restored = SettingsSessionStore(settings).getMessages(session.id).single()
            assertEquals("读取文件内容", restored.toolEvents.single().phaseLabel)
            assertEquals(129_400L, restored.processingDurationMs)
        }

    @Test
    fun interruptedStreamingCheckpointRecoversPartialTextAsRetryableAndClearsIt() =
        runBlocking {
            val settings = MapSettings()
            val store = SettingsSessionStore(settings)
            val session = store.createSession(origin = ConversationOrigin.Desktop)
            store.upsertMessage(
                LocalMessage(
                    id = "user-1",
                    sessionId = session.id,
                    role = ChatRole.User,
                    content = "继续",
                    status = MessageStatus.Complete,
                    createdAtEpochMs = 1,
                ),
            )
            val assistant = LocalMessage(
                id = "assistant-1",
                sessionId = session.id,
                role = ChatRole.Assistant,
                content = "",
                status = MessageStatus.Streaming,
                createdAtEpochMs = 2,
            )
            store.upsertMessage(assistant)
            val indexBeforeStreaming = settings.getStringOrNull("vetta.session.messages.v2.${session.id}.index")
            val userRecordBeforeStreaming = settings.getStringOrNull("vetta.session.messages.v2.${session.id}.item.user-1")

            store.upsertStreamingMessage(assistant.copy(content = "部分回答"))

            assertEquals(indexBeforeStreaming, settings.getStringOrNull("vetta.session.messages.v2.${session.id}.index"))
            assertEquals(userRecordBeforeStreaming, settings.getStringOrNull("vetta.session.messages.v2.${session.id}.item.user-1"))
            val restored = SettingsSessionStore(settings).getMessages(session.id)
            assertEquals(listOf("继续", "部分回答"), restored.map { it.content })
            assertEquals(MessageStatus.Aborted, restored.last().status)
            assertEquals(null, settings.getStringOrNull("vetta.session.streaming.${session.id}"))

            val retry = org.agent567.android.domain.chat.prepareRetryTurn(restored)
            assertEquals("继续", retry?.draft)

            store.upsertMessage(assistant.copy(content = "完整回答", status = MessageStatus.Complete))

            assertEquals(null, settings.getStringOrNull("vetta.session.streaming.${session.id}"))
            assertEquals("完整回答", SettingsSessionStore(settings).getMessages(session.id).last().content)
        }

    @Test
    fun concurrentObserversReadTheSameMessagesPerSession() =
        runBlocking {
            val store = SettingsSessionStore(MapSettings())
            store.upsertMessage(
                LocalMessage(
                    id = "shared-message",
                    sessionId = "concurrent-session",
                    role = ChatRole.User,
                    content = "same snapshot",
                    status = MessageStatus.Complete,
                    createdAtEpochMs = 1,
                ),
            )
            val observed =
                coroutineScope {
                    (1..128)
                        .map { async(Dispatchers.Default) { store.observeMessages("concurrent-session").first() } }
                        .map { it.await() }
                }

            assertTrue(observed.all { it == observed.first() })
            assertEquals(listOf("same snapshot"), observed.first().map { it.content })
        }

    @Test
    @OptIn(ExperimentalEncodingApi::class)
    fun imagePayloadIsStoredOutsideMessageJsonAndSurvivesStoreRecreation() =
        runBlocking {
            val settings = MapSettings()
            val imageFiles = InMemoryMessageImageFileStore()
            val store = SettingsSessionStore(settings, imageFiles = imageFiles)
            val session = store.createSession()
            val bytes = "small image bytes".encodeToByteArray()
            store.upsertMessage(
                LocalMessage(
                    id = "message-with-image",
                    sessionId = session.id,
                    role = ChatRole.User,
                    content = "look",
                    status = MessageStatus.Complete,
                    createdAtEpochMs = 1,
                    images = listOf(MessageImage(id = "image-1", mimeType = "image/png", pendingBytes = bytes)),
                ),
            )

            val record = settings.getStringOrNull("agent567.session.messages.v2.${session.id}.item.message-with-image").orEmpty()
            assertFalse(record.contains(Base64.encode(bytes)))
            val restoredStore = SettingsSessionStore(settings, imageFiles = imageFiles)
            val restoredImage = restoredStore.getMessages(session.id).single().images.single()
            assertTrue(restoredImage.base64Data.isEmpty())
            assertTrue(restoredImage.storageKey != null)
            assertTrue(restoredStore.readMessageImageBytes(restoredImage)?.contentEquals(bytes) == true)
        }

    @Test
    @OptIn(ExperimentalEncodingApi::class)
    fun legacyMessageListMigratesImagesToFilesAndRemovesMonolithicJson() =
        runBlocking {
            val settings = MapSettings()
            val imageFiles = InMemoryMessageImageFileStore()
            val session = SettingsSessionStore(settings, imageFiles = imageFiles).createSession()
            val oldKey = "vetta.session.messages.${session.id}"
            settings.remove("agent567.session.messages.v2.${session.id}.index")
            val bytes = "legacy image".encodeToByteArray()
            settings[oldKey] =
                """{"items":[{"id":"legacy-message","sessionId":"${session.id}","role":"user","content":"old","status":"Complete","createdAtEpochMs":1,"images":[{"id":"legacy-image","mimeType":"image/png","base64Data":"${Base64.encode(bytes)}"}]}]}"""

            val migrated = SettingsSessionStore(settings, imageFiles = imageFiles).getMessages(session.id).single()

            assertTrue(migrated.images.single().storageKey != null)
            assertTrue(migrated.images.single().base64Data.isEmpty())
            assertEquals(null, settings.getStringOrNull(oldKey))
            assertTrue(imageFiles.readBytes(migrated.images.single().storageKey!!)?.contentEquals(bytes) == true)
        }

    @Test
    fun draftsSurviveStoreRecreationStayAccountScopedAndNeverDeleteSentImages() = runBlocking {
        val settings = MapSettings()
        val files = InMemoryMessageImageFileStore()
        val store = SettingsSessionStore(settings, imageFiles = files)
        val session = store.createSession()
        val image = org.agent567.android.domain.session.MessageImage("draft-image", "image/png", pendingBytes = byteArrayOf(1, 2, 3))
        val attachment = org.agent567.android.domain.session.PendingFileAttachment("draft-file", "notes.txt", "text/plain", byteArrayOf(4, 5), "first page")
        store.saveDraft(session.id, "account-a", org.agent567.android.domain.session.SessionDraft("unsent", listOf(image), listOf(attachment)))
        val reopened = SettingsSessionStore(settings, imageFiles = files)
        val restored = reopened.getDraft(session.id, "account-a")
        assertEquals("unsent", restored.text)
        assertTrue(restored.images.single().pendingBytes!!.contentEquals(byteArrayOf(1, 2, 3)))
        assertTrue(restored.files.single().bytes.contentEquals(byteArrayOf(4, 5)))
        assertEquals("first page", restored.files.single().readScope)
        assertEquals("", reopened.getDraft(session.id, "account-b").text)
        val sentImages = reopened.persistMessageImages(restored.images)
        reopened.upsertMessage(LocalMessage("sent", session.id, ChatRole.User, restored.text, MessageStatus.Complete, 1, images = sentImages))
        reopened.saveDraft(session.id, "account-a", org.agent567.android.domain.session.SessionDraft())
        assertEquals("", SettingsSessionStore(settings, imageFiles = files).getDraft(session.id, "account-a").text)
        assertTrue(reopened.readMessageImageBytes(reopened.getMessages(session.id).single().images.single())!!.contentEquals(byteArrayOf(1, 2, 3)))
        reopened.saveDraft(session.id, "account-b", org.agent567.android.domain.session.SessionDraft("other"))
        reopened.deleteSession(session.id)
        reopened.saveDraft(session.id, "account-b", org.agent567.android.domain.session.SessionDraft("late write"))
        assertEquals("", reopened.getDraft(session.id, "account-b").text)
    }

    @Test
    fun replayStateAndLegacyMessagesRoundtripThroughStoreAndMigration() =
        runBlocking {
            val settings = MapSettings()
            val store = SettingsSessionStore(settings)
            val session = store.createSession(title = "Replay")
            val replay = AssistantReplayState(
                inferenceApi = InferenceApi.Responses.wireValue,
                serviceIdentity = "https://api.567.wiki",
                groupName = "vip",
                modelId = "gpt-5",
                reasoningItems = listOf("""{"type":"reasoning","id":"rs_1","encrypted_content":"enc_1"}"""),
                toolCalls = listOf(ChatToolCall("call_1|fc_1", "lookup", """{"k":1}""")),
                signedReasoningReset = true,
            )
            store.upsertMessage(
                LocalMessage(
                    id = "a1",
                    sessionId = session.id,
                    role = ChatRole.Assistant,
                    content = "answer",
                    status = MessageStatus.Complete,
                    createdAtEpochMs = 10,
                    replayState = replay,
                ),
            )
            store.upsertMessage(
                LocalMessage(
                    id = "t1",
                    sessionId = session.id,
                    role = ChatRole.Tool,
                    content = "result",
                    status = MessageStatus.Complete,
                    createdAtEpochMs = 11,
                    toolCallId = "call_1|fc_1",
                ),
            )
            store.upsertMessage(
                LocalMessage(
                    id = "a_aborted",
                    sessionId = session.id,
                    role = ChatRole.Assistant,
                    content = "partial",
                    status = MessageStatus.Aborted,
                    createdAtEpochMs = 12,
                    replayState = replay,
                ),
            )

            val reloaded = SettingsSessionStore(settings)
            val loaded = reloaded.getMessages(session.id)
            assertEquals(replay, loaded[0].replayState)
            assertEquals("call_1|fc_1", loaded[1].toolCallId)
            assertEquals(null, loaded[2].replayState)

            val exported = reloaded.exportMigrationData(1024 * 1024)
            val importedStore = SettingsSessionStore(MapSettings())
            assertEquals(1, importedStore.importMigrationData(exported))
            val migrated = importedStore.getMessages(session.id)
            assertEquals(replay, migrated[0].replayState)
            assertEquals("call_1|fc_1", migrated[1].toolCallId)

            // Legacy record without replayState or toolCallId remains compatible.
            settings["agent567.session.messages.v2.${session.id}.item.legacy"] =
                """{"id":"legacy","sessionId":"${session.id}","role":"assistant","content":"old","status":"Complete","createdAtEpochMs":5}"""
            settings["agent567.session.messages.v2.${session.id}.index"] = """{"ids":["legacy","a1","t1"]}"""
            val withLegacy = SettingsSessionStore(settings).getMessages(session.id)
            assertEquals("old", withLegacy.first().content)
            assertEquals(null, withLegacy.first().replayState)
            assertEquals(replay, withLegacy[1].replayState)
        }

}

internal class InMemoryMessageImageFileStore : MessageImageFileStore {
    private val files = mutableMapOf<String, ByteArray>()

    override fun writeBytes(key: String, bytes: ByteArray): Boolean {
        files[key] = bytes.copyOf()
        return true
    }

    @OptIn(ExperimentalEncodingApi::class)
    override fun writeBase64(key: String, base64Data: String): Boolean =
        runCatching { writeBytes(key, Base64.decode(base64Data.substringAfter(',', base64Data))) }.getOrDefault(false)

    override fun readBytes(key: String): ByteArray? = files[key]?.copyOf()

    override fun delete(key: String) {
        files.remove(key)
    }
}
