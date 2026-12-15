package org.agent567.android.ui.workspace

import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.graphics.pdf.PdfRenderer
import android.media.MediaPlayer
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.view.SurfaceHolder
import android.view.SurfaceView
import androidx.compose.foundation.Image
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ChevronLeft
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.ZoomIn
import androidx.compose.material.icons.filled.ZoomOut
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.withContext
import java.io.File
import kotlin.math.roundToInt

private const val MAX_PREVIEW_EDGE = 2048
private const val MAX_ZOOM = 5f

@Composable
internal fun WorkspaceImage(uri: Uri) {
    key(uri) { BitmapPreview(uri, pdf = false) }
}

@Composable
internal fun WorkspacePdf(uri: Uri) {
    key(uri) { BitmapPreview(uri, pdf = true) }
}

private data class PreviewPage(val image: ImageBitmap, val count: Int = 1)

private fun loadImage(resolver: ContentResolver, uri: Uri): Bitmap {
    if (Build.VERSION.SDK_INT >= 28) {
        val source = if (uri.scheme == ContentResolver.SCHEME_FILE) {
            ImageDecoder.createSource(File(requireNotNull(uri.path)))
        } else {
            ImageDecoder.createSource(resolver, uri)
        }
        return ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
            val size = info.size
            val scale = minOf(1.0, MAX_PREVIEW_EDGE.toDouble() / maxOf(size.width, size.height))
            decoder.setTargetSize(
                (size.width * scale).roundToInt().coerceAtLeast(1),
                (size.height * scale).roundToInt().coerceAtLeast(1),
            )
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        }
    }
    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, options) }
    require(options.outWidth > 0 && options.outHeight > 0)
    options.inJustDecodeBounds = false
    options.inSampleSize = 1
    val edge = maxOf(options.outWidth, options.outHeight)
    while (edge > MAX_PREVIEW_EDGE.toLong() * options.inSampleSize) options.inSampleSize *= 2
    return checkNotNull(resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, options) })
}

private fun loadPdfPage(resolver: ContentResolver, uri: Uri, index: Int): PreviewPage {
    checkNotNull(resolver.openFileDescriptor(uri, "r")).use { descriptor ->
        PdfRenderer(descriptor).use { document ->
            require(index in 0 until document.pageCount)
            document.openPage(index).use { page ->
                require(page.width > 0 && page.height > 0)
                val scale = MAX_PREVIEW_EDGE.toDouble() / maxOf(page.width, page.height)
                val bitmap = Bitmap.createBitmap(
                    (page.width * scale).roundToInt().coerceAtLeast(1),
                    (page.height * scale).roundToInt().coerceAtLeast(1),
                    Bitmap.Config.ARGB_8888,
                )
                bitmap.eraseColor(android.graphics.Color.WHITE)
                page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                return PreviewPage(bitmap.asImageBitmap(), document.pageCount)
            }
        }
    }
}

@Composable
private fun BitmapPreview(uri: Uri, pdf: Boolean) {
    val resolver = LocalContext.current.contentResolver
    var index by rememberSaveable { mutableIntStateOf(0) }
    var pageCount by remember { mutableIntStateOf(0) }
    var attempt by remember { mutableIntStateOf(0) }
    var page by remember(index, attempt) { mutableStateOf<PreviewPage?>(null) }
    var error by remember(index, attempt) { mutableStateOf<String?>(null) }
    LaunchedEffect(index, attempt) {
        val requested = index
        try {
            val loaded = withContext(Dispatchers.IO) {
                if (pdf) loadPdfPage(resolver, uri, requested)
                else PreviewPage(loadImage(resolver, uri).asImageBitmap())
            }
            pageCount = loaded.count
            page = loaded
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: OutOfMemoryError) {
            error = "内存不足，无法显示预览。"
        } catch (_: Exception) {
            error = if (pdf) "无法预览 PDF，请检查文件是否损坏或加密。" else "无法预览图片，请检查文件格式和读取权限。"
        }
    }
    val image = page?.image
    var viewport by remember { mutableStateOf(IntSize.Zero) }
    var zoom by remember(image, viewport) { mutableStateOf(1f) }
    var offset by remember(image, viewport) { mutableStateOf(Offset.Zero) }
    fun transform(factor: Float, pan: Offset = Offset.Zero, focus: Offset = Offset.Zero) {
        if (image == null || !factor.isFinite()) return
        if (!pan.x.isFinite() || !pan.y.isFinite() || !focus.x.isFinite() || !focus.y.isFinite()) return
        val next = (zoom * factor).coerceIn(1f, MAX_ZOOM)
        val fit = minOf(viewport.width.toFloat() / image.width, viewport.height.toFloat() / image.height)
        val limitX = ((image.width * fit * next - viewport.width) / 2).coerceAtLeast(0f)
        val limitY = ((image.height * fit * next - viewport.height) / 2).coerceAtLeast(0f)
        val moved = (offset - focus) * (next / zoom) + focus + pan
        offset = Offset(moved.x.coerceIn(-limitX, limitX), moved.y.coerceIn(-limitY, limitY))
        zoom = next
    }
    Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
        Box(
            Modifier.weight(1f).fillMaxWidth().clipToBounds().onSizeChanged { viewport = it },
            contentAlignment = Alignment.Center,
        ) {
            when {
                image != null -> Image(
                    bitmap = image,
                    contentDescription = if (pdf) "PDF 第 ${index + 1} 页" else "图片预览",
                    modifier = Modifier.fillMaxSize().pointerInput(image, viewport) {
                        detectTransformGestures { center, pan, factor, _ ->
                            transform(factor, pan, center - Offset(size.width / 2f, size.height / 2f))
                        }
                    }.graphicsLayer {
                        scaleX = zoom
                        scaleY = zoom
                        translationX = offset.x
                        translationY = offset.y
                    },
                )
                error != null -> PreviewError(error.orEmpty()) { attempt++ }
                else -> Text(if (pdf) "正在渲染第 ${index + 1} 页…" else "正在读取图片…")
            }
        }
        if (image != null) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = { transform(0.5f) }, enabled = zoom > 1f) {
                    Icon(Icons.Default.ZoomOut, "缩小")
                }
                TextButton(onClick = { transform(1f / zoom) }) { Text("${(zoom * 100).roundToInt()}%") }
                IconButton(onClick = { transform(2f) }, enabled = zoom < MAX_ZOOM) {
                    Icon(Icons.Default.ZoomIn, "放大")
                }
            }
        }
        if (pdf && pageCount > 0) {
            val ready = image != null || error != null
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = { index = (index - 1).coerceAtLeast(0) }, enabled = ready && index > 0) {
                    Icon(Icons.Default.ChevronLeft, "上一页")
                }
                Text("${index + 1} / $pageCount", style = MaterialTheme.typography.bodyMedium)
                IconButton(
                    onClick = { index = (index + 1).coerceAtMost(pageCount - 1) },
                    enabled = ready && index < pageCount - 1,
                ) {
                    Icon(Icons.Default.ChevronRight, "下一页")
                }
            }
        }
    }
}

@Composable
private fun PreviewError(message: String, retry: () -> Unit) {
    Column(Modifier.padding(16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(message, color = MaterialTheme.colorScheme.error)
        TextButton(onClick = retry) { Text("重试") }
    }
}

private data class Playback(
    val ready: Boolean = false,
    val playing: Boolean = false,
    val position: Int = 0,
    val duration: Int = 0,
    val aspect: Float = 16f / 9f,
    val failed: Boolean = false,
)

private class PreviewPlayer {
    val state = MutableStateFlow(Playback())
    @Volatile private var handler: Handler? = null
    private var player: MediaPlayer? = null
    @Volatile private var closed = false

    fun open(resolver: ContentResolver, uri: Uri, surface: SurfaceHolder?, position: Int) {
        try {
            // Do not wait for a looper or a document provider on the UI thread.
            object : HandlerThread("WorkspacePlayer") {
                override fun onLooperPrepared() {
                    handler = Handler(looper)
                    if (closed) quitSafely() else post { prepare(resolver, uri, surface, position) }
                }
            }.start()
        } catch (_: Exception) {
            fail()
        } catch (_: OutOfMemoryError) {
            fail()
        }
    }

    private fun prepare(resolver: ContentResolver, uri: Uri, surface: SurfaceHolder?, position: Int) {
        val media = MediaPlayer()
        player = media
        if (surface != null) media.setDisplay(surface)
        media.setOnErrorListener { _, _, _ ->
            fail()
            true
        }
        media.setOnVideoSizeChangedListener { _, width, height ->
            if (width > 0 && height > 0) state.value = state.value.copy(aspect = width.toFloat() / height)
        }
        media.setOnCompletionListener {
            state.value = state.value.copy(playing = false, position = state.value.duration)
        }
        media.setOnPreparedListener {
            post {
                val duration = media.duration.coerceAtLeast(0)
                val start = position.coerceIn(0, duration)
                if (start in 1 until duration) media.seekTo(start)
                state.value = state.value.copy(ready = true, duration = duration, position = start)
            }
        }
        checkNotNull(resolver.openAssetFileDescriptor(uri, "r")).use { media.setDataSource(it) }
        if (!closed) media.prepareAsync()
    }

    fun toggle() = post {
        val media = player ?: return@post
        val current = state.value
        if (!current.ready) return@post
        if (current.playing) {
            media.pause()
            state.value = current.copy(playing = false, position = media.currentPosition.coerceAtLeast(0))
        } else {
            if (current.duration > 0 && current.position >= current.duration) media.seekTo(0)
            media.start()
            state.value = current.copy(playing = true)
            updateProgress()
        }
    }

    fun seek(position: Int) = post {
        val target = position.coerceIn(0, state.value.duration)
        player?.seekTo(target)
        state.value = state.value.copy(position = target)
    }

    private val tick = Runnable { post { updateProgress() } }

    private fun updateProgress() {
        val media = player ?: return
        if (!state.value.playing) return
        state.value = state.value.copy(position = media.currentPosition.coerceAtLeast(0))
        handler?.removeCallbacks(tick)
        handler?.postDelayed(tick, 250)
    }

    private fun post(action: () -> Unit) {
        handler?.post task@{
            if (closed) return@task
            try {
                action()
            } catch (_: Exception) {
                fail()
            } catch (_: OutOfMemoryError) {
                fail()
            }
        }
    }

    private fun fail() {
        state.value = Playback(failed = true)
        close()
    }

    fun close() {
        if (closed) return
        closed = true
        val worker = handler ?: return
        worker.post {
            worker.removeCallbacksAndMessages(null)
            runCatching { player?.release() }
            player = null
            worker.looper.quitSafely()
        }
    }
}

// A SurfaceView can recreate its surface with the same holder between two frames.
private class VideoDisplay(val holder: SurfaceHolder)

@Composable
internal fun WorkspacePlayer(uri: Uri, audioOnly: Boolean) {
    key(uri, audioOnly) {
        val resolver = LocalContext.current.contentResolver
        val lifecycle = LocalLifecycleOwner.current.lifecycle
        var surface by remember { mutableStateOf<VideoDisplay?>(null) }
        var position by rememberSaveable { mutableIntStateOf(0) }
        var attempt by remember { mutableIntStateOf(0) }
        var session by remember { mutableStateOf<PreviewPlayer?>(null) }
        DisposableEffect(lifecycle, surface, attempt) {
            val display = surface?.holder
            fun release() {
                session?.let {
                    if (it.state.value.ready) position = it.state.value.position
                    it.close()
                }
                session = null
            }
            val observer = LifecycleEventObserver { _, event ->
                when (event) {
                    Lifecycle.Event.ON_RESUME -> if (audioOnly || display != null) {
                        session = PreviewPlayer().also { it.open(resolver, uri, display, position) }
                    }
                    Lifecycle.Event.ON_PAUSE, Lifecycle.Event.ON_DESTROY -> release()
                    else -> Unit
                }
            }
            lifecycle.addObserver(observer)
            onDispose {
                lifecycle.removeObserver(observer)
                release()
            }
        }
        val player = session
        val state = key(player) { player?.state?.collectAsState()?.value ?: Playback() }
        Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
            Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                if (!audioOnly) {
                    AndroidView(
                        modifier = Modifier.aspectRatio(state.aspect),
                        factory = { context ->
                            SurfaceView(context).apply {
                                holder.addCallback(object : SurfaceHolder.Callback {
                                    override fun surfaceCreated(holder: SurfaceHolder) { surface = VideoDisplay(holder) }
                                    override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) = Unit
                                    override fun surfaceDestroyed(holder: SurfaceHolder) {
                                        if (surface?.holder === holder) {
                                            session?.close()
                                            surface = null
                                        }
                                    }
                                })
                            }
                        },
                    )
                }
                if (!state.ready) {
                    Surface {
                        val kind = if (audioOnly) "音频" else "视频"
                        if (state.failed) {
                            PreviewError("无法播放$kind，请检查文件格式和读取权限。") { attempt++ }
                        } else {
                            Text("正在读取$kind…", Modifier.padding(16.dp))
                        }
                    }
                } else if (audioOnly) {
                    Text("音频预览", style = MaterialTheme.typography.titleMedium)
                }
            }
            if (state.ready && player != null) PlaybackControls(player, state)
        }
    }
}

@Composable
private fun PlaybackControls(player: PreviewPlayer, state: Playback) {
    var seeking by remember(player) { mutableStateOf<Float?>(null) }
    val position = seeking ?: state.position.toFloat()
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = player::toggle) { Text(if (state.playing) "暂停" else "播放") }
            val duration = if (state.duration > 0) playbackTime(state.duration) else "--:--"
            Text("${playbackTime(position.toInt())} / $duration", style = MaterialTheme.typography.bodyMedium)
        }
        if (state.duration > 0) {
            Slider(
                value = position.coerceIn(0f, state.duration.toFloat()),
                valueRange = 0f..state.duration.toFloat(),
                onValueChange = { seeking = it },
                onValueChangeFinished = {
                    seeking?.let { player.seek(it.toInt()) }
                    seeking = null
                },
                modifier = Modifier.fillMaxWidth().semantics { contentDescription = "播放进度" },
            )
        }
    }
}

private fun playbackTime(millis: Int): String {
    val seconds = millis / 1000
    return "${seconds / 60}:${(seconds % 60).toString().padStart(2, '0')}"
}
