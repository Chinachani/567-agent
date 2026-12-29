package org.agent567.android.domain.conversation

import org.agent567.android.domain.remote.PairedDesktopTarget
import org.agent567.android.domain.remote.PairingRoute
import org.agent567.android.domain.remote.pairingConnectionAttempts

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import org.agent567.android.core.model.ChatMessage
import org.agent567.android.core.model.ChatStreamEvent
import org.agent567.android.core.model.LlmModel
import org.agent567.android.core.model.ChatRole
import org.agent567.android.domain.session.MessageStatus
import org.agent567.android.domain.session.RemoteSessionFile
import org.agent567.android.domain.device.DesktopDevice

data class RemoteSessionModelCatalog(
    val currentModelId: String?,
    val models: List<LlmModel>,
    val lastUserMessageId: String? = null,
    val serviceRoute: String? = null,
    val currentModelUnavailable: Boolean = false,
    val currentReasoningLevel: String? = null,
    val supportsReasoningSelection: Boolean = false,
)

data class RemoteDesktopSessionSummary(
    val id: String,
    val title: String,
    val updatedAtEpochMs: Long,
)

data class RemoteDesktopSessionCatalog(
    val sessions: List<RemoteDesktopSessionSummary>,
    val failedDirectoryCount: Int = 0,
)

data class RemoteDesktopHistoryMessage(
    val id: String,
    val role: ChatRole,
    val text: String,
    val timestamp: Long,
    val status: MessageStatus = MessageStatus.Complete,
    val thinking: String? = null,
    val tools: List<ChatStreamEvent.Tool>? = null,
    val sources: List<org.agent567.android.core.model.ChatSource>? = null,
)

data class RemoteDesktopImageChunk(
    val mimeType: String,
    val sizeBytes: Int,
    val dataBase64: String,
    val revision: String? = null,
)

data class RemoteToolboxAbility(
    val slug: String,
    val type: String,
    val name: String,
    val description: String,
    val version: String,
    val author: String,
    val category: String,
    val tags: List<String>,
    val installable: Boolean,
    val installed: Boolean,
)

const val REMOTE_DRAFT_MAX_CHARS = 60_000
const val REMOTE_DRAFT_TOTAL_MAX_CHARS = 120_000
const val REMOTE_DRAFT_MAX_UTF8_BYTES = 512 * 1024

enum class RemoteDraftTargetType {
    New,
    Existing,
}

data class RemoteDesktopDraftAppendResult(
    val saved: Boolean,
    val deduplicated: Boolean,
    val targetType: RemoteDraftTargetType,
    val sessionId: String? = null,
    val draftLength: Int,
)

data class RemotePromptFileAttachment(
    val fileName: String,
    val mimeType: String,
    val bytes: ByteArray,
)

data class DesktopQuestionUpdate(
    val pending: ChatStreamEvent.UserInputRequired? = null,
    val resolvedRequestId: String? = null,
)

interface RemoteConversationGateway {
    fun observeDesktopQuestions(localSessionId: String, remoteSessionId: String): Flow<DesktopQuestionUpdate> =
        kotlinx.coroutines.flow.emptyFlow()

    suspend fun uploadDesktopFile(
        deviceId: String,
        remoteSessionId: String,
        file: RemoteUploadSource,
        onProgress: (Int, Int) -> Unit,
    ): String = throw org.agent567.android.domain.session.RemoteFilesUnsupportedException()

    suspend fun uploadDesktopFile(
        deviceId: String,
        remoteSessionId: String,
        file: RemotePromptFileAttachment,
        onProgress: (Int, Int) -> Unit,
    ): String = uploadDesktopFile(deviceId, remoteSessionId, RemoteUploadSource.fromBytes(file.fileName, file.mimeType, file.bytes), onProgress)
    suspend fun readTaskResults(deviceId: String): org.agent567.android.domain.followup.TaskResultSnapshot? = null
    suspend fun listDesktopFiles(localSessionId: String, remoteSessionId: String, path: String, offset: Int = 0): org.agent567.android.domain.session.RemoteSessionFilePage? = null
    suspend fun readDesktopFileChunk(
        localSessionId: String,
        remoteSessionId: String,
        path: String,
        offset: Int,
        length: Int,
        modifiedAt: Double?,
    ): org.agent567.android.domain.session.RemoteSessionFileChunk? = null
    suspend fun saveDesktopOriginal(
        localSessionId: String,
        remoteSessionId: String,
        file: RemoteSessionFile,
        write: suspend (ByteArray) -> Unit,
    ): Unit = throw org.agent567.android.domain.session.RemoteFilesUnsupportedException()

    suspend fun readDesktopProjectCollaboration(localSessionId: String, remoteSessionId: String): org.agent567.android.domain.session.ProjectCollaborationSnapshot? = null
    suspend fun updateDesktopProjectCollaboration(localSessionId: String, remoteSessionId: String, patch: org.agent567.android.domain.session.ProjectCollaborationPatch): org.agent567.android.domain.session.ProjectCollaborationSnapshot? = null
    suspend fun controlDesktopProjectCollaboration(localSessionId: String, remoteSessionId: String, control: org.agent567.android.domain.session.ProjectCollaborationControl): org.agent567.android.domain.session.ProjectCollaborationSnapshot? = null
    suspend fun readDesktopWorkbench(localSessionId: String, remoteSessionId: String): org.agent567.android.domain.session.SessionWorkbenchSnapshot? = null
    suspend fun readDesktopWorkbenchDetail(localSessionId: String, remoteSessionId: String, kind: String, id: String): org.agent567.android.domain.session.SessionWorkbenchDetail? = null
    suspend fun readDesktopAttachmentChunk(localSessionId: String, remoteSessionId: String, id: String, offset: Int, length: Int): RemoteDesktopImageChunk? = null

    suspend fun updateDesktopContextSelection(localSessionId: String, remoteSessionId: String, selection: org.agent567.android.domain.session.ContextWorkspaceSnapshot): org.agent567.android.domain.session.ChatContextSnapshot? = null

    suspend fun readDesktopContext(localSessionId: String, remoteSessionId: String): org.agent567.android.domain.session.ChatContextSnapshot? = null
    suspend fun compactDesktopContext(localSessionId: String, remoteSessionId: String): org.agent567.android.domain.session.ChatContextSnapshot? = null
    suspend fun setDesktopAutoCompaction(localSessionId: String, remoteSessionId: String, enabled: Boolean): org.agent567.android.domain.session.ChatContextSnapshot? = null

    val devices: StateFlow<List<DesktopDevice>>

    fun deviceIdForPairing(mobileDeviceId: String): String? = devices.value.singleOrNull()?.id

    suspend fun connect(target: String): Boolean

    suspend fun connect(targets: List<String>): Boolean {
        for (target in targets) if (connect(target)) return true
        return false
    }

    suspend fun connectPaired(
        targets: List<PairedDesktopTarget>,
        mobileDeviceId: String,
        resumeFirst: Boolean,
        onAuthenticated: suspend (PairingRoute) -> Unit,
    ): Boolean {
        for (attempt in pairingConnectionAttempts(targets, resumeFirst)) {
            if (connect(attempt.target)) {
                onAuthenticated(attempt.route)
                return true
            }
        }
        return false
    }

    /** Wake an existing reconnect loop without replacing active requests or resending prompts. */
    fun retryConnection(): Boolean = false

    suspend fun disconnect(deviceId: String)

    suspend fun listDesktopSessions(deviceId: String): List<RemoteDesktopSessionSummary>? = null

    suspend fun readDesktopSessionCatalog(deviceId: String): RemoteDesktopSessionCatalog? =
        listDesktopSessions(deviceId)?.let { RemoteDesktopSessionCatalog(it) }

    suspend fun deleteDesktopSession(deviceId: String, remoteSessionId: String): Boolean? = null

    suspend fun deleteEmptyDesktopSession(deviceId: String, remoteSessionId: String): Boolean? = null

    suspend fun readDesktopSessionHistory(
        localSessionId: String,
        remoteSessionId: String,
    ): List<RemoteDesktopHistoryMessage>? = null

    suspend fun readDesktopGeneratedImageChunk(
        localSessionId: String,
        remoteSessionId: String,
        imageId: String,
        offset: Int,
        length: Int,
    ): RemoteDesktopImageChunk? = null

    suspend fun sendEncryptedSessionMigrationArchive(
        deviceId: String,
        archive: ByteArray,
        passphrase: String,
        onAwaitingApproval: () -> Unit = {},
        onProgress: (completedChunks: Int, totalChunks: Int) -> Unit = { _, _ -> },
    ): Boolean? = null

    suspend fun createDesktopSession(localSessionId: String, deviceId: String): Pair<String, RemoteSessionModelCatalog>? = null

    suspend fun readDesktopSessionModels(localSessionId: String, remoteSessionId: String): RemoteSessionModelCatalog? = null

    suspend fun selectDesktopSessionModel(
        localSessionId: String,
        remoteSessionId: String,
        modelId: String,
    ): RemoteSessionModelCatalog? = null

    /** A null level explicitly restores the model default. Model-only selection omits the level. */
    suspend fun selectDesktopReasoning(
        localSessionId: String,
        remoteSessionId: String,
        modelKey: String,
        reasoningLevel: String?,
    ): RemoteSessionModelCatalog? = null

    suspend fun readDesktopPromptSuggestions(localSessionId: String, remoteSessionId: String): List<String>? = null

    suspend fun readDesktopToolbox(deviceId: String): List<RemoteToolboxAbility>? = null

    suspend fun installDesktopToolboxAbility(deviceId: String, type: String, slug: String): Boolean? = null

    suspend fun supportsDesktopDraftAppend(deviceId: String): Boolean? = null

    suspend fun appendDesktopDraft(
        deviceId: String,
        idempotencyKey: String,
        targetType: RemoteDraftTargetType,
        remoteSessionId: String?,
        text: String,
    ): RemoteDesktopDraftAppendResult? = null

    fun stream(
        localSessionId: String,
        deviceId: String,
        remoteSessionId: String?,
        messages: List<ChatMessage>,
        retryPreviousTurn: Boolean = false,
    ): Flow<ChatStreamEvent>

    fun streamWithAttachments(
        localSessionId: String,
        deviceId: String,
        remoteSessionId: String?,
        messages: List<ChatMessage>,
        retryPreviousTurn: Boolean,
        promptText: String,
        files: List<RemotePromptFileAttachment>,
        remoteTurnId: String? = null,
    ): Flow<ChatStreamEvent> = stream(localSessionId, deviceId, remoteSessionId, messages, retryPreviousTurn)

    /** Reads one previously submitted turn by ID, with an optional Desktop session ID. */
    fun recoverRemoteTurn(
        localSessionId: String,
        deviceId: String,
        remoteSessionId: String?,
        turnId: String,
    ): Flow<ChatStreamEvent> = flow {
        throw RemoteConversationException("当前电脑端不支持任务断线恢复，请更新电脑端后再试")
    }

    fun resolvedRemoteSessionId(localSessionId: String): String?

    suspend fun abort(localSessionId: String, deviceId: String, remoteSessionId: String?)

    suspend fun respond(
        localSessionId: String,
        deviceId: String,
        remoteSessionId: String?,
        requestId: String,
        answers: List<Pair<String, List<String>>>,
        cancelled: Boolean = false,
    )
}

object UnavailableRemoteConversationGateway : RemoteConversationGateway {
    override val devices: StateFlow<List<DesktopDevice>> = MutableStateFlow(emptyList())

    override suspend fun connect(target: String): Boolean = false

    override suspend fun disconnect(deviceId: String) = Unit

    override fun stream(
        localSessionId: String,
        deviceId: String,
        remoteSessionId: String?,
        messages: List<ChatMessage>,
        retryPreviousTurn: Boolean,
    ): Flow<ChatStreamEvent> =
        kotlinx.coroutines.flow.flow {
            throw RemoteConversationException("桌面连接已断开，请重新连接后再试")
        }

    override fun resolvedRemoteSessionId(localSessionId: String): String? = null

    override suspend fun abort(localSessionId: String, deviceId: String, remoteSessionId: String?) = Unit

    override suspend fun respond(
        localSessionId: String,
        deviceId: String,
        remoteSessionId: String?,
        requestId: String,
        answers: List<Pair<String, List<String>>>,
        cancelled: Boolean,
    ) = Unit
}

open class RemoteConversationException(message: String) : IllegalStateException(message)

/** A missing snapshot does not establish whether the prompt ran or finished. */
class RemoteTurnUnresolvedException(
    val accepted: Boolean = false,
    val remoteSessionId: String? = null,
) : RemoteConversationException("Remote turn outcome is unknown")
