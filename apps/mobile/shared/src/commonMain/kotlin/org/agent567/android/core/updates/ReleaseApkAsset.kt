package org.agent567.android.core.updates

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

internal data class ReleaseApkAsset(val url: String, val name: String, val size: Long?, val sha256: String?)

internal const val RELEASE_BASE = "https://github.com/Chinachani/567-agent/releases"
internal val releaseTag = Regex("""v\d+\.\d+\.\d+""")

internal fun officialApkUrl(tag: String, name: String): String? {
    if (!releaseTag.matches(tag) || name != "567-agent-" + tag.drop(1) + ".apk") return null
    return "$RELEASE_BASE/download/$tag/$name"
}

/** Metadata stays on the official repository even when the user selects a download mirror. */
internal fun releaseApkAsset(assets: JsonArray?, tag: String): ReleaseApkAsset? = assets?.firstNotNullOfOrNull { asset ->
    val json = asset as? JsonObject ?: return@firstNotNullOfOrNull null
    val name = (json["name"] as? JsonPrimitive)?.content ?: return@firstNotNullOfOrNull null
    val url = (json["browser_download_url"] as? JsonPrimitive)?.content ?: return@firstNotNullOfOrNull null
    if (url != officialApkUrl(tag, name)) return@firstNotNullOfOrNull null
    val size = (json["size"] as? JsonPrimitive)?.content?.toLongOrNull()?.takeIf { it in 1..1024L * 1024 * 1024 }
    val digest = (json["digest"] as? JsonPrimitive)?.content
        ?.takeIf { it.matches(Regex("sha256:[0-9a-fA-F]{64}")) }?.substringAfter(':')
    ReleaseApkAsset(url, name, size, digest)
}
