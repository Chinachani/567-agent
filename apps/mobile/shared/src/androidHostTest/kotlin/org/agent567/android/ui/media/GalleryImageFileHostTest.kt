package org.agent567.android.ui.media

import java.io.IOException
import java.io.InputStream
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotEquals
import org.agent567.android.domain.session.MessageImage

class GalleryImageFileHostTest {
    @Test
    fun exportsGeneratedAndUnnamedImagesWithoutRewritingHistoryOrUserFilenames() {
        val old = MessageImage("gen-1", "image/png", "generated.png")
        val remote = MessageImage("gen-remote-1234", "image/webp", "generated-1234.webp")
        assertEquals("567-agent-image-101.png", galleryImageName(old, 101L))
        assertEquals("567-agent-image-102.webp", galleryImageName(remote, 102L))
        assertEquals("generated.png", old.fileName)
        assertEquals("567-agent-image-103.jpg", galleryImageName(MessageImage("picked", "image/jpeg"), 103L))
        val original = MessageImage("picked", "image/jpeg", "C:\\Pictures\\Vetta 设计图.heic")
        assertEquals("Vetta 设计图.jpg", galleryImageName(original, 104L))
        assertEquals("generated.png", galleryImageName(old.copy(id = "picked"), 105L))
    }

    @Test
    fun repeatedSavesAndFailedCopiesLeaveExistingPhotosIntact() {
        val root = Files.createTempDirectory("agent567-gallery").toFile()
        try {
            val album = root.resolve(GALLERY_DIRECTORY)
            val first = writeGalleryImage(album, "a.png", "original".byteInputStream())
            val second = writeGalleryImage(album, "a.png", "new".byteInputStream())
            assertEquals(root.resolve("567Agent/a.png"), first)
            assertNotEquals(first, second)
            assertEquals("png", second.extension)
            val broken = object : InputStream() {
                override fun read(): Int = throw IOException("interrupted")
            }
            assertFailsWith<IOException> { writeGalleryImage(album, "a.png", broken) }
            assertFailsWith<IllegalArgumentException> { writeGalleryImage(album, "../outside.png", broken) }
            assertEquals(setOf(first, second), album.listFiles()?.toSet())
            assertEquals("original", first.readText())
            assertEquals("new", second.readText())
        } finally {
            root.deleteRecursively()
        }
    }
}
