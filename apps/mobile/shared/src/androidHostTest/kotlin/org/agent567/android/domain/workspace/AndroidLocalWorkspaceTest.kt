package org.agent567.android.domain.workspace

import java.io.File
import java.nio.file.Files
import kotlinx.coroutines.runBlocking
import org.agent567.android.core.model.ChatToolCall
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFails
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue

class AndroidLocalWorkspaceTest {
    @Test fun readsOnlyABoundedUtf8PrefixAndKeepsTheFullFileForTools() = withWorkspace { root ->
        val repository = AndroidLocalWorkspaceRepository(root)
        val project = repository.createProject("预览", WorkspaceTemplate.Blank)
        val prefix = "a".repeat(MAX_PREVIEW_BYTES - 2)
        val original = "${prefix}😀结尾"
        repository.writeFile(project.id, "long.custom", original)
        val preview = requireNotNull(repository.readForEditor(project.id, "long.custom"))
        assertTrue(preview.readOnlyReason.orEmpty().contains("1 MiB"))
        assertTrue(preview.text == prefix)
        assertTrue(repository.readFile(project.id, "long.custom") == original)
        val stream = ByteArray(MAX_PREVIEW_BYTES + 3000) { 'a'.code.toByte() }.inputStream()
        assertEquals(MAX_PREVIEW_BYTES, stream.readEditorPreview("log").text.length)
        assertEquals(2999, stream.available())
        assertTrue("😀".repeat(32768).byteInputStream().readEditorPreview("text").readOnlyReason == null)
        assertTrue("\n".repeat(5000).byteInputStream().readEditorPreview("text").readOnlyReason != null)
    }

    @Test fun binaryAndAlternateEncodingsNeverEnterTheEditableField() {
        for (path in listOf("a.DOCX", "a.xlsx", "a.pdf", "a.M4A", "a.mp4", "a.apk", "a.png", "a.xls")) {
            val stream = "binary".byteInputStream()
            val file = stream.readEditorPreview(path)
            assertTrue(file.text.isEmpty() && file.readOnlyReason != null)
            assertEquals(6, stream.available())
        }
        for (invalid in listOf(byteArrayOf(0, 1, 0), byteArrayOf(0xfe.toByte()), byteArrayOf(0x7f, 0x01))) {
            assertTrue(invalid.inputStream().readEditorPreview("unknown").readOnlyReason != null)
        }
        val chinese = "中文文本".toByteArray(Charsets.UTF_16).inputStream().readEditorPreview("legacy.txt")
        assertEquals("中文文本", chinese.text)
        assertTrue(chinese.readOnlyReason != null)
        assertEquals(WorkspaceEditorFile("自定义内容"), "自定义内容".byteInputStream().readEditorPreview("test.myplugin"))
    }

    @Test fun fileListSkipsDirectoryLoopsAndHiddenMetadataAliases() = withWorkspace { root ->
        val repository = AndroidLocalWorkspaceRepository(root)
        val project = repository.createProject("本地", WorkspaceTemplate.Blank)
        val dir = root.resolve("本地").toPath()
        Files.createSymbolicLink(dir.resolve("loop"), dir)
        Files.createSymbolicLink(dir.resolve("alias.txt"), dir.resolve(".agent567-project.json"))
        assertEquals(listOf("AGENTS.md"), repository.listFiles(project.id).map { it.path })
        assertEquals(null, repository.readForEditor(project.id, "alias.txt"))
    }

    private fun withWorkspace(test: suspend (File) -> Unit) = runBlocking {
        val root = Files.createTempDirectory("agent567-workspace").toFile()
        try {
            test(root)
        } finally {
            root.deleteRecursively()
        }
    }

    @Test fun blankProjectKeepsCustomFormatsAndEditableGuidanceAcrossRestart() = withWorkspace { root ->
        val repository = AndroidLocalWorkspaceRepository(root)
        val project = repository.createProject("插件", WorkspaceTemplate.Blank)
        assertEquals(listOf("AGENTS.md"), repository.listFiles(project.id).map { it.path })
        val guide = requireNotNull(repository.readFile(project.id, "AGENTS.md"))
        assertTrue("目标平台" in guide)
        repository.writeFile(project.id, "AGENTS.md", "$guide\n入口是 plugins/demo.xyz")

        val reopened = AndroidLocalWorkspaceRepository(root)
        reopened.refresh()
        assertEquals(WorkspaceTemplate.Blank, reopened.projects.value.single().template)
        val tools = LocalWorkspaceToolExecutor(reopened, project.id, allowWrites = true)
        val info = tools.execute(ChatToolCall("info", "workspace_project_info", "{}")).result
        assertTrue("AGENTS.md" in info && APK_BUILD_COMMAND !in info)
        val result = tools.execute(ChatToolCall("read", "workspace_read_file", """{"path":"AGENTS.md"}"""))
        assertEquals("$guide\n入口是 plugins/demo.xyz", result.result)
        tools.execute(ChatToolCall("write", "workspace_write_file", """{"path":"plugins/demo.xyz","content":"插件入口"}"""))
        assertEquals("插件入口", reopened.readFile(project.id, "plugins/demo.xyz"))
    }

    @Test fun namedProjectsSurviveRestartAlongsideOldFoldersAndUnmanagedFiles() = withWorkspace { root ->
        val oldId = "project-550e8400-e29b-41d4-a716-446655440000"
        val legacy = root.resolve(oldId).apply { mkdir() }
        legacy.resolve(".agent567-project.json").writeText(
            """{"id":"$oldId","name":"旧项目","template":"Html","createdAtEpochMs":1,"updatedAtEpochMs":1}""",
        )
        legacy.resolve("index.html").writeText("legacy")
        root.resolve("demo").writeText("unmanaged")
        val repository = AndroidLocalWorkspaceRepository(root)
        repository.refresh()
        val first = repository.createProject("  我的 App  ", WorkspaceTemplate.Html)
        val second = repository.createProject("我的 App", WorkspaceTemplate.Html)
        val third = repository.createProject("Demo", WorkspaceTemplate.Html)
        assertEquals("我的 App", first.directoryName)
        assertEquals("我的 App (2)", second.directoryName)
        assertEquals("Demo (2)", third.directoryName)
        repository.writeFile(second.id, "index.html", "second")
        assertEquals("second", root.resolve("我的 App (2)/index.html").readText())
        val reopened = AndroidLocalWorkspaceRepository(root)
        reopened.refresh()
        assertEquals(4, reopened.projects.value.size)
        assertEquals("legacy", reopened.readFile(oldId, "index.html"))
        assertEquals("second", reopened.readFile(second.id, "index.html"))
        reopened.deleteProject(first.id)
        assertTrue(!root.resolve("我的 App").exists())
        assertEquals("second", reopened.readFile(second.id, "index.html"))
        assertEquals("unmanaged", root.resolve("demo").readText())
    }

    @Test fun replacedFolderCannotReceiveWritesOrDeletesFromTheOldBinding() = withWorkspace { root ->
        val repository = AndroidLocalWorkspaceRepository(root)
        val first = repository.createProject("原项目", WorkspaceTemplate.Html)
        val other = repository.createProject("其他项目", WorkspaceTemplate.Html)
        repository.writeFile(other.id, "index.html", "other")
        assertTrue(root.resolve("原项目").renameTo(root.resolve("改名后")))
        assertTrue(root.resolve("其他项目").renameTo(root.resolve("原项目")))
        assertFails { repository.writeFile(first.id, "index.html", "overwrite") }
        assertFails { repository.deleteProject(first.id) }
        repository.refresh()
        assertEquals("改名后", repository.projects.value.single { it.id == first.id }.directoryName)
        assertEquals("other", repository.readFile(other.id, "index.html"))
    }

    @Test fun androidProjectsUseBuiltInKotlinAndSeparateInstallIdentities() = withWorkspace { root ->
        val repository = AndroidLocalWorkspaceRepository(root)
        val first = repository.createProject("记账", WorkspaceTemplate.Android)
        val second = repository.createProject("闹钟", WorkspaceTemplate.Android)
        val firstBuild = repository.readFile(first.id, "app/build.gradle.kts").orEmpty()
        val secondBuild = repository.readFile(second.id, "app/build.gradle.kts").orEmpty()
        assertTrue("org.jetbrains.kotlin.android" !in firstBuild)
        val appId = Regex("""applicationId = "([a-z0-9.]+)"""")
        val firstId = requireNotNull(appId.find(firstBuild)).groupValues[1]
        val secondId = requireNotNull(appId.find(secondBuild)).groupValues[1]
        assertNotEquals(firstId, secondId)
        assertTrue(root.resolve("记账/app/src/main/java/com/example/mobileapp/MainActivity.kt").isFile)
        assertTrue(root.resolve("记账/build_apk.py").isFile)
        assertTrue(repository.readFile(first.id, "README.md").orEmpty().contains(validateTermuxCommand(APK_BUILD_COMMAND)))
    }
}
