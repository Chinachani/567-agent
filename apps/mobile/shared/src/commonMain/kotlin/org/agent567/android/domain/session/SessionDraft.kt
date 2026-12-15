package org.agent567.android.domain.session

/** Composer state belongs to an account and a local session; it is excluded from history exports. */
data class SessionDraft(
    val text: String = "",
    val images: List<MessageImage> = emptyList(),
    val files: List<PendingFileAttachment> = emptyList(),
    val queue: List<QueuedInput> = emptyList(),
    /** Only for unsent first turns. Existing conversations own their binding. */
    val workspaceProjectId: String? = null,
)

/** A bounded, display-only excerpt. Never use this as a conversation title or message. */
data class SessionDraftPreview(val excerpt: String, val images: Int, val files: Int)

@kotlinx.serialization.Serializable
data class QueuedInput(val id: String, val text: String, val insert: Boolean)

data class PendingFileAttachment(
    val id: String,
    val fileName: String,
    val mimeType: String,
    val bytes: ByteArray,
    val readScope: String = "",
)
