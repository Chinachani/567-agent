package org.agent567.android.ui

import com.russhwolf.settings.MapSettings
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.agent567.android.app.AppContainer
import org.agent567.android.app.AppPreferences
import org.agent567.android.app.StartupPage
import org.agent567.android.core.auth.InMemoryTokenStore
import org.agent567.android.core.model.ChatRole
import org.agent567.android.data.session.SettingsSessionStore
import org.agent567.android.domain.session.LocalMessage
import org.agent567.android.domain.session.MessageImage
import org.agent567.android.domain.session.MessageStatus
import org.agent567.android.domain.session.SessionDraft
import org.agent567.android.domain.session.SessionStore
import org.agent567.android.domain.session.createPlatformMessageImageFileStore
import org.agent567.android.domain.workspace.InMemoryLocalWorkspaceRepository
import org.agent567.android.domain.workspace.WorkspaceTemplate
import org.agent567.android.ui.navigation.AppRoute
import org.agent567.android.ui.navigation.MainTab
import org.agent567.android.ui.navigation.tab
import org.agent567.android.ui.sessions.listTitle
import org.agent567.android.ui.sessions.matchesSearch
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class AssistantSessionFlowTest : AppViewModelTestFixture() {
    private val settings = MapSettings()
    private val images = createPlatformMessageImageFileStore()

    private fun container(owner: Long) = AppContainer(
        preferences = AppPreferences(settings).apply { authUserId = owner }.withTestLogin(),
        tokenStore = InMemoryTokenStore(),
        sessionStore = SettingsSessionStore(settings, dispatcher, images),
        localWorkspace = InMemoryLocalWorkspaceRepository(),
    )

    @Test
    fun leavingEmptyAssistantAndProjectDraftsPreservesTheLastOrdinaryConversation() = runTest(dispatcher) {
        val app = container(42)
        val project = app.localWorkspace.createProject("演示", WorkspaceTemplate.Blank)
        val history = app.sessionStore.createSession(title = "已有对话")
        app.sessionStore.upsertMessage(LocalMessage("msg", history.id, ChatRole.User, "历史内容", MessageStatus.Complete, 1))
        val vm = createViewModel(app)
        advanceUntilIdle()
        vm.openChat(history.id)
        vm.selectMainTab(MainTab.Assistant)
        advanceUntilIdle()
        app.preferences.setStartupPage(StartupPage.LastSession)
        vm.startNewPhoneChat()
        advanceUntilIdle()
        vm.handleSystemBack()
        advanceUntilIdle()
        assertEquals(MainTab.Assistant, vm.state.value.route.tab)
        assertEquals(history.id, app.preferences.lastSessionId)

        vm.selectMainTab(MainTab.Programming)
        vm.newProjectChat(project.id)
        advanceUntilIdle()
        assertEquals(project.id, vm.state.value.workspaceProjectId)
        vm.handleSystemBack()
        advanceUntilIdle()
        assertEquals(AppRoute.Programming, vm.state.value.route)
        assertEquals(history.id, vm.sessionListItems().single().id)
        val restarted = createViewModel(container(42))
        advanceUntilIdle()
        assertEquals(history.id, restarted.state.value.currentSessionId)
        assertEquals("历史内容", restarted.state.value.messages.single().content)
    }

    @Test
    fun clearingTheOnlyInputInANewChatRestoresThePreviousDraftAtStartup() = runTest(dispatcher) {
        val app = container(42)
        val project = app.localWorkspace.createProject("草稿项目", WorkspaceTemplate.Blank)
        val vm = createViewModel(app)
        advanceUntilIdle()
        app.preferences.setStartupPage(StartupPage.LastSession)
        vm.selectMainTab(MainTab.Programming)
        vm.newProjectChat(project.id)
        advanceUntilIdle()
        val previous = requireNotNull(vm.state.value.currentSessionId)
        vm.onDraftChange("继续这个项目")
        vm.handleSystemBack()
        vm.selectMainTab(MainTab.Assistant)
        advanceUntilIdle()
        vm.startNewPhoneChat()
        advanceUntilIdle()
        val temporary = requireNotNull(vm.state.value.currentSessionId)
        vm.onDraftChange("打错了")
        advanceUntilIdle()
        assertEquals(temporary, app.preferences.lastSessionId)
        vm.onDraftChange("")
        vm.handleSystemBack()
        advanceUntilIdle()
        assertEquals(previous, vm.sessionListItems().single().id)
        val restarted = createViewModel(container(42))
        advanceUntilIdle()
        assertEquals(previous, restarted.state.value.currentSessionId)
        assertEquals("继续这个项目", restarted.state.value.draft)
    }

    @Test
    fun projectDraftLabelsAreSearchableWithoutRenamingOrLeakingBetweenAccounts() = runTest(dispatcher) {
        val app = container(42)
        val project = app.localWorkspace.createProject("地图", WorkspaceTemplate.Blank)
        val vm = createViewModel(app)
        advanceUntilIdle()
        vm.selectMainTab(MainTab.Programming)
        for (text in listOf("MapEditor", "ColorPicker")) {
            vm.newProjectChat(project.id)
            advanceUntilIdle()
            vm.onDraftChange(text)
            vm.handleSystemBack()
            advanceUntilIdle()
        }
        val entries = vm.sessionListItems()
        assertEquals(2, entries.count { it.matchesSearch("地图") })
        val editor = entries.single { it.matchesSearch("maped") }
        assertEquals("MapEditor", editor.listTitle)
        assertEquals(SessionStore.DEFAULT_TITLE, editor.title)
        vm.openSessionItem(editor)
        advanceUntilIdle()
        assertEquals("MapEditor", vm.state.value.draft)
        assertEquals(SessionStore.DEFAULT_TITLE, (vm.state.value.route as AppRoute.Chat).title)
        vm.onDraftChange("修改草稿")
        advanceUntilIdle()
        assertEquals("修改草稿", vm.sessionListItems().single { it.id == editor.id }.listTitle)
        app.preferences.authUserId = 99
        vm.selectMainTab(MainTab.Assistant)
        advanceUntilIdle()
        assertTrue(vm.sessionListItems().none { it.draftPreview != null })
        val restored = createViewModel(container(42))
        advanceUntilIdle()
        assertEquals(setOf("修改草稿", "ColorPicker"), restored.sessionListItems().map { it.listTitle }.toSet())
    }

    @Test
    fun returningToAssistantDuringAttachmentSaveKeepsThePhotoOnlyDraft() = runTest(dispatcher) {
        val store = SettingsSessionStore(settings, dispatcher, images)
        val saving = CompletableDeferred<Unit>()
        val delayed = object : SessionStore by store {
            override suspend fun saveDraft(sessionId: String, owner: String, draft: SessionDraft) {
                if (draft.images.isNotEmpty()) saving.await()
                store.saveDraft(sessionId, owner, draft)
            }
        }
        val app = AppContainer(
            preferences = AppPreferences(settings).apply { authUserId = 42 }.withTestLogin(),
            tokenStore = InMemoryTokenStore(),
            sessionStore = delayed,
            localWorkspace = InMemoryLocalWorkspaceRepository(),
        )
        val vm = createViewModel(app)
        advanceUntilIdle()
        vm.selectMainTab(MainTab.Assistant)
        advanceUntilIdle()
        vm.startNewPhoneChat()
        advanceUntilIdle()
        val id = requireNotNull(vm.state.value.currentSessionId)
        vm.addPendingImages(listOf(MessageImage("photo", "image/png", pendingBytes = byteArrayOf(1, 2))))
        runCurrent()
        vm.handleSystemBack()
        runCurrent()
        saving.complete(Unit)
        advanceUntilIdle()
        assertEquals(MainTab.Assistant, vm.state.value.route.tab)
        assertTrue(vm.state.value.pendingImages.isEmpty())
        assertEquals(id, vm.sessionListItems().single().id)
        assertEquals(id, app.preferences.lastSessionId)
        assertContentEquals(byteArrayOf(1, 2), store.getDraft(id, "42").images.single().pendingBytes)
    }

    @Test
    fun namedConversationsKeepTheirOwnMessagesDraftsAndBackDestinationAfterRestart() = runTest(dispatcher) {
        val app = container(42)
        val store = app.sessionStore
        val vm = createViewModel(app)
        advanceUntilIdle()
        vm.selectMainTab(MainTab.Assistant)
        advanceUntilIdle()
        val first = requireNotNull(vm.state.value.currentSessionId)
        vm.renameAssistant(first, "  旅行  ")
        advanceUntilIdle()
        assertEquals("旅行", (vm.state.value.route as AppRoute.Chat).title)
        vm.onDraftChange("第一份草稿")
        vm.addPendingImages(listOf(MessageImage("photo", "image/png", pendingBytes = byteArrayOf(1, 2))))
        vm.createAssistant("  读书  ")
        vm.createAssistant("重复点击")
        advanceUntilIdle()
        val second = requireNotNull(vm.state.value.currentSessionId)
        assertNotEquals(first, second)
        assertEquals(2, store.sessions.value.size)
        assertEquals("读书", (vm.state.value.route as AppRoute.Chat).title)
        assertTrue(vm.state.value.pendingImages.isEmpty())
        assertEquals("", vm.state.value.draft)
        vm.onDraftChange("第二份草稿")
        store.upsertMessage(LocalMessage("book", second, ChatRole.User, "书单", MessageStatus.Complete, 1))
        store.upsertMessage(LocalMessage("trip", first, ChatRole.Assistant, "行程", MessageStatus.Complete, 2))
        advanceUntilIdle()
        assertEquals("书单", vm.state.value.messages.single().content)
        vm.switchAssistant(first)
        assertTrue(vm.state.value.messages.isEmpty())
        advanceUntilIdle()
        assertEquals("行程", vm.state.value.messages.single().content)
        assertEquals("第一份草稿", vm.state.value.draft)
        assertContentEquals(byteArrayOf(1, 2), vm.state.value.pendingImages.single().pendingBytes)
        vm.switchAssistant(second)
        vm.switchAssistant(first)
        vm.switchAssistant(second)
        advanceUntilIdle()
        assertEquals("第二份草稿", vm.state.value.draft)
        assertTrue(vm.state.value.backStack.isEmpty())
        vm.startNewPhoneChat()
        advanceUntilIdle()
        val ordinary = requireNotNull(vm.state.value.currentSessionId)
        vm.onDraftChange("普通对话")
        vm.handleSystemBack()
        advanceUntilIdle()
        assertEquals(second, vm.state.value.currentSessionId)
        assertEquals(MainTab.Assistant, vm.state.value.route.tab)
        assertEquals(ordinary, vm.sessionListItems().single().id)
        vm.handleSystemBack()
        assertEquals(MainTab.Assistant, vm.state.value.route.tab)
        assertFalse(vm.state.value.canNavigateBack)
        vm.openSessionItem(vm.sessionListItems().single())
        advanceUntilIdle()
        assertEquals(ordinary, app.preferences.lastSessionId)

        val restarted = createViewModel(container(42))
        advanceUntilIdle()
        restarted.selectMainTab(MainTab.Assistant)
        advanceUntilIdle()
        assertEquals(second, restarted.state.value.currentSessionId)
        assertEquals("书单", restarted.state.value.messages.single().content)
        assertEquals("第二份草稿", restarted.state.value.draft)
        assertTrue(restarted.state.value.pendingImages.isEmpty())
        restarted.switchAssistant(first)
        advanceUntilIdle()
        assertEquals("旅行", (restarted.state.value.route as AppRoute.Chat).title)
        assertEquals("第一份草稿", restarted.state.value.draft)
        assertEquals("photo", restarted.state.value.pendingImages.single().id)
    }

    @Test
    fun signedInSelectionsRejectLegacyForeignAndOrdinaryTargets() = runTest(dispatcher) {
        val firstAccount = container(8)
        val legacy = firstAccount.sessionStore.createSession("旧版本机", assistantOwnerId = 0)
        val first = createViewModel(firstAccount)
        advanceUntilIdle()
        first.selectMainTab(MainTab.Assistant)
        advanceUntilIdle()
        first.createAssistant("第一个账号")
        advanceUntilIdle()
        val firstId = requireNotNull(first.state.value.currentSessionId)
        first.onDraftChange("第一个账号的草稿")
        advanceUntilIdle()

        val account = container(7)
        val history = account.sessionStore.createSession(title = "助理")
        val vm = createViewModel(account)
        advanceUntilIdle()
        vm.selectMainTab(MainTab.Assistant)
        advanceUntilIdle()
        val own = requireNotNull(vm.state.value.currentSessionId)
        vm.createAssistant("  ")
        vm.renameAssistant(own, " ")
        for (invalid in listOf(legacy.id, firstId, history.id, "missing")) {
            vm.switchAssistant(invalid)
            vm.renameAssistant(invalid, "错误修改")
        }
        advanceUntilIdle()
        assertEquals(own, vm.state.value.currentSessionId)
        assertEquals("", vm.state.value.draft)
        assertEquals(1, account.sessionStore.sessions.value.count { it.assistantOwnerId == 7L })
        assertEquals("助理", account.sessionStore.getSession(own)?.title)
        assertEquals("助理", vm.sessionListItems().single().title)
        assertEquals("第一个账号", account.sessionStore.getSession(firstId)?.title)
        val reopened = createViewModel(container(8))
        advanceUntilIdle()
        reopened.selectMainTab(MainTab.Assistant)
        advanceUntilIdle()
        assertEquals(firstId, reopened.state.value.currentSessionId)
        assertEquals("第一个账号的草稿", reopened.state.value.draft)
    }

    @Test
    fun changingAccountWhileAssistantIsVisibleNeverResavesTheOldDraftUnderTheNewOwner() = runTest(dispatcher) {
        val app = container(7)
        val vm = createViewModel(app)
        advanceUntilIdle()
        vm.selectMainTab(MainTab.Assistant)
        advanceUntilIdle()
        val original = requireNotNull(vm.state.value.currentSessionId)
        vm.onDraftChange("账号七的草稿")
        vm.createAssistant("尚未开始创建")
        app.preferences.authUserId = 8
        vm.selectMainTab(MainTab.Assistant)
        advanceUntilIdle()
        assertNotEquals(original, vm.state.value.currentSessionId)
        assertEquals(2, app.sessionStore.sessions.value.size)
        assertEquals("", vm.state.value.draft)
        assertEquals("", app.sessionStore.getDraft(original, "8").text)
        assertEquals("账号七的草稿", app.sessionStore.getDraft(original, "7").text)
        app.preferences.authUserId = 7
        vm.selectMainTab(MainTab.Assistant)
        advanceUntilIdle()
        assertEquals(original, vm.state.value.currentSessionId)
        assertEquals("账号七的草稿", vm.state.value.draft)
    }

    @Test
    fun leavingDuringCreationKeepsThePreviousSelectionAndTheNewEmptyAssistant() = runTest(dispatcher) {
        val app = container(3)
        val vm = createViewModel(app)
        advanceUntilIdle()
        vm.selectMainTab(MainTab.Assistant)
        advanceUntilIdle()
        val previous = vm.state.value.currentSessionId
        vm.createAssistant("稍后继续")
        vm.selectMainTab(MainTab.Programming)
        advanceUntilIdle()
        assertEquals(AppRoute.Programming, vm.state.value.route)
        vm.selectMainTab(MainTab.Assistant)
        advanceUntilIdle()
        assertEquals(previous, vm.state.value.currentSessionId)
        val created = app.sessionStore.sessions.value.single { it.title == "稍后继续" }
        vm.switchAssistant(created.id)
        vm.handleSystemBack()
        advanceUntilIdle()
        assertEquals(MainTab.Assistant, vm.state.value.route.tab)
        assertFalse(vm.state.value.canNavigateBack)
        assertEquals(created.id, app.sessionStore.selectedAssistant(3)?.id)
        assertTrue(vm.sessionListItems().isEmpty())
    }
}
