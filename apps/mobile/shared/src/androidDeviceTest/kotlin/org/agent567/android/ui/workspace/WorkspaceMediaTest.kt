package org.agent567.android.ui.workspace

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfDocument
import android.media.MediaCodec
import android.media.MediaFormat
import android.media.MediaMuxer
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.view.PixelCopy
import android.view.SurfaceView
import android.view.ViewGroup
import androidx.activity.ComponentActivity
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.click
import androidx.compose.ui.test.isDisplayed
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.core.view.descendants
import androidx.lifecycle.Lifecycle
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.agent567.android.app.ThemeMode
import org.agent567.android.ui.theme.Agent567Theme
import org.junit.After
import org.junit.Rule
import org.junit.runner.RunWith
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs
import kotlin.test.Test
import kotlin.test.assertTrue

@RunWith(AndroidJUnit4::class)
class WorkspaceMediaTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    private val directory by lazy {
        File(rule.activity.cacheDir, "workspace-media-${UUID.randomUUID()}").apply { mkdirs() }
    }

    @After
    fun removeMedia() {
        directory.deleteRecursively()
    }

    @Test
    fun largeImageRendersWithBoundedZoomAndChangingUriClearsTheOldPreview() {
        val file = File(directory, "wide.png")
        val source = Bitmap.createBitmap(4096, 256, Bitmap.Config.ARGB_8888)
        source.eraseColor(Color.BLUE)
        file.outputStream().use { assertTrue(source.compress(Bitmap.CompressFormat.PNG, 100, it)) }
        source.recycle()
        val uri = mutableStateOf(Uri.fromFile(file))
        rule.setContent { Agent567Theme(ThemeMode.Light) { WorkspaceImage(uri.value) } }
        assertRendered("图片预览", Color.BLUE)
        rule.onNodeWithContentDescription("缩小").assertIsNotEnabled()
        repeat(3) { rule.onNodeWithContentDescription("放大").performClick() }
        rule.onNodeWithContentDescription("放大").assertIsNotEnabled()
        rule.onNodeWithText("500%").performClick()
        rule.onNodeWithText("100%").assertIsDisplayed()

        val missing = File(directory, "missing.png")
        rule.runOnIdle { uri.value = Uri.fromFile(missing) }
        awaitText("无法预览图片", substring = true)
        rule.onNodeWithContentDescription("图片预览").assertDoesNotExist()
        file.copyTo(missing)
        rule.onNodeWithText("重试").performClick()
        assertRendered("图片预览", Color.BLUE)
    }

    @Test
    fun pdfRetriesAfterCorruptionAndRendersTheSelectedPageAtInitialZoom() {
        val file = File(directory, "pages.pdf").apply { writeText("broken") }
        rule.setContent { Agent567Theme(ThemeMode.Light) { WorkspacePdf(Uri.fromFile(file)) } }
        awaitText("无法预览 PDF", substring = true)
        val document = PdfDocument()
        try {
            listOf(Color.RED, Color.GREEN).forEachIndexed { index, color ->
                val page = document.startPage(PdfDocument.PageInfo.Builder(200, 300, index + 1).create())
                page.canvas.drawColor(color)
                document.finishPage(page)
            }
            file.outputStream().use(document::writeTo)
        } finally {
            document.close()
        }
        rule.onNodeWithText("重试").performClick()
        assertRendered("PDF 第 1 页", Color.RED)
        rule.onNodeWithText("1 / 2").assertIsDisplayed()
        rule.onNodeWithContentDescription("上一页").assertIsNotEnabled()
        rule.onNodeWithContentDescription("放大").performClick()
        rule.onNodeWithText("200%").assertIsDisplayed()
        rule.onNodeWithContentDescription("下一页").assertIsEnabled().performClick()
        assertRendered("PDF 第 2 页", Color.GREEN)
        rule.onNodeWithText("2 / 2").assertIsDisplayed()
        rule.onNodeWithText("100%").assertIsDisplayed()
        rule.onNodeWithContentDescription("下一页").assertIsNotEnabled()
        rule.onNodeWithContentDescription("上一页").performClick()
        assertRendered("PDF 第 1 页", Color.RED)
    }

    @Test
    fun audioPlaysOnlyOnRequestAndRetainsSeekPositionAcrossBackgrounding() {
        val file = File(directory, "silence.wav")
        val byteRate = 8000 * 2
        val size = byteRate * 12
        val wave = ByteBuffer.allocate(44 + size).order(ByteOrder.LITTLE_ENDIAN)
        wave.put("RIFF".toByteArray()).putInt(36 + size).put("WAVEfmt ".toByteArray())
        wave.putInt(16).putShort(1).putShort(1).putInt(8000).putInt(byteRate).putShort(2).putShort(16)
        wave.put("data".toByteArray()).putInt(size)
        file.writeBytes(wave.array())
        rule.setContent { Agent567Theme(ThemeMode.Light) { WorkspacePlayer(Uri.fromFile(file), audioOnly = true) } }
        awaitText("播放")
        rule.onNodeWithText("0:00 / 0:12").assertIsDisplayed()
        rule.onNodeWithText("播放").performClick()
        awaitText("暂停")
        rule.waitUntil(5_000) { progress() > 0f }
        rule.onNodeWithText("暂停").performClick()
        awaitText("播放")
        rule.onNodeWithContentDescription("播放进度").performTouchInput { click(center) }
        rule.waitUntil(5_000) { progress() in 5500f..6500f }
        rule.onNodeWithText("播放").performClick()
        awaitText("暂停")
        rule.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        rule.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        awaitText("播放")
        assertTrue(progress() >= 5000f)
    }

    @Test
    fun videoRetriesAndPresentsDecodedFramesOnTheSurface() {
        val file = File(directory, "video.mp4").apply { writeText("broken") }
        rule.setContent { Agent567Theme(ThemeMode.Light) { WorkspacePlayer(Uri.fromFile(file), audioOnly = false) } }
        awaitText("无法播放视频", substring = true)
        writeRedVideo(file)
        rule.onNodeWithText("重试").performClick()
        awaitText("播放")
        rule.onNodeWithText("播放").performClick()
        awaitText("暂停")
        val view = rule.runOnIdle {
            (rule.activity.window.decorView as ViewGroup).descendants.filterIsInstance<SurfaceView>().single()
        }
        val pixel = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888)
        val pending = AtomicBoolean()
        val rendered = AtomicBoolean()
        val handler = Handler(Looper.getMainLooper())
        rule.waitUntil(5_000) {
            if (!rendered.get() && pending.compareAndSet(false, true)) {
                PixelCopy.request(view, pixel, { status ->
                    if (status == PixelCopy.SUCCESS) rendered.set(matches(pixel.getPixel(0, 0), Color.RED))
                    pending.set(false)
                }, handler)
            }
            rendered.get()
        }
        rule.onNodeWithText("暂停").performClick()
        awaitText("播放")
    }

    private fun awaitText(text: String, substring: Boolean = false) {
        rule.waitUntil(5_000) { rule.onNodeWithText(text, substring = substring).isDisplayed() }
    }

    private fun progress() = rule.onNodeWithContentDescription("播放进度")
        .fetchSemanticsNode().config[SemanticsProperties.ProgressBarRangeInfo].current

    private fun assertRendered(description: String, expected: Int) {
        val node = rule.onNodeWithContentDescription(description)
        rule.waitUntil(5_000) { node.isDisplayed() }
        val bitmap = node.captureToImage().asAndroidBitmap()
        val actual = bitmap.getPixel(bitmap.width / 2, bitmap.height / 2)
        bitmap.recycle()
        assertTrue(matches(actual, expected), "$description expected $expected, saw $actual")
    }

    private fun matches(actual: Int, expected: Int) =
        abs(Color.red(actual) - Color.red(expected)) < 20 &&
            abs(Color.green(actual) - Color.green(expected)) < 20 &&
            abs(Color.blue(actual) - Color.blue(expected)) < 20

    private fun writeRedVideo(file: File) {
        // One 128×96 red H.264 baseline key frame, repeated at 10 fps without a device encoder.
        fun nal(data: String) = ByteBuffer.wrap(Base64.decode(data, Base64.DEFAULT))
        val format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, 128, 96).apply {
            setByteBuffer("csd-0", nal("AAAAAWdCwArZAg2wEQAAAwABAAADABQPEiZI"))
            setByteBuffer("csd-1", nal("AAAAAWjLg8sg"))
            setInteger(MediaFormat.KEY_FRAME_RATE, 10)
        }
        val frame = nal("AAAAAWWIhA3xGKAAJZ8cAARUY4AAoUScnJycnJydddddddddddddddddddddddddddddddddddddddde")
        val muxer = MediaMuxer(file.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        try {
            val track = muxer.addTrack(format)
            muxer.start()
            val info = MediaCodec.BufferInfo()
            repeat(120) { index ->
                info.set(0, frame.capacity(), index * 100_000L, MediaCodec.BUFFER_FLAG_KEY_FRAME)
                muxer.writeSampleData(track, frame, info)
            }
            muxer.stop()
        } finally {
            muxer.release()
        }
    }
}
