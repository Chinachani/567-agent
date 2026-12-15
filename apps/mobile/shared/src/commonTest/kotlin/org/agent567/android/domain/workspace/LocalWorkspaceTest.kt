package org.agent567.android.domain.workspace

import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFails
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

class LocalWorkspaceTest {
    @Test
    fun createsTemplateAndPersistsEditsInRepository() = runTest {
        val repository = InMemoryLocalWorkspaceRepository()
        val project = repository.createProject(" H5 demo ", WorkspaceTemplate.H5)

        assertEquals("H5 demo", project.name)
        assertTrue(repository.listFiles(project.id).any { it.path == "index.html" })

        repository.writeFile(project.id, "index.html", "<h1>已更新</h1>")
        assertEquals("<h1>已更新</h1>", repository.readFile(project.id, "index.html"))
    }

    @Test
    fun derivesSingleVisibleDirectoryNamesWithoutOverwritingCollisions() {
        assertEquals("未命名项目", nextProjectDirectory(" .. ", emptyList()))
        assertEquals("_账本_H5", nextProjectDirectory("../账本:H5", emptyList()))
        assertEquals("demo (3)", nextProjectDirectory("demo", listOf("DEMO", "demo (2)")))
        assertEquals("John's App", nextProjectDirectory(" John's  App ", emptyList()))
        assertEquals("项".repeat(79), nextProjectDirectory("项".repeat(79) + "🚀", emptyList()))
    }

    @Test
    fun rejectsTraversalAndAbsolutePaths() {
        assertFails { requireValidWorkspacePath("../secret.txt") }
        assertFails { requireValidWorkspacePath("/secret.txt") }
        assertFails { requireValidWorkspacePath("a\\secret.txt") }
        assertFails { requireValidWorkspacePath(".agent567-project.json") }
        assertFails { requireValidWorkspacePath(".567agent/runs/run.log") }
        assertFails { requireValidWorkspacePath(".index.tmp") }
        assertFails { requireValidWorkspacePath("notes\u0000.txt") }
    }

    @Test
    fun deletingProjectRemovesItsFiles() = runTest {
        val repository = InMemoryLocalWorkspaceRepository()
        val project = repository.createProject("demo", WorkspaceTemplate.Html)
        repository.deleteProject(project.id)

        assertTrue(repository.projects.value.none { it.id == project.id })
        assertEquals(null, repository.readFile(project.id, "index.html"))
        assertNotNull(repository.projects.value)
    }
}
