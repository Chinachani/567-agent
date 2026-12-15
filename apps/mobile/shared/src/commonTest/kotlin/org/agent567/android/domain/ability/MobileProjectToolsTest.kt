package org.agent567.android.domain.ability

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.agent567.android.core.chat.ChatToolExecutor
import org.agent567.android.core.model.ChatToolCall
import org.agent567.android.domain.workspace.*
import kotlin.test.Test
import kotlin.test.assertContains
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class MobileProjectToolsTest {
    private val filesystem = "mcp:filesystem"
    private val git = "mcp:git"
    private val empty = buildJsonObject {}
    private val repository = InMemoryLocalWorkspaceRepository()

    private fun file(path: String, content: String? = null) = buildJsonObject {
        put("path", path)
        if (content != null) put("content", content)
    }

    @Test
    fun schemasOnlyAdvertiseTheLocalSubset() {
        val files = MobileProjectTools.tools(filesystem).associateBy { it.text("name") }
        assertEquals(setOf("list_directory", "read_text_file", "read_file", "write_file"), files.keys)
        val write = files.getValue("write_file").getValue("inputSchema").jsonObject
        assertEquals(setOf("path", "content"), write.getValue("required").jsonArray.map { it.jsonPrimitive.content }.toSet())
        val status = MobileProjectTools.tools(git).single()
        assertEquals("git_status", status.text("name"))
        for (tool in files.values + status) {
            val schema = tool.getValue("inputSchema").jsonObject
            assertEquals(JsonPrimitive(false), schema["additionalProperties"])
        }
        assertTrue(MobileProjectTools.tools("mcp:other").isEmpty())
    }

    @Test
    fun listReadAndWriteUseTheBoundProjectAndRecheckWritePermission() = runTest {
        val project = repository.createProject("项目", WorkspaceTemplate.Blank)
        repository.writeFile(project.id, "src/a.txt", "原文")
        repository.writeFile(project.id, "src/nested/b.txt", "子目录")
        repository.writeFile(project.id, "src2/c.txt", "其他目录")
        var writable = false
        val workspace = LocalWorkspaceToolExecutor(repository, project.id, allowWrites = true, allowWritesProvider = { writable })
        suspend fun call(name: String, args: JsonObject) = MobileProjectTools.call(filesystem, name, args, workspace)

        val root = call("list_directory", empty)
        assertEquals(root, call("list_directory", file(".")))
        assertEquals(setOf("[FILE] AGENTS.md", "[DIR] src", "[DIR] src2"), root.lines().toSet())
        assertEquals(listOf("[FILE] a.txt", "[DIR] nested"), call("list_directory", file("src")).lines())
        val path = file("src/a.txt")
        assertEquals("原文", call("read_text_file", path))
        val content = "第一行\n\"完整内容\"  \n"
        val write = file("src/a.txt", content)
        assertContains(call("write_file", write), "尚未允许")
        assertEquals("原文", repository.readFile(project.id, "src/a.txt"))
        writable = true
        assertContains(call("write_file", write), "已写入")
        writable = false
        assertContains(call("write_file", file("src/a.txt", "覆盖")), "尚未允许")
        assertEquals(content, call("read_file", path))
    }

    @Test
    fun absentDeletedOrSwitchedProjectsRequireSelectionAndCannotRedirectWrites() = runTest {
        val original = repository.createProject("原项目", WorkspaceTemplate.Blank)
        val other = repository.createProject("新项目", WorkspaceTemplate.Blank)
        val unbound = LocalWorkspaceToolExecutor(repository, null, allowWrites = true)
        assertContains(MobileProjectTools.call(filesystem, "list_directory", empty, unbound), "选择或创建项目")
        assertContains(MobileProjectTools.call(git, "git_status", empty, unbound), "选择或创建项目")

        var bound = other.id
        val workspace = LocalWorkspaceToolExecutor(repository, original.id, allowWrites = true, projectIdProvider = { bound })
        val write = file("file.txt", "内容")
        assertContains(MobileProjectTools.call(filesystem, "write_file", write, workspace), "选择或创建项目")
        assertNull(repository.readFile(original.id, "file.txt"))
        assertNull(repository.readFile(other.id, "file.txt"))
        bound = original.id
        repository.deleteProject(original.id)
        assertContains(MobileProjectTools.call(filesystem, "write_file", write, workspace), "选择或创建项目")
    }

    @Test
    fun changingProjectAfterTheInfoCheckBlocksThePendingWrite() = runTest {
        val original = repository.createProject("原项目", WorkspaceTemplate.Blank)
        val other = repository.createProject("新项目", WorkspaceTemplate.Blank)
        var bound = original.id
        val workspace = LocalWorkspaceToolExecutor(
            repository, original.id, allowWrites = true,
            projectIdProvider = { bound.also { bound = other.id } },
        )
        val result = MobileProjectTools.call(filesystem, "write_file", file("file.txt", "内容"), workspace)
        assertContains(result, "项目已在本轮对话中更改")
        assertNull(repository.readFile(original.id, "file.txt"))
        assertNull(repository.readFile(other.id, "file.txt"))
    }

    @Test
    fun malformedArgumentsAndCrossServiceCallsAreRejectedBeforeDelegation() = runTest {
        val workspace = object : ChatToolExecutor {
            override val definitions = emptyList<JsonObject>()
            override suspend fun execute(call: ChatToolCall): Nothing = error("Unexpected workspace access: ${call.name}")
        }
        suspend fun reject(id: String, name: String, args: JsonObject) {
            assertTrue(MobileProjectTools.call(id, name, args, workspace).isNotBlank())
        }
        for (path in listOf("", " ", "..", "../other", "a/../b", "/root", "C:/x", "a\\b", "a//b", "a\u0000b",
            "content://tree/file", ".567agent/log", ".agent567-project.json", "x.tmp", "x".repeat(241))) {
            reject(filesystem, "list_directory", file(path))
            reject(filesystem, "read_text_file", file(path))
            reject(filesystem, "write_file", file(path, "x"))
        }
        for (value in listOf(JsonNull, JsonPrimitive(false), JsonPrimitive(1), empty, JsonArray(emptyList()))) {
            reject(filesystem, "list_directory", buildJsonObject { put("path", value) })
            reject(filesystem, "read_file", buildJsonObject { put("path", value) })
            reject(filesystem, "write_file", buildJsonObject { put("path", "a"); put("content", value) })
            reject(git, "git_status", buildJsonObject { put("repo_path", value) })
        }
        reject(filesystem, "read_file", empty)
        reject(filesystem, "write_file", file("a"))
        reject(filesystem, "write_file", file(".", "x"))
        reject(filesystem, "write_file", file(".git", "x"))
        reject(filesystem, "write_file", file("nested/.GIT/config", "x"))
        reject(filesystem, "read_text_file", file("a", "unexpected"))
        reject(filesystem, "write_file", buildJsonObject { put("path", "a"); put("content", "x"); put("projectId", "other") })
        reject(filesystem, "git_status", empty)
        reject(git, "write_file", file("a", "x"))
        reject(git, "git_commit", empty)
        reject(git, "git_status", buildJsonObject { put("command", "git add .") })
        for (path in listOf("", "../parent", "nested", "/other", ". --help", ".; echo x", ".\ngit log")) {
            reject(git, "git_status", buildJsonObject { put("repo_path", path) })
        }
        reject("mcp:other", "read_file", file("a"))
    }

    @Test
    fun statusUsesOnlyTheFixedRootCommandWithExistingExecutionAndDirectoryChecks() = runTest {
        val project = repository.createProject("git", WorkspaceTemplate.Blank)
        val requests = mutableListOf<TermuxExecutionRequest>()
        val bridge = object : TermuxBridge by UnavailableTermuxBridge() {
            override suspend fun inspect(externalRootUri: String?, projectId: String?) =
                TermuxEnvironment(true, true, "ready")

            override suspend fun execute(externalRootUri: String, projectId: String, command: String): TermuxExecutionRequest {
                assertEquals(project.id, projectId)
                assertEquals("content://tree", externalRootUri)
                return TermuxExecutionRequest("550e8400-e29b-41d4-a716-446655440000", "/shared/$projectId", command)
                    .also { requests += it }
            }
        }
        val logs = object : LocalWorkspaceRepository by repository {
            override suspend fun readExecutionLog(projectId: String, runId: String) = "## main\n M notes.txt\n__567_EXIT__=0"
        }
        var allowed = false
        var root: String? = null
        val workspace = LocalWorkspaceToolExecutor(
            logs, project.id, allowWrites = false, termuxBridge = bridge,
            allowExecutionProvider = { allowed }, externalRootUriProvider = { root },
        )
        suspend fun status(args: JsonObject = empty) = MobileProjectTools.call(git, "git_status", args, workspace)
        assertContains(status(), "尚未允许")
        allowed = true
        assertContains(status(), "共享项目目录")
        assertTrue(requests.isEmpty())
        root = "content://tree"
        assertContains(status(buildJsonObject { put("repo_path", ".") }), "M notes.txt")
        assertEquals(
            "git --no-pager --no-optional-locks --git-dir=.git/ --work-tree=. " +
                "-c core.fsmonitor=false status --short --branch --ignore-submodules=all",
            requests.single().command,
        )
        allowed = false
        assertContains(status(), "尚未允许")
        assertEquals(1, requests.size)
    }
}
