package org.agent567.android.domain.workspace

import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.nio.file.Files
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFails
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.agent567.android.ui.workspace.cleanWorkspaceApks

class WorkspaceApkHostTest {
    private val project = LocalWorkspaceProject(
        "project-550e8400-e29b-41d4-a716-446655440000", "应用", WorkspaceTemplate.Android, 1, 2, "应用 (2)",
    )

    @Test fun generatedProjectUsesItsOwnApplicationIdAndExplainsInstallation() {
        val files = project.templateFiles()
        assertEquals("com.example.mobileapp.p550e8400e29b41d4a716446655440000", workspaceApplicationId(files.getValue("app/build.gradle.kts")))
        assertTrue("安装 APK" in files.getValue("README.md"))
        assertEquals("org.example.a_2", workspaceApplicationId("// applicationId = \"old.id\"\n applicationId=\"org.example.a_2\" // debug"))
        for (script in listOf(
            "namespace = \"other.app\"",
            "applicationId = project.name",
            "applicationId = \"other.app\" + suffix",
            "applicationId = \"one.app\"\napplicationId = \"other.app\"",
            "/*\napplicationId = \"old.app\"\n*/",
            "applicationId = \"bad..app\"",
        )) assertFails(script) { workspaceApplicationId(script) }
    }

    @Test fun requiresTheActualFolderCurrentBindingAndAndroidMetadata() = runBlocking {
        assertTrue(project.copy(updatedAtEpochMs = 3).matchesApkProject(project))
        assertFalse(project.copy(directoryName = project.name).matchesApkProject(project))
        assertFalse(project.copy(id = "other").matchesApkProject(project))
        assertFalse(project.copy(template = WorkspaceTemplate.Html).matchesApkProject(project))
        assertFalse(project.copy(createdAtEpochMs = 4).matchesApkProject(project))
        val root = Files.createTempDirectory("workspace-apk").toFile()
        try {
            val repository = AndroidLocalWorkspaceRepository(root)
            val local = repository.createProject("应用", WorkspaceTemplate.Android)
            root.resolve(local.directoryName).resolve(APK_OUTPUT).apply { parentFile.mkdirs(); writeText("private") }
            val output = ByteArrayOutputStream()
            assertFails { repository.findApk("content://old/tree", local) }
            assertFails { repository.copyApk("content://old/tree", local, WorkspaceApk("content://old/file", 7, 1), output) }
            assertEquals(0, output.size())
        } finally {
            root.deleteRecursively()
        }
    }

    @Test fun streamsBinaryDataAndRejectsTruncatedOrOversizedFiles() = runBlocking {
        val bytes = ByteArray(150_000) { it.toByte() }
        for (size in listOf(0L, bytes.size.toLong())) {
            val output = ByteArrayOutputStream()
            bytes.inputStream().copyWorkspaceApk(output, size)
            assertContentEquals(bytes, output.toByteArray())
        }
        for (size in listOf(1L, bytes.size + 1L, MAX_WORKSPACE_APK_BYTES + 1)) {
            assertFails { bytes.inputStream().copyWorkspaceApk(ByteArrayOutputStream(), size) }
        }
        assertFails { byteArrayOf().inputStream().copyWorkspaceApk(ByteArrayOutputStream(), 0) }
        val oversized = object : InputStream() {
            var remaining = MAX_WORKSPACE_APK_BYTES + 1
            override fun read() = error("Expected buffered reads")
            override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
                if (remaining == 0L) return -1
                val count = minOf(remaining, length.toLong()).toInt()
                remaining -= count
                return count
            }
        }
        var written = 0L
        val sink = object : OutputStream() {
            override fun write(value: Int) = error("Expected buffered writes")
            override fun write(buffer: ByteArray, offset: Int, length: Int) { written += length }
        }
        assertFails { oversized.copyWorkspaceApk(sink, 0) }
        assertEquals(MAX_WORKSPACE_APK_BYTES, written)
    }

    @Test fun cancelledCopyStopsBeforeTheNextChunk() = runBlocking {
        val bytes = ByteArray(200_000)
        val output = ByteArrayOutputStream()
        val job = launch {
            val copy = coroutineContext.job
            val sink = object : OutputStream() {
                override fun write(value: Int) = error("Expected buffered writes")
                override fun write(buffer: ByteArray, offset: Int, length: Int) {
                    output.write(buffer, offset, length)
                    copy.cancel()
                }
            }
            bytes.inputStream().copyWorkspaceApk(sink, 0)
        }
        job.join()
        assertTrue(job.isCancelled)
        assertTrue(output.size() in 1 until bytes.size)
    }

    @Test fun cacheCleanupLeavesRecentInstallsAndOtherFilesAlone() {
        val root = Files.createTempDirectory("workspace-apk").toFile()
        try {
            val old = root.resolve("debug-old.apk").apply { createNewFile(); setLastModified(1_000) }
            val recent = root.resolve("debug-current.apk").apply { createNewFile() }
            val other = root.resolve("other.apk").apply { createNewFile(); setLastModified(1_000) }
            cleanWorkspaceApks(root, recent.lastModified())
            assertFalse(old.exists())
            assertTrue(recent.exists())
            assertTrue(other.exists())
        } finally {
            root.deleteRecursively()
        }
    }
}
