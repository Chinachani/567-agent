package org.agent567.android.ui.updates

import io.ktor.client.HttpClient
import io.ktor.client.engine.okhttp.OkHttp
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.net.URL
import java.security.MessageDigest
import java.util.Collections
import java.util.concurrent.atomic.AtomicLong
import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.firstOrNull
import kotlinx.coroutines.flow.mapNotNull
import org.agent567.android.core.updates.apkMirrorPrefixes
import org.agent567.android.core.updates.officialApkUrl
import kotlinx.coroutines.withContext
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

internal data class ApkDownloadSpec(
    val url: String,
    val version: String,
    val fileName: String,
    val expectedBytes: Long,
    val sha256: String,
)

internal data class ApkDownloadProgress(val downloadedBytes: Long, val totalBytes: Long)

/** Bounded HTTP ranges over the shared open-source OkHttp transport, with per-range files so an interrupted run can resume safely. */
internal class ResumableApkDownloader(
    private val downloadDirectory: File,
    private val parallelism: Int = 4,
    private val client: OkHttpClient = downloadClient,
) {
    private val connections = Collections.synchronizedSet(mutableSetOf<Call>())
    @Volatile private var cancelled = false

    suspend fun download(
        spec: ApkDownloadSpec,
        source: String? = null,
        customPrefix: String? = null,
        onProgress: (ApkDownloadProgress) -> Unit,
    ): File = downloadLock.withLock {
        withContext(Dispatchers.IO) {
            validate(spec)
            cancelled = false
            downloadDirectory.mkdirs()
            val output = File(downloadDirectory, spec.fileName)
            if (output.isFile && output.length() == spec.expectedBytes && matchesDigest(output, spec.sha256)) {
                currentCoroutineContext().ensureActive()
                checkNotCancelled()
                onProgress(ApkDownloadProgress(output.length(), spec.expectedBytes))
                return@withContext output
            }

            // Older records stored a proxy URL. Only recover the exact official asset from it.
            val official = officialApkUrl(spec.version, spec.fileName)
            val legacyMirror = official != null && spec.url.endsWith("/$official")
            if (source == null && !legacyMirror) return@withContext downloadOnce(spec, onProgress)
            require(official != null && (spec.url == official || legacyMirror))
            val direct = spec.copy(url = official)
            val mirrored = if (source == null) {
                tryMirror(spec, onProgress)
            } else {
                HttpClient(OkHttp) {
                    followRedirects = false
                    engine { preconfigured = client }
                }.use { probeClient ->
                    apkMirrorPrefixes(probeClient, source, customPrefix, official, spec.expectedBytes)
                        .mapNotNull { prefix -> tryMirror(direct.copy(url = prefix + official), onProgress) }
                        .firstOrNull()
                }
            }
            mirrored ?: downloadOnce(direct, onProgress)
        }
    }

    private suspend fun tryMirror(spec: ApkDownloadSpec, onProgress: (ApkDownloadProgress) -> Unit): File? = try {
        downloadOnce(spec, onProgress)
    } catch (_: IOException) {
        currentCoroutineContext().ensureActive()
        checkNotCancelled()
        null
    }

    private suspend fun downloadOnce(spec: ApkDownloadSpec, onProgress: (ApkDownloadProgress) -> Unit): File {
        val official = officialApkUrl(spec.version, spec.fileName)
        val pinned = if (official != null && spec.url.endsWith("/$official")) spec.copy(url = official) else spec
        val workDirectory = File(downloadDirectory, workKey(pinned))
        if (pinned != spec && !workDirectory.exists()) {
            val previous = File(downloadDirectory, workKey(spec))
            if (previous.isDirectory) previous.renameTo(workDirectory)
        }
        val output = File(downloadDirectory, spec.fileName)

        val downloaded = AtomicLong(partFiles(workDirectory).sumOf { it.length() })
        // Read the shared counter under one callback lock so workers cannot send stale progress.
        val progressLock = Any()
        var lastReported = -1L
        var lastReportAt = 0L
        val report: (ApkDownloadProgress) -> Unit = {
            synchronized(progressLock) {
                val count = downloaded.get().coerceIn(0, spec.expectedBytes)
                val now = System.nanoTime()
                if (count == spec.expectedBytes || count < lastReported || count - lastReported >= 256 * 1024 || now - lastReportAt >= 200_000_000) {
                    lastReported = count
                    lastReportAt = now
                    onProgress(ApkDownloadProgress(count, spec.expectedBytes))
                }
            }
        }
        report(ApkDownloadProgress(downloaded.get(), spec.expectedBytes))
        try {
            val supportsRanges = probe(spec)
            workDirectory.mkdirs()
            if (supportsRanges && spec.expectedBytes >= MIN_PARALLEL_BYTES && parallelism > 1) {
                File(workDirectory, "single.part").delete()
                downloaded.set(partFiles(workDirectory).sumOf { it.length() })
                try {
                    downloadRanges(spec, workDirectory, downloaded, report)
                } catch (_: RangeUnsupportedException) {
                    partFiles(workDirectory).forEach(File::delete)
                    downloaded.set(0)
                    report(ApkDownloadProgress(0, spec.expectedBytes))
                    downloadSingle(spec, workDirectory, downloaded, report)
                }
            } else {
                partFiles(workDirectory).filter { it.name.startsWith("range-") }.forEach(File::delete)
                downloaded.set(File(workDirectory, "single.part").length())
                downloadSingle(spec, workDirectory, downloaded, report)
            }
            currentCoroutineContext().ensureActive()
            val staging = File(workDirectory, "assembled.apk")
            staging.delete()
            assemble(workDirectory, staging)
            if (staging.length() != spec.expectedBytes || !matchesDigest(staging, spec.sha256)) {
                staging.delete()
                workDirectory.deleteRecursively()
                throw IOException("The downloaded package did not pass integrity verification")
            }
            currentCoroutineContext().ensureActive()
            checkNotCancelled()
            // Both paths are on the same private filesystem. Keep any previous APK if rename fails.
            if (!staging.renameTo(output)) throw IOException("Unable to finalize the downloaded update package")
            workDirectory.deleteRecursively()
            report(ApkDownloadProgress(spec.expectedBytes, spec.expectedBytes))
            return output
        } finally {
            disconnectAll()
        }
    }

    fun verifyFile(spec: ApkDownloadSpec, file: File) {
        validate(spec)
        require(file.isFile && file.length() == spec.expectedBytes && matchesDigest(file, spec.sha256)) {
            "The downloaded package did not pass integrity verification"
        }
    }

    fun cancel() {
        cancelled = true
        disconnectAll()
    }

    private suspend fun downloadRanges(
        spec: ApkDownloadSpec,
        workDirectory: File,
        downloaded: AtomicLong,
        onProgress: (ApkDownloadProgress) -> Unit,
    ) = coroutineScope {
        // Older versions stored two ranges without a plan. Keep those offsets when resuming.
        val plan = File(workDirectory, "range-count")
        val previous = plan.takeIf { it.isFile }?.readText()?.toIntOrNull()?.takeIf { it in 2..4 }
        val legacy = previous == null && partFiles(workDirectory).any { it.name in setOf("range-0.part", "range-1.part") }
        val workerCount = previous ?: if (legacy) 2 else parallelism.coerceIn(2, 4)
        if (previous == null) {
            val temporary = File(workDirectory, "range-count.tmp")
            temporary.writeText(workerCount.toString())
            if (plan.exists()) plan.delete()
            if (!temporary.renameTo(plan)) throw IOException("Unable to save the download plan")
        }
        val ranges = (0 until workerCount).map { index ->
            val start = spec.expectedBytes * index / workerCount
            val endExclusive = spec.expectedBytes * (index + 1) / workerCount
            Triple(index, start, endExclusive)
        }
        ranges.map { (index, start, endExclusive) ->
            async(Dispatchers.IO) {
                downloadRangePart(spec, File(workDirectory, "range-$index.part"), start, endExclusive, downloaded, onProgress)
            }
        }.awaitAll()
    }

    private suspend fun downloadRangePart(
        spec: ApkDownloadSpec,
        part: File,
        rangeStart: Long,
        rangeEndExclusive: Long,
        downloaded: AtomicLong,
        onProgress: (ApkDownloadProgress) -> Unit,
    ) {
        val length = rangeEndExclusive - rangeStart
        if (part.length() > length) {
            downloaded.addAndGet(-part.length())
            part.delete()
        }
        var attempt = 0
        while (part.length() < length) {
            currentCoroutineContext().ensureActive()
            checkNotCancelled()
            attempt += 1
            try {
                val start = rangeStart + part.length()
                val end = minOf(rangeEndExclusive, start + MAX_RANGE_BYTES) - 1
                val connection = open(spec.url, start, end)
                try {
                    if (connection.response.code == 200) throw RangeUnsupportedException()
                    if (connection.response.code != 206) throw IOException("The update server rejected the byte range")
                    val contentRange = parseContentRange(connection.response.header("Content-Range"))
                        ?: throw IOException("The update server returned an invalid byte range")
                    if (contentRange.start != start || contentRange.total != spec.expectedBytes || contentRange.end != end) {
                        throw IOException("The update server returned a mismatched byte range")
                    }
                    BufferedInputStream((connection.response.body?.byteStream() ?: throw IOException("Empty update response"))).use { input ->
                        BufferedOutputStream(FileOutputStream(part, true)).use { output ->
                            val buffer = ByteArray(BUFFER_SIZE)
                            var written = 0L
                            val responseLength = contentRange.end - contentRange.start + 1
                            while (true) {
                                currentCoroutineContext().ensureActive()
                                checkNotCancelled()
                                val read = input.read(buffer)
                                if (read < 0) break
                                written += read
                                if (written > responseLength) throw IOException("The update server exceeded the requested byte range")
                                output.write(buffer, 0, read)
                                onProgress(ApkDownloadProgress(downloaded.addAndGet(read.toLong()), spec.expectedBytes))
                            }
                            if (written != responseLength) throw IOException("The update server ended a byte range early")
                            attempt = 0
                        }
                    }
                } finally {
                    release(connection)
                }
            } catch (error: CancellationException) {
                throw error
            } catch (error: SourceRejectedException) {
                disconnectAll()
                throw error
            } catch (error: Exception) {
                if (attempt >= MAX_ATTEMPTS) { disconnectAll(); throw error }
                delay(RETRY_DELAYS_MS[attempt - 1])
            }
        }
    }

    private suspend fun downloadSingle(
        spec: ApkDownloadSpec,
        workDirectory: File,
        downloaded: AtomicLong,
        onProgress: (ApkDownloadProgress) -> Unit,
    ) {
        val part = File(workDirectory, "single.part")
        if (part.length() > spec.expectedBytes) part.delete()
        downloaded.set(part.length())
        var attempt = 0
        while (part.length() < spec.expectedBytes) {
            currentCoroutineContext().ensureActive()
            checkNotCancelled()
            attempt += 1
            try {
                val offset = part.length()
                val connection = open(spec.url, if (offset > 0) offset else null, null)
                try {
                    val status = connection.response.code
                    if (status == 206) {
                        val contentRange = parseContentRange(connection.response.header("Content-Range"))
                            ?: throw IOException("The update server returned an invalid byte range")
                        if (contentRange.start != offset || contentRange.total != spec.expectedBytes) {
                            throw IOException("The update server returned a mismatched byte range")
                        }
                    } else if (status == 200) {
                        if (offset > 0) {
                            part.delete()
                            downloaded.addAndGet(-offset)
                        }
                    } else {
                        throw IOException("The update server rejected the package download")
                    }
                    val append = status == 206 && offset > 0
                    if (status == 206 && offset == 0L) part.delete()
                    BufferedInputStream((connection.response.body?.byteStream() ?: throw IOException("Empty update response"))).use { input ->
                        BufferedOutputStream(FileOutputStream(part, append)).use { output ->
                            val buffer = ByteArray(BUFFER_SIZE)
                            var savedBytes = if (append) offset else 0L
                            while (true) {
                                currentCoroutineContext().ensureActive()
                                checkNotCancelled()
                                val read = input.read(buffer)
                                if (read < 0) break
                                savedBytes += read
                                if (savedBytes > spec.expectedBytes) throw IOException("The update server sent an oversized package")
                                output.write(buffer, 0, read)
                                onProgress(ApkDownloadProgress(downloaded.addAndGet(read.toLong()), spec.expectedBytes))
                            }
                            if (savedBytes != spec.expectedBytes) throw IOException("The update server ended the package early")
                        }
                    }
                } finally {
                    release(connection)
                }
            } catch (error: CancellationException) {
                disconnectAll()
                throw error
            } catch (error: SourceRejectedException) {
                throw error
            } catch (error: Exception) {
                if (attempt >= MAX_ATTEMPTS) { disconnectAll(); throw error }
                delay(RETRY_DELAYS_MS[attempt - 1])
            }
        }
    }

    private fun probe(spec: ApkDownloadSpec): Boolean {
        val connection = open(spec.url, 0, 0)
        return try {
            if (connection.response.code == 200) return false
            if (connection.response.code != 206) throw IOException("The update server rejected the probe")
            val range = parseContentRange(connection.response.header("Content-Range"))
            if (range != ContentRange(0, 0, spec.expectedBytes)) throw IOException("Unexpected APK probe range")
            true
        } finally {
            release(connection)
        }
    }

    private data class TransferResponse(val call: Call, val response: Response)

    private fun open(url: String, start: Long?, end: Long?): TransferResponse {
        var current = URL(url)
        for (redirectCount in 0..MAX_REDIRECTS) {
            requireSafeHttps(current)
            checkNotCancelled()
            val request = Request.Builder().url(current.toString()).header("Accept-Encoding", "identity")
            if (start != null) request.header("Range", "bytes=$start-${end ?: ""}")
            val call = client.newCall(request.build())
            connections.add(call)
            if (cancelled) { call.cancel(); connections.remove(call); checkNotCancelled() }
            val connection = try { TransferResponse(call, call.execute()) } catch (error: Exception) {
                connections.remove(call)
                throw error
            }
            if (connection.response.code == 429 || connection.response.code == 403) {
                release(connection)
                throw SourceRejectedException()
            }
            if (connection.response.code in REDIRECT_CODES) {
                val location = connection.response.header("Location")
                release(connection)
                if (redirectCount >= MAX_REDIRECTS || location.isNullOrBlank()) throw IOException("The update server redirected too many times")
                current = URL(current, location)
                continue
            }
            return connection
        }
        throw IOException("The update server redirected too many times")
    }

    private fun requireSafeHttps(url: URL) {
        if (url.protocol != "https" || url.userInfo != null || url.host.isBlank()) {
            throw IOException("The update source must use HTTPS")
        }
    }

    private fun release(connection: TransferResponse) {
        connection.response.close()
        connections.remove(connection.call)
    }

    private fun disconnectAll() {
        synchronized(connections) { connections.toList() }.forEach { it.cancel() }
    }

    private fun checkNotCancelled() {
        if (cancelled) throw CancellationException("Update download paused")
    }

    private fun assemble(directory: File, output: File) {
        val ranges = partFiles(directory).filter { it.name.startsWith("range-") }.sortedBy { it.name }
        val parts = if (ranges.isNotEmpty()) ranges else listOf(File(directory, "single.part"))
        BufferedOutputStream(FileOutputStream(output)).use { destination ->
            for (part in parts) {
                if (!part.isFile) throw IOException("An update download segment is missing")
                BufferedInputStream(FileInputStream(part)).use { input ->
                    val buffer = ByteArray(BUFFER_SIZE)
                    while (true) {
                        checkNotCancelled()
                        val count = input.read(buffer)
                        if (count < 0) break
                        destination.write(buffer, 0, count)
                    }
                }
            }
        }
    }

    private fun partFiles(directory: File): List<File> =
        directory.listFiles()?.filter { it.isFile && it.name.endsWith(".part") }.orEmpty()

    private fun validate(spec: ApkDownloadSpec) {
        requireSafeHttps(URL(spec.url))
        require(spec.expectedBytes in 1..1024L * 1024 * 1024) { "The release did not include a valid package size" }
        require(spec.sha256.matches(Regex("[0-9a-fA-F]{64}"))) { "The release did not include a valid SHA-256 digest" }
        require(spec.fileName.matches(Regex("[A-Za-z0-9._-]{1,120}\\.apk", RegexOption.IGNORE_CASE))) { "Invalid APK file name" }
        require(spec.version.isNotBlank() && spec.version.length <= 64)
    }

    private fun workKey(spec: ApkDownloadSpec): String =
        sha256("${spec.version}\n${spec.url}\n${spec.sha256}")

    private fun matchesDigest(file: File, expected: String): Boolean {
        val digest = MessageDigest.getInstance("SHA-256")
        FileInputStream(file).use { input ->
            val buffer = ByteArray(BUFFER_SIZE)
            while (true) {
                checkNotCancelled()
                val count = input.read(buffer)
                if (count < 0) break
                digest.update(buffer, 0, count)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }.equals(expected, ignoreCase = true)
    }

    private fun sha256(value: String): String =
        MessageDigest.getInstance("SHA-256").digest(value.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }

    private data class ContentRange(val start: Long, val end: Long, val total: Long)

    private fun parseContentRange(value: String?): ContentRange? {
        val match = CONTENT_RANGE.matchEntire(value.orEmpty()) ?: return null
        val result = ContentRange(match.groupValues[1].toLongOrNull() ?: return null,
            match.groupValues[2].toLongOrNull() ?: return null,
            match.groupValues[3].toLongOrNull() ?: return null)
        return result.takeIf { it.start >= 0 && it.end >= it.start && it.total > it.end }
    }

    private open class SourceRejectedException : IOException()
    private class RangeUnsupportedException : SourceRejectedException()

    private companion object {
        val downloadLock = Mutex()
        // Reuse connections/TLS and platform proxy support across retries and ranges.
        val downloadClient = OkHttpClient.Builder()
            .followRedirects(false).followSslRedirects(false)
            .connectTimeout(CONNECT_TIMEOUT_MS.toLong(), TimeUnit.MILLISECONDS)
            .readTimeout(READ_TIMEOUT_MS.toLong(), TimeUnit.MILLISECONDS)
            .retryOnConnectionFailure(true).build()
        const val BUFFER_SIZE = 64 * 1024
        const val MIN_PARALLEL_BYTES = 2L * 1024 * 1024
        const val MAX_RANGE_BYTES = 4L * 1024 * 1024
        const val CONNECT_TIMEOUT_MS = 20_000
        const val READ_TIMEOUT_MS = 30_000
        const val MAX_REDIRECTS = 8
        const val MAX_ATTEMPTS = 3
        val RETRY_DELAYS_MS = longArrayOf(500, 1500)
        val REDIRECT_CODES = setOf(301, 302, 303, 307, 308)
        val CONTENT_RANGE = Regex("bytes (\\d+)-(\\d+)/(\\d+)", RegexOption.IGNORE_CASE)
    }
}
