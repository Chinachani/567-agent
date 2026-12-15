package org.agent567.android.ui.media

import java.io.File
import java.io.InputStream
import org.agent567.android.domain.session.MessageImage

// Both MediaStore and pre-Android 10 saves belong in the existing album.
internal const val GALLERY_DIRECTORY = "567Agent"

internal fun galleryImageName(image: MessageImage, timestamp: Long): String {
    val suppliedName = image.fileName.orEmpty()
        .substringAfterLast('/')
        .substringAfterLast('\\')
        .filterNot { it.isISOControl() }
    val stem = suppliedName.substringBeforeLast('.', suppliedName).trim('.', ' ').take(80)
    // Historical generated images share the same name. Never expose a remote reference ID in the export.
    val generated = image.id.startsWith("gen-") && (stem == "generated" || stem.startsWith("generated-"))
    val baseName = if (generated || stem.isBlank()) "567-agent-image-$timestamp" else stem
    return "$baseName.${image.mimeType.fileExtension()}"
}

/** Reserve the destination before copying so a retry cannot truncate or delete an older photo. */
internal fun writeGalleryImage(directory: File, filename: String, input: InputStream): File {
    require(filename.isNotBlank() && filename != "." && filename != ".." && '/' !in filename && '\\' !in filename)
    if (!directory.isDirectory) directory.mkdirs()
    check(directory.isDirectory) { "无法创建相册目录" }
    val requested = File(directory, filename)
    val target = if (requested.createNewFile()) requested else {
        File.createTempFile("${requested.nameWithoutExtension}-".padEnd(3, '-'), ".${requested.extension}", directory)
    }
    try {
        target.outputStream().use { input.copyTo(it) }
        return target
    } catch (error: Exception) {
        target.delete()
        throw error
    }
}

private fun String.fileExtension(): String = when (lowercase()) {
    "image/jpeg", "image/jpg" -> "jpg"
    "image/webp" -> "webp"
    "image/gif" -> "gif"
    "image/heic" -> "heic"
    "image/heif" -> "heif"
    "image/avif" -> "avif"
    "image/heic-sequence" -> "heic"
    "image/heif-sequence" -> "heif"
    else -> "png"
}
