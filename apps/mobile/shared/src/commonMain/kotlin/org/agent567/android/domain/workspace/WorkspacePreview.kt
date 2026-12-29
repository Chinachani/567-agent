package org.agent567.android.domain.workspace

internal enum class WorkspaceFileKind {
    Text, Html, Table, Image, Pdf, Office, Audio, Video, External,
}

internal fun workspaceFileKind(path: String): WorkspaceFileKind = when (path.substringAfterLast('.', "").lowercase()) {
    "html", "htm" -> WorkspaceFileKind.Html
    "csv", "tsv" -> WorkspaceFileKind.Table
    "pdf" -> WorkspaceFileKind.Pdf
    "docx", "xlsx", "pptx", "odt", "ods", "odp" -> WorkspaceFileKind.Office
    "png", "jpg", "jpeg", "webp", "gif", "bmp", "heic", "heif", "avif", "ico" -> WorkspaceFileKind.Image
    "mp3", "m4a", "ogg", "oga", "opus", "wav", "flac", "aac", "amr", "mid", "midi" -> WorkspaceFileKind.Audio
    "mp4", "m4v", "webm", "mkv", "mov", "avi", "3gp", "mpeg", "mpg" -> WorkspaceFileKind.Video
    "doc", "xls", "ppt", "rtf", "xlsb", "docm", "xlsm", "pptm", "wps", "et", "dps", "epub",
    "apk", "aar", "jar", "zip", "7z", "rar", "gz", "tar", "bz2", "xz", "db", "sqlite", "sqlite3",
    "so", "dex", "class", "ttf", "otf", "woff", "woff2", "psd", "tif", "tiff" -> WorkspaceFileKind.External
    else -> WorkspaceFileKind.Text
}

internal val WorkspaceFileKind.isText: Boolean
    get() = this == WorkspaceFileKind.Text || this == WorkspaceFileKind.Html || this == WorkspaceFileKind.Table

internal expect fun readOfficeAttachment(extension: String, bytes: ByteArray, preview: Boolean): String?

/** Bound both the paragraph height and the length of a single unbroken line. */
internal fun previewTextBlocks(text: String): List<String> = buildList {
    var start = 0
    while (start < text.length) {
        var end = start
        var lines = 0
        while (end < text.length && end - start < 2048 && lines < 64) {
            val char = text[end++]
            if (char == '\n' || (char == '\r' && text.getOrNull(end) != '\n')) lines++
        }
        if (end < text.length && text[end - 1].isHighSurrogate() && text[end].isLowSurrogate()) end--
        if (end < text.length && text[end - 1] == '\r' && text[end] == '\n') end--
        add(text.substring(start, end))
        start = end
    }
}
