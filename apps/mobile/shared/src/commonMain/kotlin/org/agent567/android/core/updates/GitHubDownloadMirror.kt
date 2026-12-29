package org.agent567.android.core.updates

import io.ktor.client.HttpClient
import io.ktor.client.request.header
import io.ktor.client.request.prepareGet
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.Url
import io.ktor.http.isSuccess
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.buffer
import kotlinx.coroutines.flow.channelFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.take
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withTimeoutOrNull
import org.agent567.android.app.AppPreferences
import org.agent567.android.app.normalizeGitHubDownloadPrefix
import org.agent567.android.core.net.readBounded

private val mirrorEntry = Regex("""<span\b[^>]*>\s*(https://(?:[a-z0-9-]+\.)+[a-z]{2,}/?)\s*</span>""", RegexOption.IGNORE_CASE)
private val excludedHosts = Regex("""(^|\.)(moretools\.app|github\.com|githubusercontent\.com|localhost|local|internal)$""")
private val builtInPrefixes = listOf(
    "https://github.cnxiaobai.com/",
    "https://ghproxy.monkeyray.net/",
    "https://ghproxy.net/",
)

internal fun moreToolsMirrorPrefixes(html: String): List<String> = mirrorEntry.findAll(html)
    .mapNotNull { normalizeGitHubDownloadPrefix(it.groupValues[1]) }
    .filterNot { excludedHosts.containsMatchIn(Url(it).host.lowercase()) }
    .distinct().take(24).toList()

internal fun matchesApkHeader(range: String?, header: String, size: Long): Boolean =
    range == "bytes 0-3/$size" && header == "PK\u0003\u0004"

internal fun apkMirrorPrefixes(
    client: HttpClient,
    source: String,
    customPrefix: String?,
    assetUrl: String,
    size: Long,
): Flow<String> = when (source) {
    AppPreferences.DOWNLOAD_SOURCE_AUTO -> discoverProxyPrefixes(client, assetUrl, size)
    AppPreferences.DOWNLOAD_SOURCE_GH_PROXY -> flowOf("https://gh-proxy.com/")
    AppPreferences.DOWNLOAD_SOURCE_CUSTOM -> normalizeGitHubDownloadPrefix(customPrefix)?.let { flowOf(it) } ?: emptyFlow()
    else -> emptyFlow()
}

/** Emit usable mirrors immediately. The discovery deadline must never cancel an APK transfer. */
private fun discoverProxyPrefixes(client: HttpClient, assetUrl: String, size: Long): Flow<String> = channelFlow<String> {
    val slots = Semaphore(4)
    withTimeoutOrNull(8_000L) {
        fun probe(prefix: String) = launch {
            slots.withPermit {
                val valid = bestEffort {
                    client.prepareGet("$prefix$assetUrl") {
                        header(HttpHeaders.Range, "bytes=0-3")
                        header(HttpHeaders.AcceptEncoding, "identity")
                    }.execute { response ->
                        response.status == HttpStatusCode.PartialContent &&
                            matchesApkHeader(response.headers[HttpHeaders.ContentRange], response.readBounded(4), size)
                    }
                }
                if (valid == true) send(prefix)
            }
        }
        builtInPrefixes.forEach { probe(it) }
        val page = bestEffort {
            client.prepareGet("https://www.moretools.app/zh-CN/github-proxy").execute { response ->
                check(response.status.isSuccess())
                response.readBounded(1024 * 1024)
            }
        }
        if (page != null) (moreToolsMirrorPrefixes(page) - builtInPrefixes).forEach { probe(it) }
    }
}.take(3).buffer(3)

private suspend fun <T> bestEffort(block: suspend () -> T): T? = try {
    withTimeoutOrNull(5_500L) { block() }
} catch (cancelled: CancellationException) {
    throw cancelled
} catch (_: Exception) {
    null
}
