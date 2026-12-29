package org.agent567.android.ui.updates

import com.russhwolf.settings.MapSettings
import io.ktor.client.HttpClient
import io.ktor.client.engine.okhttp.OkHttp
import java.io.IOException
import java.nio.file.Files
import java.security.MessageDigest
import java.util.concurrent.ConcurrentLinkedQueue
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.agent567.android.app.AppPreferences
import org.agent567.android.core.Agent567Config
import org.agent567.android.core.api.Agent567Api
import org.agent567.android.core.auth.InMemoryTokenStore
import org.agent567.android.core.net.TokenRefresher
import org.agent567.android.core.updates.RELEASE_BASE
import kotlin.test.*

class ApkUpdateSourceHostTest {
    private val name = "567-agent-9.0.0.apk"
    private val official = "$RELEASE_BASE/download/v9.0.0/$name"
    private val bytes = "PK\u0003\u0004fixture".encodeToByteArray()
    private val digest = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
    private val spec = ApkDownloadSpec(official, "v9.0.0", name, bytes.size.toLong(), digest)
    private val requests = ConcurrentLinkedQueue<Request>()

    private fun Request.response(status: Int, data: ByteArray, range: String? = null): Response =
        Response.Builder().request(this).protocol(Protocol.HTTP_1_1).code(status).message("fixture")
            .apply { if (range != null) header("Content-Range", range) }
            .body(data.toResponseBody()).build()

    @Test fun automaticCheckReadsOnlyOfficialMetadataBeforeTheUserChoosesToDownload() = runBlocking {
        val release = """{"tag_name":"v9.0.0","assets":[{"name":"$name","browser_download_url":"$official",
            "size":${bytes.size},"digest":"sha256:$digest"}]}"""
        val settings = AppPreferences(MapSettings())
        val tokens = InMemoryTokenStore()
        val refresher = TokenRefresher(tokens, { error("Unexpected login") }, null)
        HttpClient(OkHttp) {
            engine {
                addInterceptor { chain ->
                    val request = chain.request()
                    requests.add(request)
                    request.response(200, release.encodeToByteArray())
                }
            }
        }.use { client ->
            val api = Agent567Api(client, client, Agent567Config("https://example.org"), tokens, refresher, settings)
            val controller = AppUpdateController(settings, api::checkAppUpdate)
            val update = assertNotNull(controller.check(true))
            assertTrue(controller.state.value.prompt)
            val asset = assertNotNull(update.releasePackage())
            assertEquals(official, asset.url)
            assertEquals(digest, asset.sha256)
            assertEquals(bytes.size.toLong(), asset.size)
            assertEquals("https://api.github.com/repos/Chinachani/567-agent/releases/latest", requests.single().url.toString())
            assertNull(requests.single().header("Authorization"))
        }
    }

    private suspend fun download(
        source: String,
        custom: String? = null,
        saved: ApkDownloadSpec = spec,
        probe: (Request) -> Response = { error("Unexpected auto discovery") },
        corruptFirst: Boolean = false,
    ): List<String> {
        requests.clear()
        val transfers = mutableListOf<String>()
        val directory = Files.createTempDirectory("apk-source-test").toFile()
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            requests.add(request)
            when (request.header("Range")) {
                "bytes=0-3" -> probe(request)
                "bytes=0-0" -> request.response(206, bytes.copyOf(1), "bytes 0-0/${bytes.size}")
                else -> if (request.url.host == "www.moretools.app") {
                    probe(request)
                } else {
                    transfers.add(request.url.host)
                    request.response(200, if (corruptFirst && transfers.size == 1) ByteArray(bytes.size) else bytes)
                }
            }
        }.build()
        try {
            val downloader = ResumableApkDownloader(directory, client = client)
            val file = downloader.download(saved, source, custom) {}
            assertContentEquals(bytes, file.readBytes())
            assertTrue(requests.all { it.header("Cookie") == null && it.header("Authorization") == null })
            assertTrue(requests.filter { it.url.host != "www.moretools.app" }.all { it.url.toString().endsWith(official) })
            requests.clear()
            downloader.download(saved, "auto") {}
            assertTrue(requests.isEmpty(), "A verified APK needs no new probes or transfer")
            return transfers
        } finally {
            client.dispatcher.executorService.shutdown()
            client.connectionPool.evictAll()
            directory.deleteRecursively()
        }
    }

    @Test fun builtInSourcesWorkWithoutTheDirectoryAndReplaceACorruptTransfer() = runBlocking {
        val fast = setOf("github.cnxiaobai.com", "ghproxy.monkeyray.net")
        val transfers = download("auto", corruptFirst = true, probe = { request ->
            if (request.url.host !in fast) throw IOException("unavailable")
            request.response(206, bytes.copyOf(4), "bytes 0-3/${bytes.size}")
        })
        assertEquals(fast, transfers.toSet())
    }

    @Test fun moreToolsSupplementsFailedProbesAndInvalidResponsesFallBackToTheOriginalAsset() = runBlocking {
        for (valid in listOf(true, false)) {
            val transfers = download("auto", probe = { request ->
                when (request.url.host) {
                    "www.moretools.app" -> request.response(200, "<span>https://extra.example/</span>".encodeToByteArray())
                    "extra.example" -> request.response(206, bytes.copyOf(4), if (valid) "bytes 0-3/${bytes.size}" else "bytes 0-3/5000")
                    "ghproxy.net" -> request.response(429, byteArrayOf())
                    else -> request.response(200, "<html>".encodeToByteArray())
                }
            })
            assertEquals(listOf(if (valid) "extra.example" else "github.com"), transfers)
        }
    }

    @Test fun manualChoiceAtResumeOverridesALegacyMirrorWithoutAutomaticProbes() = runBlocking {
        val old = spec.copy(url = "https://previous.example/$official")
        assertEquals(listOf("github.com"), download("github", saved = old))
        assertEquals(listOf("gh-proxy.com"), download("gh-proxy", saved = old))
        assertEquals(listOf("custom.example"), download("custom", "https://custom.example/files/", old))
        assertEquals(listOf("github.com"), download("custom", "http://unsafe.example/", old))
    }

    @Test fun resumesVerifiedReleaseAcrossSourcesWithBoundedRequestsAfterRateLimiting() = runBlocking {
        val content = ByteArray(18 * 1024 * 1024) { (it % 251).toByte() }
        val sha = MessageDigest.getInstance("SHA-256").digest(content).joinToString("") { "%02x".format(it) }
        val directory = Files.createTempDirectory("apk-handoff").toFile()
        val limit = 4 * 1024 * 1024
        val downloads = ConcurrentLinkedQueue<Request>()
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            val (start, end) = requireNotNull(req.header("Range")).removePrefix("bytes=").split('-').map(String::toInt)
            check(end - start + 1 <= limit)
            if (end > 0) downloads.add(req)
            if (req.url.host == "gh-proxy.com" && start == limit) {
                req.response(429, byteArrayOf())
            } else {
                req.response(206, content.copyOfRange(start, end + 1), "bytes $start-$end/${content.size}")
            }
        }.build()
        try {
            val downloader = ResumableApkDownloader(directory, client = client)
            val file = downloader.download(spec.copy(expectedBytes = content.size.toLong(), sha256 = sha), "gh-proxy") {}
            assertContentEquals(content, file.readBytes())
            assertEquals(1, downloads.count { it.header("Range")?.startsWith("bytes=0-") == true })
            assertTrue(downloads.any { it.url.host == "github.com" && it.header("Range")?.startsWith("bytes=$limit-") == true })
        } finally {
            client.dispatcher.executorService.shutdown()
            client.connectionPool.evictAll()
            directory.deleteRecursively()
        }
    }
}
