package org.agent567.android.domain.session

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.flowOf

data class TaskMessageHeader(val id: String, val role: org.agent567.android.core.model.ChatRole, val status: MessageStatus,
    val createdAtEpochMs: Long, val processingDurationMs: Long?)

internal fun LocalMessage.taskHeader() = TaskMessageHeader(id, role, status, createdAtEpochMs, processingDurationMs)

interface SessionStore {
    val sessions: StateFlow<List<ChatSession>>

    fun observeMessages(sessionId: String): Flow<List<LocalMessage>>

    suspend fun getSession(id: String): ChatSession?

    suspend fun refresh() = Unit

    suspend fun hasDraft(sessionId: String): Boolean = false

    fun observeDraftPreviews(owner: String): Flow<Map<String, SessionDraftPreview>> = flowOf(emptyMap())

    suspend fun getDraft(sessionId: String, owner: String): SessionDraft = SessionDraft()

    suspend fun saveDraft(sessionId: String, owner: String, draft: SessionDraft) = Unit

    suspend fun getMessages(sessionId: String): List<LocalMessage>

    /** Read messages without creating/warming flow or running disk repairs (e.g. for inbox/task results). */
    suspend fun readTaskMessageHeaders(sessionId: String): List<TaskMessageHeader> = getMessages(sessionId).map { it.taskHeader() }

    /** Saves pending/legacy image payloads and returns file-backed message metadata. */
    suspend fun persistMessageImages(images: List<MessageImage>): List<MessageImage> = images

    /** Reads one file-backed image only when a request or export needs its bytes. */
    suspend fun readMessageImageBytes(image: MessageImage): ByteArray? = image.pendingBytes

    suspend fun readMessageFileBytes(file: MessageFileAttachment): ByteArray? = file.pendingBytes

    suspend fun createSession(
        title: String = DEFAULT_TITLE,
        modelId: String? = null,
        modelName: String? = null,
        origin: ConversationOrigin = ConversationOrigin.Cloud,
        remoteDeviceId: String? = null,
        remoteSessionId: String? = null,
        remoteSessionCreatedOnMobile: Boolean = false,
        workspaceProjectId: String? = null,
        assistantOwnerId: Long? = null,
        createAdditionalAssistant: Boolean = false,
    ): ChatSession

    fun selectedAssistant(ownerId: Long): ChatSession?

    fun selectAssistant(ownerId: Long, sessionId: String)

    suspend fun renameAssistant(ownerId: Long, sessionId: String, title: String)

    suspend fun updateSession(session: ChatSession)

    /** Changes only the conversation's project binding while preserving other session metadata. */
    suspend fun bindWorkspaceProject(sessionId: String, projectId: String?) {
        val session = getSession(sessionId) ?: return
        updateSession(session.copy(workspaceProjectId = projectId, workspaceBindingInitialized = true))
    }

    suspend fun deleteSession(id: String)

    suspend fun upsertMessage(message: LocalMessage)

    /** Publish both new rows together and return the user message with file-backed images. */
    suspend fun appendTurn(user: LocalMessage, assistant: LocalMessage): LocalMessage

    /** Patch only the matching question on the latest assistant row. Null clears a resolved request. */
    suspend fun updatePendingQuestion(sessionId: String, requestId: String, question: PendingQuestion?)

    /** Finalize only the existing active row; a deleted/terminal reply cannot be resurrected. */
    suspend fun finishStreamingMessage(message: LocalMessage)

    /** Attach to the latest revision without replacing concurrently published text or status. */
    suspend fun attachMessageImage(sessionId: String, messageId: String, image: MessageImage)

    /** Update in-memory message flow for streaming UI display (~70ms) without disk write. */
    suspend fun updateInMemoryStreamingMessage(message: LocalMessage) = upsertStreamingMessage(message)

    /** Periodic streaming checkpoint (~1s) to disk. */
    suspend fun checkpointStreamingMessage(message: LocalMessage) = upsertStreamingMessage(message)

    /** Persist an in-progress assistant snapshot without rewriting the full conversation history when supported. */
    suspend fun upsertStreamingMessage(message: LocalMessage) = upsertMessage(message)

    suspend fun replaceMessages(sessionId: String, messages: List<LocalMessage>)

    suspend fun exportMigrationData(
        maxBytes: Long,
        onProgress: (completed: Int, total: Int) -> Unit = { _, _ -> },
    ): String

    suspend fun importMigrationData(serialized: String): Int

    companion object {
        /** Owner-scoped composer storage before a conversation has an ID. */
        const val NEW_CHAT_DRAFT = "new-chat"
        const val DEFAULT_TITLE = "新对话"
    }
}
