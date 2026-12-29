package org.agent567.android.domain.session

/** Stores message attachment payloads outside the settings-backed message index. */
interface MessageFileStore {
    fun writeBytes(key: String, bytes: ByteArray): Boolean

    fun readBytes(key: String): ByteArray?

    fun delete(key: String)
}

/** Stores message image payloads and retains the legacy image-specific base64 writer. */
interface MessageImageFileStore : MessageFileStore {
    fun writeBase64(key: String, base64Data: String): Boolean
}

expect fun createPlatformMessageImageFileStore(): MessageImageFileStore

expect fun createPlatformMessageFileStore(): MessageFileStore

internal const val MAX_MESSAGE_IMAGE_BYTES = org.agent567.android.core.model.MAX_IMAGE_PAYLOAD_BYTES
internal const val MAX_MESSAGE_IMAGE_BASE64_CHARS = org.agent567.android.core.model.MAX_IMAGE_PAYLOAD_BASE64_CHARS
internal const val MAX_DOCUMENT_BYTES = 12 * 1024 * 1024
