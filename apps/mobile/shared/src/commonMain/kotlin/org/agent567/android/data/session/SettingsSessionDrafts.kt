package org.agent567.android.data.session

import com.russhwolf.settings.set
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.map
import kotlinx.serialization.Serializable
import org.agent567.android.core.settings.Agent567Settings
import org.agent567.android.core.net.Agent567Json
import org.agent567.android.domain.session.*
import kotlin.random.Random

/** Called under the owning SessionStore IO mutex. Payloads have separate keys from sent attachments. */
@OptIn(kotlin.io.encoding.ExperimentalEncodingApi::class)
internal class SettingsSessionDrafts(private val storage: Agent567Settings, private val files: MessageImageFileStore) {
    private fun key(session: String) = "agent567.session.drafts.v1.$session"
    private fun entries(session: String): List<DraftDto> = storage.getStringOrNull(key(session))?.let {
        Agent567Json.decodeFromString(DraftListDto.serializer(), it).items
    }.orEmpty()

    fun hasDraft(session: String): Boolean = entries(session).isNotEmpty()

    private val previews = MutableStateFlow<Map<String, Map<String, SessionDraftPreview>>?>(null)

    /** Called once under the store lock. Never load image/file bytes or migrate legacy keys here. */
    fun initializePreviews(sessions: List<ChatSession>) {
        if (previews.value != null) return
        previews.value = buildMap {
            for (session in sessions) {
                if (session.assistantOwnerId != null || session.origin != ConversationOrigin.Cloud) continue
                val items = runCatching {
                    val json = storage.peekString(key(session.id)) ?: return@runCatching emptyList()
                    Agent567Json.decodeFromString(DraftListDto.serializer(), json).items
                }.getOrNull() ?: continue
                val summaries = summaries(items)
                if (summaries.isNotEmpty()) put(session.id, summaries)
            }
        }
    }

    fun observePreviews(owner: String) = previews.filterNotNull().map { index ->
        buildMap {
            for ((id, owners) in index) owners[owner]?.let { put(id, it) }
        }
    }

    private fun summaries(items: List<DraftDto>): Map<String, SessionDraftPreview> = buildMap {
        for (item in items) {
            // Queued turns may already be committed. Only show what's still in the composer.
            val label = item.text.take(160).trim().ifEmpty {
                item.files.firstOrNull()?.name ?: item.images.firstOrNull()?.name.orEmpty()
            }
            val excerpt = label.take(160).replace(whitespace, " ").take(80).dropLastWhile { it.isHighSurrogate() }
            if (excerpt.isNotBlank() || item.files.isNotEmpty() || item.images.isNotEmpty()) {
                put(item.owner, SessionDraftPreview(excerpt, item.images.size, item.files.size))
            }
        }
    }

    private val whitespace = Regex("\\s+")

    fun read(session: String, owner: String): SessionDraft {
        val draft = entries(session).firstOrNull { it.owner == owner } ?: return SessionDraft()
        fun bytes(item: DraftAttachmentDto): ByteArray = checkNotNull(files.readBytes(item.key)) { "Draft attachment unavailable" }
        return SessionDraft(draft.text,
            draft.images.map { MessageImage(it.id, it.mime, it.name, pendingBytes = bytes(it)) },
            draft.files.map { PendingFileAttachment(it.id, it.name.orEmpty(), it.mime, bytes(it), it.scope) },
            draft.queue, draft.workspaceProjectId)
    }

    fun write(session: String, owner: String, draft: SessionDraft, listable: Boolean) {
        require(draft.images.size <= 6 && draft.files.size <= 10)
        require(draft.files.sumOf { it.bytes.size.toLong() } <= 48L * 1024 * 1024)
        val all = entries(session)
        val old = all.firstOrNull { it.owner == owner }
        val written = mutableListOf<String>()
        fun persist(id: String, name: String?, mime: String, scope: String, bytes: () -> ByteArray, previous: List<DraftAttachmentDto>): DraftAttachmentDto {
            previous.firstOrNull { it.id == id }?.let { return it.copy(scope = scope) }
            val key = "draft-" + Random.nextLong().toULong().toString(16) + Random.nextLong().toULong().toString(16)
            check(files.writeBytes(key, bytes())) { "Draft attachment could not be saved" }
            written += key
            return DraftAttachmentDto(id, name, mime, key, scope)
        }
        try {
            val next = DraftDto(owner, draft.text,
                draft.images.map { image -> persist(image.id, image.fileName, image.mimeType, "", {
                    image.pendingBytes ?: image.storageKey?.let(files::readBytes)
                        ?: image.base64Data.takeIf { it.isNotBlank() }?.let { kotlin.io.encoding.Base64.decode(it.substringAfter(',', it)) }
                        ?: error("Draft image bytes unavailable")
                }, old?.images.orEmpty()) },
                draft.files.map { file -> persist(file.id, file.fileName, file.mimeType, file.readScope, { file.bytes }, old?.files.orEmpty()) },
                draft.queue, draft.workspaceProjectId.takeIf { session == SessionStore.NEW_CHAT_DRAFT })
            val remaining = all.filterNot { it.owner == owner } + listOf(next).filter {
                it.text.isNotEmpty() || it.images.isNotEmpty() || it.files.isNotEmpty() || it.queue.isNotEmpty()
            }
            if (remaining.isEmpty()) storage.remove(key(session))
            else storage[key(session)] = Agent567Json.encodeToString(DraftListDto.serializer(), DraftListDto(remaining))
            if (listable) previews.value?.let { index ->
                val summaries = summaries(remaining)
                if (summaries.isEmpty()) previews.value = index - session
                else if (index[session] != summaries) previews.value = index + (session to summaries)
            }
            val retained = (next.images + next.files).map { it.key }.toSet()
            (old?.images.orEmpty() + old?.files.orEmpty()).filterNot { it.key in retained }.forEach { files.delete(it.key) }
        } catch (error: Throwable) {
            written.forEach(files::delete)
            throw error
        }
    }

    fun delete(session: String) {
        val all = entries(session)
        storage.remove(key(session))
        previews.value?.let { if (session in it) previews.value = it - session }
        all.flatMap { it.images + it.files }.forEach { files.delete(it.key) }
    }
}

@Serializable private data class DraftListDto(val items: List<DraftDto> = emptyList())
@Serializable private data class DraftDto(
    val owner: String,
    val text: String,
    val images: List<DraftAttachmentDto>,
    val files: List<DraftAttachmentDto>,
    val queue: List<QueuedInput> = emptyList(),
    val workspaceProjectId: String? = null,
)
@Serializable private data class DraftAttachmentDto(val id: String, val name: String?, val mime: String, val key: String, val scope: String = "")
