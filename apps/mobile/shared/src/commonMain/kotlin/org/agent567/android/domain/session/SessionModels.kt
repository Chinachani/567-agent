package org.agent567.android.domain.session

import org.agent567.android.core.model.ChatContentPart
import org.agent567.android.core.model.AssistantReplayState
import org.agent567.android.core.model.ChatMessage
import org.agent567.android.core.model.ChatRole
import org.agent567.android.core.model.ChatQuestion
import org.agent567.android.core.model.TokenUsage
import org.agent567.android.core.model.withoutInlineImageData

enum class MessageStatus {
    Pending,
    Streaming,
    Complete,
    Error,
    Aborted,
}

enum class ConversationOrigin {
    Cloud,
    Desktop,
}

data class ChatSession(
    val id: String,
    val title: String,
    val modelId: String?,
    val modelName: String?,
    val createdAtEpochMs: Long,
    val updatedAtEpochMs: Long,
    val pinned: Boolean = false,
    val origin: ConversationOrigin = ConversationOrigin.Cloud,
    val remoteDeviceId: String? = null,
    val remoteSessionId: String? = null,
    /** This mirror represents a new Desktop session initiated from the mobile app. */
    val remoteSessionCreatedOnMobile: Boolean = false,
    /** The local Android project visible to this conversation, if any. */
    val workspaceProjectId: String? = null,
    /** False only for records written before conversation-level project binding existed. */
    val workspaceBindingInitialized: Boolean = true,
    /** A desktop turn whose prompt may have been accepted while the mobile stream was lost. */
    val pendingRemoteTurn: PendingRemoteTurn? = null,
    val titleManuallyEdited: Boolean = false,
    val context: MobileSessionContext = MobileSessionContext(),
    /** Owner of a long-lived assistant conversation. Zero represents the signed-out workspace. */
    val assistantOwnerId: Long? = null,
) {
    fun isVisibleTo(userId: Long): Boolean = assistantOwnerId == null || assistantOwnerId == userId
}

data class PendingRemoteTurn(
    val turnId: String,
    val deviceId: String,
    val remoteSessionId: String?,
    val assistantMessageId: String,
    val createdAtEpochMs: Long,
)

data class MessageImage(
    val id: String,
    val mimeType: String,
    val fileName: String? = null,
    /** Inline data is only held while composing, importing legacy data, or making a request. */
    val base64Data: String = "",
    /** App-private image file key. Message metadata persists this instead of image bytes. */
    val storageKey: String? = null,
    /** Raw picker bytes stay unencoded until the SessionStore writes the image file. */
    val pendingBytes: ByteArray? = null,
) {
    fun toContentPart(): ChatContentPart.Image =
        ChatContentPart.Image(mimeType = mimeType, base64Data = base64Data)
}

data class MessageFileAttachment(
    val id: String,
    val fileName: String,
    val mimeType: String,
    val sizeBytes: Long,
    val sha256: String? = null,
    val readScope: String = "",
    val storageKey: String? = null,
    val pendingBytes: ByteArray? = null,
    val textTokens: Long = 0,
) {
    override fun toString(): String = "MessageFileAttachment(mimeType=$mimeType, sizeBytes=$sizeBytes)"
}

data class LocalMessage(
    val id: String,
    val sessionId: String,
    val role: ChatRole,
    val content: String,
    val status: MessageStatus,
    val createdAtEpochMs: Long,
    /** Total time spent generating this assistant turn, retained after it finishes. */
    val processingDurationMs: Long? = null,
    val errorMessage: String? = null,
    val images: List<MessageImage> = emptyList(),
    /** Phone attachments reference private files. Remote and legacy records can be metadata-only. */
    val files: List<MessageFileAttachment> = emptyList(),
    val toolEvents: List<ToolTrace> = emptyList(),
    val thinking: String = "",
    val usage: TokenUsage? = null,
    val contextPercent: Int? = null,
    /** 待用户回答的问题属于这条 assistant 消息，持久化后可在切换/重启后继续处理。 */
    val pendingQuestion: PendingQuestion? = null,
    val sources: List<org.agent567.android.core.model.ChatSource> = emptyList(),
    val replayState: AssistantReplayState? = null,
    val toolCallId: String? = null,
    /** 保留只有终态回执、尚未匹配到电脑历史的本机回复。 */
    val awaitingDesktopHistory: Boolean = false,
    val continuesAssistantId: String? = null,
    /** Committed additions to this prompt, used to reconcile a draft after a process exit. */
    val insertedInputIds: List<String> = emptyList(),
) {
    /** A projection only: old records retain their original source and image attachments. */
    val conversationText: String
        get() = if (role == ChatRole.Assistant) withoutInlineImageData(content) else content

    fun toChatMessage(fileParts: List<ChatContentPart> = emptyList()): ChatMessage {
        val parts = mutableListOf<ChatContentPart>()
        val text = conversationText
        if (text.isNotEmpty()) {
            parts.add(ChatContentPart.Text(text))
        }
        images.forEach { parts.add(it.toContentPart()) }
        parts.addAll(fileParts)
        if (parts.isEmpty()) {
            parts.add(ChatContentPart.Text(""))
        }
        return ChatMessage(
            role = role,
            parts = parts,
            replayState = if (role == ChatRole.Assistant && status == MessageStatus.Complete) replayState else null,
            toolCallId = if (role == ChatRole.Tool) toolCallId?.takeIf { it.isNotBlank() } else null,
        )
    }

    val hasVisualContent: Boolean
        get() = content.isNotBlank() || thinking.isNotBlank() || toolEvents.isNotEmpty() || images.isNotEmpty() || files.isNotEmpty()

    val hasReplayableContextContent: Boolean
        get() = hasVisualContent ||
            (role == ChatRole.Assistant && status == MessageStatus.Complete && replayState?.toolCalls?.isNotEmpty() == true) ||
            (role == ChatRole.Tool && !toolCallId.isNullOrBlank())
}

data class ToolTrace(
    val phase: String,
    val toolCallId: String,
    val toolName: String,
    val detail: String? = null,
    val durationMs: Long? = null,
    val arguments: String? = null,
    val result: String? = null,
    val phaseLabel: String? = null,
    /** UTF-16 position in the displayed reply when the call first appeared. Older traces have no anchor. */
    val textOffset: Int? = null,
)

data class PendingQuestion(
    val sessionId: String = "",
    val requestId: String,
    val questions: List<ChatQuestion>,
    val selections: Map<String, List<String>> = emptyMap(),
    val isSandboxApproval: Boolean = false,
    val customAnswers: Map<String, String> = emptyMap(),
)

expect fun nowEpochMs(): Long

expect fun formatLocalMessageTime(epochMs: Long): String

internal data class LocalHistoryDays(val today: Long, val yesterday: Long, val week: Long, val tomorrow: Long)
internal expect fun localHistoryDays(now: Long): LocalHistoryDays
