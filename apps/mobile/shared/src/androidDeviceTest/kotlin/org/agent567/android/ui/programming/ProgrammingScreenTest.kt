package org.agent567.android.ui.programming

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.requiredWidth
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.agent567.android.app.ThemeMode
import org.agent567.android.domain.device.SessionListItem
import org.agent567.android.domain.workspace.LocalWorkspaceProject
import org.agent567.android.domain.workspace.WorkspaceTemplate
import org.agent567.android.ui.i18n.Str
import org.agent567.android.ui.theme.Agent567Theme
import org.junit.Rule
import org.junit.runner.RunWith
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

@RunWith(AndroidJUnit4::class)
class ProgrammingScreenTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    private val web = LocalWorkspaceProject("web", "Portal", WorkspaceTemplate.Html, 1L, 1L)
    private val api = LocalWorkspaceProject("api", "服务端", WorkspaceTemplate.Node, 2L, 2L)
    private val login = SessionListItem(
        "login", "登录页面", "", "手机", "昨天", isCloud = true, workspaceProjectId = web.id,
    )
    private val server = login.copy(id = "server", title = "HTTP 路由", workspaceProjectId = api.id)

    @Test fun longProjectNamesRemainDistinctAndActionsStayAvailableAfterScrolling() {
        val projects = List(18) { web.copy(id = "id$it", name = "DemoProjectForMobile$it") }
        var drawerOpened = false
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, 1.5f)) {
                Agent567Theme(ThemeMode.Light) {
                    Box(Modifier.requiredWidth(320.dp)) {
                        ProgrammingScreen(
                            projects = projects, selectedProjectId = null, onOpenWorkspace = {},
                            onOpenDrawer = { drawerOpened = true }, onCreateProject = { _, _ -> },
                        )
                    }
                }
            }
        }
        rule.onNode(hasScrollToIndexAction()).performScrollToNode(hasText(projects.last().name))
        rule.onNodeWithText(projects.last().name, useUnmergedTree = true)
            .performScrollTo().performSemanticsAction(SemanticsActions.GetTextLayoutResult) { read ->
                val layouts = mutableListOf<TextLayoutResult>()
                assertTrue(read(layouts))
                val layout = layouts.single()
                assertEquals(projects.last().name.length, layout.getLineEnd(layout.lineCount - 1, visibleEnd = true))
            }
        rule.onNodeWithContentDescription("打开导航").assertIsDisplayed().performClick()
        assertTrue(drawerOpened)
        rule.onNodeWithText("新建项目").assertIsDisplayed().performClick()
        rule.onNodeWithText("项目名称").assertIsDisplayed()
    }

    @Test fun canFindAndOpenOneOfTwoUntitledDraftsInTheSameProject() {
        val first = login.copy(title = "新对话", draftPreview = "MapEditor")
        val second = first.copy(id = "picker", draftPreview = "ColorPicker")
        var opened: SessionListItem? = null
        rule.setContent {
            Agent567Theme(ThemeMode.Light) {
                ProgrammingScreen(
                    projects = listOf(web), selectedProjectId = web.id, onOpenWorkspace = {},
                    sessions = listOf(first, second), onOpenSession = { opened = it }, onCreateProject = { _, _ -> },
                )
            }
        }
        rule.onNodeWithText("MapEditor").assertIsDisplayed()
        rule.onNodeWithText("搜索项目或会话").performTextInput("picker")
        rule.onNodeWithText("MapEditor").assertDoesNotExist()
        rule.onNodeWithText("ColorPicker").performScrollTo().performClick()
        assertEquals(second, opened)
    }

    @Test fun createsFirstAndSubsequentProjectsWithoutOpeningTheWorkspace() {
        var projects by mutableStateOf(emptyList<LocalWorkspaceProject>())
        rule.setContent {
            Agent567Theme(ThemeMode.Light) {
                ProgrammingScreen(
                    projects = projects, selectedProjectId = projects.lastOrNull()?.id,
                    onOpenWorkspace = { error("不应离开编程页") },
                    onCreateProject = { name, template ->
                        projects = projects + LocalWorkspaceProject(name, name, template, 1, 1)
                    },
                )
            }
        }
        for (name in listOf("项目甲", "项目乙")) {
            rule.onNodeWithText("新建项目").performClick()
            rule.onNodeWithText("创建").assertIsDisplayed()
            val input = rule.onNodeWithText("项目名称")
            input.performTextInput(name)
            input.assertIsDisplayed().assertTextContains(name).performImeAction()
            rule.waitUntil(3_000) { rule.onAllNodesWithText("空白项目").fetchSemanticsNodes().isNotEmpty() }
            rule.onNodeWithText("空白项目").performScrollTo().assertIsDisplayed().performClick().assertIsSelected()
            rule.onNodeWithText("创建").performClick()
            rule.onNodeWithText(name).performScrollTo().assertIsDisplayed()
        }
        assertEquals(listOf(WorkspaceTemplate.Blank, WorkspaceTemplate.Blank), projects.map { it.template })
    }

    @Test fun groupsOnlyBoundPhoneChatsAndRestoresExpansionAfterSearch() {
        val settings = login.copy(id = "settings", title = "设置页面")
        val desktop = login.copy(id = "desktop", title = "隐藏的电脑会话", isCloud = false)
        val unbound = login.copy(id = "unbound", title = "隐藏的未绑定会话", workspaceProjectId = null)
        val orphan = login.copy(id = "orphan", title = "隐藏的旧项目会话", workspaceProjectId = "removed")
        val opened = mutableListOf<SessionListItem>()
        rule.setContent {
            Agent567Theme(ThemeMode.Light) {
                ProgrammingScreen(
                    projects = listOf(web, api),
                    selectedProjectId = web.id,
                    onOpenWorkspace = {},
                    onCreateProject = { _, _ -> error("不应创建项目") },
                    sessions = listOf(server, desktop, login, unbound, settings, orphan),
                    onOpenSession = { opened.add(it) },
                )
            }
        }

        rule.onNodeWithText("${web.template.displayName} · 2 个会话").assertIsDisplayed()
        rule.onNodeWithText(login.title).assertIsDisplayed()
        rule.onNodeWithText(settings.title).assertIsDisplayed()
        rule.onNodeWithText(server.title).assertDoesNotExist()
        rule.onNode(hasScrollToIndexAction()).performScrollToNode(hasText(api.name))
        rule.onNodeWithText(api.name).performClick()
        rule.onNodeWithText(login.title).assertDoesNotExist()
        rule.onNodeWithText(server.title).performScrollTo().performClick()
        assertEquals(listOf(server), opened)

        fun searchFor(query: String) {
            rule.onNode(hasScrollToIndexAction()).performScrollToNode(hasSetTextAction())
            val search = rule.onNode(hasSetTextAction())
            search.performTextReplacement(query)
            search.performImeAction()
            search.assertIsNotFocused()
        }
        searchFor("  pOrTaL  ")
        rule.onNodeWithText(login.title).assertIsDisplayed()
        rule.onNode(hasScrollToIndexAction()).performScrollToNode(hasText(settings.title))
        rule.onNodeWithText(settings.title).assertIsDisplayed()
        rule.onNodeWithText(api.name).assertDoesNotExist()
        searchFor("设置")
        rule.onNodeWithText("${web.template.displayName} · 1 个会话").assertIsDisplayed()
        rule.onNodeWithText(settings.title).performScrollTo().assertIsDisplayed().performClick()
        rule.onNodeWithText(login.title).assertDoesNotExist()
        assertEquals(listOf(server, settings), opened)
        searchFor("隐藏")
        rule.onNodeWithText("没有匹配的项目或会话").assertIsDisplayed()
        rule.onNodeWithContentDescription("清空搜索").performClick()
        rule.onNodeWithText(login.title).assertDoesNotExist()
        rule.onNode(hasScrollToIndexAction()).performScrollToNode(hasText(server.title))
        rule.onNodeWithText(server.title).assertIsDisplayed()
    }

    @Test fun emptyProjectOffersItsOwnChatAndFolderWithoutOpeningAnotherProject() {
        val folders = mutableListOf<String>()
        val chats = mutableListOf<String>()
        rule.setContent {
            Agent567Theme(ThemeMode.Light) {
                ProgrammingScreen(
                    projects = listOf(web, api),
                    selectedProjectId = web.id,
                    onOpenWorkspace = { error("应打开指定文件夹") },
                    onCreateProject = { _, _ -> error("不应创建项目") },
                    onOpenProject = { folders.add(it) },
                    onNewProjectChat = { chats.add(it) },
                )
            }
        }

        rule.onNodeWithContentDescription("为「${web.name}」新建会话").assertDoesNotExist()
        rule.onNodeWithContentDescription("打开「${api.name}」工作台").performClick()
        rule.onNodeWithContentDescription("为「${api.name}」新建会话").performClick()
        rule.onNodeWithText(api.name).performClick()
        rule.onNodeWithContentDescription("为「${api.name}」新建会话").assertDoesNotExist()
        rule.onNodeWithContentDescription("打开「${api.name}」工作台").assertIsDisplayed()
        rule.onNodeWithText("新建项目会话").performScrollTo().performClick()
        rule.onNode(hasScrollToIndexAction()).performScrollToNode(hasSetTextAction())
        rule.onNode(hasSetTextAction()).performTextReplacement("portal")
        rule.onNode(hasSetTextAction()).performImeAction()
        rule.onNodeWithContentDescription("为「${web.name}」新建会话").assertDoesNotExist()
        rule.onNode(hasText("新建项目会话") and hasContentDescription(web.name)).performScrollTo().performClick()
        assertEquals(listOf(api.id), folders)
        assertEquals(listOf(api.id, api.id, web.id), chats)
    }

    @Test fun filteredSessionMenuRenamesCancelsAndConfirmsDeletionForTheSameChat() {
        var sessions by mutableStateOf(listOf(login, server))
        val deleted = mutableListOf<String>()
        rule.setContent {
            Agent567Theme(ThemeMode.Light) {
                ProgrammingScreen(
                    projects = listOf(web, api),
                    selectedProjectId = web.id,
                    onOpenWorkspace = {},
                    onCreateProject = { _, _ -> error("不应创建项目") },
                    sessions = sessions,
                    onOpenSession = { error("菜单操作不应打开会话") },
                    onRenameSession = { id, title ->
                        sessions = sessions.map { if (it.id == id) it.copy(title = title) else it }
                    },
                    onDeleteSession = { id ->
                        deleted.add(id)
                        sessions = sessions.filterNot { it.id == id }
                    },
                )
            }
        }

        rule.onNode(hasSetTextAction()).performTextReplacement("http")
        val menu = rule.onNodeWithContentDescription(Str.sessionActions)
        menu.performClick()
        rule.onNodeWithText(Str.rename).performClick()
        val editor = rule.onNode(hasSetTextAction() and hasAnyAncestor(isDialog()))
        editor.assertTextContains(server.title).performTextReplacement("HTTP 认证")
        rule.onNodeWithText(Str.save).performClick()
        rule.onNodeWithText("HTTP 认证").assertIsDisplayed()

        menu.performClick()
        rule.onNodeWithText(Str.delete).performClick()
        rule.onNodeWithText(Str.deleteSessionConfirm).assertIsDisplayed()
        rule.onNodeWithText(Str.cancel).performClick()
        assertTrue(deleted.isEmpty())
        menu.performClick()
        rule.onNodeWithText(Str.delete).performClick()
        rule.onNode(hasText(Str.delete) and hasAnyAncestor(isDialog())).performClick()
        rule.onNodeWithText("没有匹配的项目或会话").assertIsDisplayed()
        assertEquals(listOf(server.id), deleted)
        assertEquals(listOf(login), sessions)
    }

    @Test fun narrowScreenKeepsRunningStatusVisibleAndProjectAndChatActionsDistinct() {
        val project = web.copy(name = "跨平台应用的移动端管理后台与可视化统计报表")
        val chat = login.copy(title = "登录页适配不同尺寸的设备", sourceLabel = "long-model-name-".repeat(8))
        var running by mutableStateOf(setOf(chat.id))
        val actions = mutableListOf<String>()
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, 1.5f)) {
                Agent567Theme(ThemeMode.Light) {
                    Box(Modifier.requiredWidth(320.dp)) {
                        ProgrammingScreen(
                            projects = listOf(project),
                            selectedProjectId = project.id,
                            onOpenWorkspace = { error("应打开指定文件夹") },
                            onCreateProject = { _, _ -> error("不应创建项目") },
                            sessions = listOf(chat),
                            runningSessionIds = running,
                            onOpenProject = { actions.add("folder:$it") },
                            onNewProjectChat = { actions.add("new:$it") },
                            onOpenSession = { actions.add("chat:${it.id}") },
                            confirmBeforeDelete = false,
                            onDeleteSession = { actions.add("delete:$it") },
                            onOpenDrawer = {},
                        )
                    }
                }
            }
        }

        val folder = rule.onNodeWithContentDescription("打开「${project.name}」工作台")
        val create = rule.onNodeWithContentDescription("为「${project.name}」新建会话")
        folder.assertIsDisplayed().performTouchInput { click() }
        create.assertIsDisplayed().performTouchInput { click() }
        val status = rule.onNodeWithText("进行中", substring = true, useUnmergedTree = true)
        status.performScrollTo().assertIsDisplayed().performSemanticsAction(SemanticsActions.GetTextLayoutResult) { read ->
            val results = mutableListOf<TextLayoutResult>()
            assertTrue(read(results))
            val layout = results.single()
            val end = layout.getLineEnd(layout.lineCount - 1, visibleEnd = true)
            assertTrue(layout.layoutInput.text.text.take(end).contains("进行中"))
        }
        rule.runOnIdle { running = setOf(server.id) }
        status.assertDoesNotExist()
        rule.onNodeWithText(chat.timeLabel, substring = true).assertIsDisplayed()
        rule.onNodeWithText(chat.title).performTouchInput { click() }
        rule.onNodeWithContentDescription(Str.sessionActions).performTouchInput { click() }
        rule.onNodeWithText(Str.delete).performClick()
        rule.onNodeWithText(Str.deleteSessionConfirm).assertDoesNotExist()
        assertEquals(listOf("folder:${project.id}", "new:${project.id}", "chat:${chat.id}", "delete:${chat.id}"), actions)
    }
}
