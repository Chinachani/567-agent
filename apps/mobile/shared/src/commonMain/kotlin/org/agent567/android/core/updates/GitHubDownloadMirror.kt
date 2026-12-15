package org.agent567.android.core.updates

import io.ktor.client.HttpClient
import io.ktor.client.request.header
import io.ktor.client.request.prepareGet
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.Url
import io.ktor.http.isSuccess
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.withTimeoutOrNull
import org.agent567.android.app.normalizeGitHubDownloadPrefix
import org.agent567.android.core.net.readBounded

private val mirrorEntry = Regex("""<span\b[^>]*>\s*(https://(?:[a-z0-9-]+\.)+[a-z]{2,}/?)\s*</span>""", RegexOption.IGNORE_CASE)
private val excludedHosts = Regex("""(^|\.)(moretools\.app|github\.com|githubusercontent\.com|localhost|local|internal)$""")

internal fun moreToolsMirrorPrefixes(html: String): List<String> = mirrorEntry.findAll(html)
    .mapNotNull { normalizeGitHubDownloadPrefix(it.groupValues[1]) }
    .filterNot { excludedHosts.containsMatchIn(Url(it).host.lowercase()) }
    .distinct().take(12).toList()

internal fun matchesApkHeader(range: String?, header: String, size: Long): Boolean =
    range == "bytes 0-3/$size" && header == "PK\u0003\u0004"

/** Check real APK bytes. A successful HEAD may be an HTML challenge or a landing page. */
internal suspend fun discoverMoreToolsProxyPrefix(client: HttpClient, assetUrl: String, size: Long): String? =
    withTimeoutOrNull(8_000L) {
        val page = try {
            client.prepareGet("https://www.moretools.app/zh-CN/github-proxy").execute { response ->
                check(response.status.isSuccess())
                response.readBounded(1024 * 1024)
            }
        } catch (error: Exception) {
            if (error is CancellationException) throw error
            return@withTimeoutOrNull null
        }
        for (prefix in moreToolsMirrorPrefixes(page)) {
            val valid = try {
                withTimeoutOrNull(3_500L) {
                    client.prepareGet("$prefix$assetUrl") {
                        header(HttpHeaders.Range, "bytes=0-3")
                        header(HttpHeaders.AcceptEncoding, "identity")
                    }.execute { probe ->
                        probe.status == HttpStatusCode.PartialContent &&
                            matchesApkHeader(probe.headers[HttpHeaders.ContentRange], probe.readBounded(4), size)
                    }
                }
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                false
            }
            if (valid == true) return@withTimeoutOrNull prefix
        }
        null
    }
