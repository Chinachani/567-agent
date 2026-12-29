package org.agent567.android.ui

import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.NavigationDrawerItem
import androidx.compose.material3.rememberDrawerState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ChatBubbleOutline
import androidx.compose.material.icons.filled.Extension
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.TaskAlt
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Icon
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.ui.graphics.BlurEffect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TileMode
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.Alignment
import androidx.compose.foundation.shape.RoundedCornerShape
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.distinctUntilChanged
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.key
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewmodel.CreationExtras
import androidx.lifecycle.viewmodel.compose.viewModel
import org.agent567.android.app.AppContainer
import org.agent567.android.ui.auth.LoginScreen
import org.agent567.android.ui.chat.SessionWorkbenchDialog
import org.agent567.android.ui.chat.ChatContextSheet
import org.agent567.android.ui.chat.ChatScreen
import org.agent567.android.ui.components.LoadingBlock
import org.agent567.android.ui.components.LocalTourTarget
import org.agent567.android.ui.components.MobileTourHost
import org.agent567.android.ui.components.TourStep
import org.agent567.android.ui.components.tourTarget
import org.agent567.android.ui.components.Agent567BottomBar
import org.agent567.android.ui.components.Agent567NavigationRail
import org.agent567.android.ui.connect.DeviceDetailScreen
import org.agent567.android.ui.connect.withDistinctDeviceNames
import org.agent567.android.ui.connect.DiscoverConnectScreen
import org.agent567.android.ui.connect.NewConversationScreen
import org.agent567.android.ui.programming.ProgrammingScreen
import org.agent567.android.ui.i18n.Str
import org.agent567.android.ui.me.AccountBalance
import org.agent567.android.ui.me.MeScreen
import org.agent567.android.ui.me.PlanScreen
import org.agent567.android.ui.me.SettingsScreen
import org.agent567.android.ui.me.SettingsSection
import org.agent567.android.ui.me.AboutScreen
import org.agent567.android.ui.updates.AppUpdateDialog
import org.agent567.android.ui.updates.hasDownloadFor
import org.agent567.android.ui.updates.rememberUpdateDownloadActions
import org.agent567.android.ui.navigation.AppRoute
import org.agent567.android.ui.navigation.ChatSurface
import org.agent567.android.ui.theme.agent567Extra
import org.agent567.android.ui.navigation.MainTab
import org.agent567.android.ui.navigation.PlatformBackHandler
import org.agent567.android.ui.navigation.tab
import org.agent567.android.domain.device.SessionListItem
import org.agent567.android.ui.sessions.listTitle
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Tune
import org.agent567.android.ui.sessions.SessionsScreen
import org.agent567.android.ui.toolbox.ToolboxScreen
import org.agent567.android.ui.followup.TaskCenterScreen
import org.agent567.android.ui.extensions.ExtensionsScreen
import org.agent567.android.domain.workspace.termuxInstallCommand
import org.agent567.android.ui.workspace.WorkspaceScreen
import org.agent567.android.ui.theme.Agent567Theme
import kotlin.reflect.KClass

val LocalAppContainer =
    staticCompositionLocalOf<AppContainer> {
        error("AppContainer not provided")
    }

private class AppViewModelFactory(
    private val container: AppContainer,
) : ViewModelProvider.Factory {
    @Suppress("UNCHECKED_CAST")
    override fun <T : ViewModel> create(
        modelClass: KClass<T>,
        extras: CreationExtras,
    ): T = AppViewModel(container) as T
}

@Composable
fun RootApp(
    container: AppContainer = LocalAppContainer.current,
    pairingInvite: String? = null,
    onPairingInviteHandled: () -> Unit = {},
    notificationSessionId: String? = null,
    notificationAction: String? = null,
    onNotificationHandled: () -> Unit = {},
    sharedContent: org.agent567.android.domain.session.SharedDraftContent? = null,
    onSharedTextHandled: (String) -> Unit = {},
    pendingWorkspaceDirectoryUri: String? = null,
    onWorkspaceDirectoryHandled: (String) -> Unit = {},
    onRequestWorkspaceDirectory: () -> Unit = {},
    onCopyTermuxCommand: (String) -> Unit = {},
    onOpenTermux: () -> Unit = {},
) {
    val vm: AppViewModel =
        viewModel(factory = remember(container) { AppViewModelFactory(container) })
    val state by vm.state.collectAsState()
    org.agent567.android.ui.notifications.ChatTransferLifecycle(remember(vm) {
        vm.state.map { it.runningSessionIds.isNotEmpty() || it.contextBusy }.distinctUntilChanged()
    })
    val readingChat = when (val page = state.route) {
        is AppRoute.Chat -> page
        is AppRoute.DeviceDetail, is AppRoute.DeviceCapabilities ->
            (state.backStack.lastOrNull { it !is AppRoute.DeviceDetail } as? AppRoute.Chat)
                ?.takeIf { it.surface == ChatSurface.Desktop }
        else -> null
    }
    // Keep the reader across tab changes. When history arrives, measure from the footer on the first frame.
    val readingPosition = key(state.currentSessionId, state.messages.isNotEmpty()) {
        val footer = state.messages.size + if (state.desktopHistoryLoading) 1 else 0
        org.agent567.android.ui.chat.rememberChatReadingPosition(footer)
    }
    val taskNotifications = org.agent567.android.ui.notifications.rememberTaskNotificationActions(vm.taskNotifications)
    val appUpdates by vm.appUpdates.collectAsState()
    val updateDownloads = rememberUpdateDownloadActions(state.downloadSource, state.customDownloadPrefix)
    val sessions by vm.sessions.collectAsState()
    val sessionItems by vm.sessionListItems.collectAsState()
    val taskResults by vm.taskResults.collectAsState()
    val taskResultsNotice by vm.taskResultsNotice.collectAsState()
    val taskResultsLoading by vm.taskResultsLoading.collectAsState()

    val updateLifecycle = androidx.lifecycle.compose.LocalLifecycleOwner.current
    androidx.compose.runtime.DisposableEffect(updateLifecycle, state.bootstrapped) {
        var backgrounded = false
        val observer = androidx.lifecycle.LifecycleEventObserver { _, event ->
            if (event == androidx.lifecycle.Lifecycle.Event.ON_STOP) {
                backgrounded = true
                vm.flushComposerDrafts()
                vm.flushWorkspaceCommands()
            }
            if (event == androidx.lifecycle.Lifecycle.Event.ON_START && backgrounded) {
                backgrounded = false
                vm.recoverConnections()
            }
            if (vm.state.value.mainAccessGranted && event == androidx.lifecycle.Lifecycle.Event.ON_RESUME) {
                vm.checkAppUpdateAutomatically()
                vm.refreshTermuxInstall()
                if (vm.state.value.route == AppRoute.Workspace) {
                    vm.inspectTermux()
                    vm.readTermuxResult()
                }
            }
        }
        updateLifecycle.lifecycle.addObserver(observer)
        onDispose { updateLifecycle.lifecycle.removeObserver(observer) }
    }

    val visibleLifecycle = androidx.lifecycle.compose.LocalLifecycleOwner.current
    androidx.compose.runtime.DisposableEffect(visibleLifecycle, vm) {
        vm.taskNotifications.foreground = visibleLifecycle.lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.STARTED)
        val observer = androidx.lifecycle.LifecycleEventObserver { _, _ -> vm.taskNotifications.foreground = visibleLifecycle.lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.STARTED) }
        visibleLifecycle.lifecycle.addObserver(observer)
        onDispose { visibleLifecycle.lifecycle.removeObserver(observer); vm.taskNotifications.foreground = false }
    }
    LaunchedEffect(notificationSessionId, state.mainAccessGranted) {
        if (state.mainAccessGranted && notificationSessionId != null) { vm.openTaskNotification(notificationSessionId, notificationAction); taskNotifications.dismiss(notificationSessionId); onNotificationHandled() }
    }
    LaunchedEffect(sharedContent?.id, state.mainAccessGranted) {
        if (state.mainAccessGranted && sharedContent != null) {
            vm.openSharedContent(sharedContent)
            onSharedTextHandled(sharedContent.id)
        }
    }
    LaunchedEffect(pendingWorkspaceDirectoryUri, state.mainAccessGranted) {
        if (state.mainAccessGranted && pendingWorkspaceDirectoryUri != null) {
            vm.attachWorkspaceDirectory(pendingWorkspaceDirectoryUri)
            onWorkspaceDirectoryHandled(pendingWorkspaceDirectoryUri)
        }
    }
    LaunchedEffect(state.currentSessionId, state.route) {
        if (state.route is AppRoute.Chat) state.currentSessionId?.let(taskNotifications::dismiss)
    }

    PlatformBackHandler(
        enabled = state.mainAccessGranted && state.canNavigateBack,
        onBack = vm::handleSystemBack,
    )

    LaunchedEffect(state.mainAccessGranted, state.route.tab) {
        if (state.mainAccessGranted) vm.checkAppUpdateAutomatically()
    }

    LaunchedEffect(pairingInvite, state.mainAccessGranted) {
        if (pairingInvite != null && state.mainAccessGranted) {
            vm.handlePairingInvite(pairingInvite)
            onPairingInviteHandled()
        }
    }

    LaunchedEffect(state.route) {
        if (state.mainAccessGranted) (state.route as? AppRoute.DeviceCapabilities)?.let { vm.refreshToolbox(it.deviceId) }
    }

    CompositionLocalProvider(LocalMotionEnabled provides state.motionEnabled) {
    Agent567Theme(themeMode = state.themeMode) {
        if (!state.bootstrapped || state.route is AppRoute.Boot) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                LoadingBlock()
            }
            return@Agent567Theme
        }

        Box(Modifier.fillMaxSize().background(MaterialTheme.agent567Extra.pageBackground)) {
            if (state.serviceRoutePickerOpen) org.agent567.android.ui.components.ServiceRoutePickerDialog(
                serverUrl = state.serverUrl,
                pending = state.serviceRoutePending,
                results = state.serviceRouteResults,
                changed = state.serviceRouteChanged,
                catalog = state.serviceRouteCatalog,
                refreshing = state.serviceRouteCatalogRefreshing,
                onRefresh = { vm.refreshServiceRouteCatalog(true) },
                onAction = vm::checkServiceRoute,
                onClose = { vm.setServiceRoutePickerOpen(false) },
            )
            // Keep the entire workspace, including dialogs and restored navigation, behind sign-in.
            if (!state.mainAccessGranted || state.route == AppRoute.Login) {
                LoginScreen(
                    serverUrl = state.serverUrl,
                    serviceRoutes = state.serviceRouteCatalog.routes,
                    onOpenServiceRoute = { vm.setServiceRoutePickerOpen(true) },
                    loading = state.authLoading,
                    loadingText = if (state.loggingOut) "正在退出登录…" else Str.loggingIn,
                    error = state.authError,
                    loginModeEmail = state.loginModeEmail,
                    passwordVisible = state.passwordVisible,
                    onToggleMode = vm::setLoginModeEmail,
                    onTogglePassword = vm::setPasswordVisible,
                    onLogin = vm::login,
                    onClearError = vm::clearAuthError,
                    onBack = if (state.mainAccessGranted) vm::navigateBackFromSecondary else null,
                    onSendVerification = vm::sendVerificationCode,
                    onRegister = { u, p, e, c, a -> vm.register(u, p, e, c, a) { _, _ -> } },
                )
                return@Box
            }
            if (state.sharedContentToPlace != null) org.agent567.android.ui.components.SharedTextDestinationSheet(
                sessions = sessionItems.filter { item -> sessions.any { it.id == item.id } },
                currentSessionId = state.currentSessionId,
                files = state.sharedContentToPlace?.files?.map { it.fileName }.orEmpty(),
                error = state.sharedContentError,
                busy = state.sharedContentBusy,
                queued = state.sharedContentQueued,
                hasContent = state.sharedContentToPlace?.let { it.text.isNotBlank() || it.files.isNotEmpty() } == true,
                onChoose = vm::placeSharedText,
                onDismiss = vm::dismissSharedText,
            )
            val taskCount = (if (state.pendingQuestion != null) 1 else 0) + state.devices.count {
                it.activeConversation?.status in setOf("waiting", "running", "failed", "interrupted")
            }
            val drawerScroll = rememberScrollState()
            val programmingState = key(state.user?.id, state.workspaceExternalRootUri) { rememberSaveableStateHolder() }
            MobileTourHost(
                preferences = container.preferences,
                route = state.route,
                interrupted = state.pendingQuestion != null || state.sharedContentToPlace != null || state.loggingOut ||
                    notificationSessionId != null || pairingInvite != null || state.serviceRoutePickerOpen,
            ) { page, preview, replayGuide ->
            MobileNavigationFrame(
                selected = if (page == AppRoute.RemoteDevices && state.backStack.isNotEmpty() && page == state.route) null else page.tab,
                onSelect = vm::selectMainTab,
                attentionCount = taskCount,
                showLabels = state.showBottomNavLabels,
                drawer = { close ->
                    WorkspaceDrawer(vm, state, sessionItems, taskCount, drawerScroll, close)
                },
            ) { openDrawer ->
                when (val route = page) {
                    AppRoute.Boot, AppRoute.Login -> Unit
                    AppRoute.Sessions ->
                        SessionsScreen(
                            sessions = sessionItems,
                            taskCount = taskCount,
                            onOpenTaskCenter = vm::openTaskCenter,
                            query = state.sessionQuery,
                            filterIndex = state.sessionFilterIndex,
                            desktopSessionsLoading = state.desktopSessionsLoading,
                            desktopSessionsError = state.desktopSessionsError,
                            desktopSessionsWarning = state.desktopSessionsWarning,
                            operationError = state.sessionDeletionError?.message,
                            onDismissOperationError = vm::clearSessionDeletionError,
                            onRetryOperation = vm::retryFailedSessionDeletion,
                            onRefreshDesktopSessions = vm::refreshDesktopSessions,
                            onRefreshSessions = vm::refreshSessions,
                            onQueryChange = vm::setSessionQuery,
                            onFilterChange = vm::setSessionFilter,
                            onNewConversation = vm::startFromSessionList,
                            onRenameSession = vm::renameSession,
                            onDeleteSession = vm::deleteSession,
                            confirmBeforeDelete = state.confirmBeforeDelete,
                            onOpenSession = vm::openSessionItem,
                            onOpenDrawer = openDrawer,
                        )
                    AppRoute.Programming -> programmingState.SaveableStateProvider("projects") {
                        ProgrammingScreen(
                            projects = state.workspaceProjects,
                            selectedProjectId = state.workspaceProjectId,
                            onOpenWorkspace = vm::openWorkspace,
                            onOpenProject = vm::openProjectWorkspace,
                            sessions = sessionItems,
                            runningSessionIds = state.runningSessionIds,
                            onNewProjectChat = vm::newProjectChat,
                            onOpenSession = vm::openSessionItem,
                            onRenameSession = vm::renameSession,
                            onDeleteSession = vm::deleteSession,
                            confirmBeforeDelete = state.confirmBeforeDelete,
                            operationError = state.sessionDeletionError?.message,
                            onDismissOperationError = vm::clearSessionDeletionError,
                            onRetryOperation = vm::retryFailedSessionDeletion,
                            onCreateProject = vm::createWorkspaceProject,
                            projectError = state.workspaceError,
                            onOpenDrawer = openDrawer,
                        )
                    }
                    AppRoute.ModelGroups ->
                        org.agent567.android.ui.components.ModelGroupsScreen(
                            loggedIn = state.user != null,
                            availableGroups = state.available567Groups,
                            activeChatGroup = state.active567Group,
                            activeImageGroup = state.activeImageGroup,
                            imageGenEnabled = state.imageGenEnabled,
                            catalogLoading = state.catalogLoading,
                            directoryUnavailable = state.groupDirectoryUnavailable,
                            onRetryCatalog = vm::retryGroupCatalog,
                            onSignIn = vm::loginForGroupSelection,
                            onApply = vm::applyGroupWizard,
                            onBack = vm::navigateBackFromSecondary,
                        )
                    AppRoute.Me ->
                        MeScreen(
                            billingRepository = container.client.subscription,
                            hasUpdate = appUpdates.result?.hasUpdate == true,
                            serverUrl = state.serverUrl,
                            serviceRoutes = state.serviceRouteCatalog.routes,
                            onOpenServiceRoute = { vm.setServiceRoutePickerOpen(true) },
                            user = state.user,
                            themeMode = state.themeMode,
                            subscription = state.subscription,
                            activeGroup = state.active567Group,
                            onlineDeviceCount =
                                state.devices.count {
                                    it.status == org.agent567.android.domain.device.DeviceStatus.Online
                                },
                            onRefreshQuota = vm::refreshQuota,
                            quotaRefreshing = state.quotaRefreshing,
                            accountVerifying = state.accountVerifying,
                            accountVerificationMessage = state.accountVerificationMessage,
                            onOpenPlan = vm::openPlan,
                            onOpenSettings = vm::openSettings,
                            onOpenDataSettings = vm::openDataSettings,
                            onThemeMode = vm::setThemeMode,
                            onOpenDevices = vm::openRemoteDevices,
                            onOpenAbout = vm::openAbout,
                            onOpenAccount = vm::openAccount,
                            onTopupWithKey = vm::topupWithKey,
                            onCreatePayOrder = vm::createPayOrder,
                            onReplayGuide = replayGuide,
                            activeImageGroup = state.activeImageGroup,
                            imageGenEnabled = state.imageGenEnabled,
                            onOpenModelGroups = vm::openModelGroups,
                            onBack = vm::navigateBackFromSecondary,
                        )
                    AppRoute.TaskCenter ->
                        TaskCenterScreen(
                            results = taskResults,
                            resultsNotice = taskResultsNotice,
                            resultsLoading = taskResultsLoading,
                            onOpenResult = vm::openTaskResult,
                            devices = state.devices.withDistinctDeviceNames(),
                            sessions = sessionItems,
                            pendingQuestion = state.pendingQuestion,
                            currentSessionId = state.currentSessionId,
                            isStreaming = state.isStreaming || state.contextBusy,
                            runningSessionIds = state.runningSessionIds,
                            onOpenDevice = vm::openDeviceDetail,
                            loading = state.desktopSessionsLoading,
                            error = state.desktopSessionsError,
                            warning = state.desktopSessionsWarning,
                            onBack = vm::navigateBackFromSecondary,
                            onRefresh = vm::refreshTaskCenter,
                            onOpenSession = { sessionId ->
                                val item = sessionItems.firstOrNull { it.id == sessionId }
                                if (item != null) vm.openSessionItem(item) else vm.openChat(sessionId)
                            },
                            onOpenDesktopSession = { deviceId, remoteSessionId, title -> vm.openDesktopSession(remoteSessionId, title, deviceId) },
                        )
                    AppRoute.RemoteDevices ->
                        DiscoverConnectScreen(
                            onOpenDrawer = openDrawer,
                            onBack = if (openDrawer == null) vm::navigateBackFromSecondary else null,
                            onContinueDesktopSession = { deviceId, sessionId ->
                                taskNotifications.requestPermission()
                                vm.continueDesktopConversation(deviceId, sessionId)
                            },
                            devices = state.devices,
                            channelIndex = state.discoverChannelIndex,
                            onChannelChange = vm::setDiscoverChannel,
                            onOpenDevice = vm::openDeviceDetail,
                            onConnectManual = vm::connectDesktop,
                            onUseCloud = vm::openCloudConversation,
                            remoteConnecting = state.remoteConnecting,
                            identityWarnings = state.desktopIdentityWarnings,
                            errorDeviceId = state.remoteErrorDeviceId,
                            error = state.remoteError,
                            onClearError = vm::clearRemoteError,
                        )
                    is AppRoute.DeviceDetail -> {
                        val device = state.devices.withDistinctDeviceNames().firstOrNull { it.id == route.deviceId }
                        if (device == null) {
                            org.agent567.android.ui.connect.DeviceDetailRecovery(
                                connecting = state.remoteConnecting || state.devices.any { it.status == org.agent567.android.domain.device.DeviceStatus.Connecting },
                                onBack = vm::navigateBackFromSecondary,
                            )
                        } else {
                            DeviceDetailScreen(
                                device = device,
                                autoRequestDesktopScreen = readingChat == null && state.autoRequestDesktopScreen,
                                identityWarning = device.id in state.desktopIdentityWarnings,
                                onBack = vm::navigateBackFromSecondary,
                                onDisconnect = { vm.disconnectDesktop(device.id) },
                                onReconnect = { vm.reconnectDesktop(device.id) },
                                onNewChat = { vm.startDesktopConversation(device.id) },
                                onOpenCapabilities = { vm.openDeviceCapabilities(device.id) },
                            )
                        }
                    }
                    is AppRoute.DeviceCapabilities -> {
                        val device = state.devices.withDistinctDeviceNames().firstOrNull { it.id == route.deviceId }
                        ToolboxScreen(
                            title = "电脑端能力管理",
                            abilities = if (state.toolboxDeviceId == route.deviceId) state.toolboxAbilities else emptyList(),
                            query = state.toolboxQuery,
                            loading = state.toolboxDeviceId != route.deviceId || state.toolboxLoading,
                            error = state.toolboxError.takeIf { state.toolboxDeviceId == route.deviceId },
                            onBack = vm::navigateBackFromSecondary,
                            onQueryChange = vm::setToolboxQuery,
                            onRefresh = { vm.refreshToolbox(route.deviceId) },
                            onInstall = { vm.installToolboxAbility(route.deviceId, it) },
                            onConnectDesktop = vm::openRemoteDevices,
                            deviceName = device?.name,
                            deviceStatus = device?.status ?: org.agent567.android.domain.device.DeviceStatus.Offline,
                        )
                    }
                    is AppRoute.NewConversation ->
                        NewConversationScreen(
                            devices = state.devices,
                            channelIndex = state.newConversationChannelIndex,
                            onChannelChange = vm::setNewConversationChannel,
                            onBack = vm::navigateBackFromSecondary,
                            onStartDesktop = { deviceId ->
                                vm.startDesktopConversation(deviceId)
                            },
                            onStartCloud = vm::openNewPhoneDraft,
                            onConnectDesktop = vm::openRemoteDevices,
                        )
                    is AppRoute.Chat -> {
                        // Replaying the tour over a chat must not show its history or move the reader.
                        val state = if (preview) remember { AppUiState(route = AppRoute.NewChat) } else state
                        state.retryFileSelection?.takeIf { it.sessionId == state.currentSessionId }?.let { selection ->
                            androidx.compose.runtime.key(selection) {
                                androidx.compose.runtime.DisposableEffect(selection) { onDispose { if (vm.state.value.retryFileSelection === selection) vm.cancelRetryFiles() } }
                                org.agent567.android.ui.chat.RetryFileDraftDialog(selection, vm::cancelRetryFiles) { picked -> vm.restoreRetryFiles(selection, picked) }
                            }
                        }
                        val chatModels = if (route.surface == ChatSurface.Desktop) state.desktopModels else state.models
                        val selected = if (route.surface == ChatSurface.Desktop) {
                            chatModels.firstOrNull { it.id == state.desktopSelectedModelId }
                        } else {
                            chatModels.firstOrNull { it.id == state.selectedModelId } ?: chatModels.firstOrNull()
                        }
                        val title = sessions.firstOrNull { it.id == route.sessionId }?.title?.takeIf { it.isNotBlank() }
                            ?: route.title.ifBlank { if (route.surface == ChatSurface.Cloud) Str.newConversation else Str.pairDesktop }
                        val commands = if (route.surface == ChatSurface.Cloud) {
                            val registry = vm.mobileAbilities
                            val revision by registry.changes.collectAsState()
                            remember(registry.accountKey(), revision) {
                                org.agent567.android.ui.chat.installedCommands(registry.installed())
                            }
                        } else emptyList()
                        ChatScreen(
                            installedCommands = commands,
                            composerProjectId = state.workspaceProjectId.takeIf { route.surface == ChatSurface.Cloud },
                            listProjectFiles = vm::listComposerFiles,
                            onOpenDrawer = openDrawer,
                            onNewChat = vm::startNewPhoneChat,
                            assistantAction = if (route.isAssistant && route.sessionId != null) {
                                {
                                    val owner = container.preferences.authUserId
                                    org.agent567.android.ui.chat.AssistantSessionButton(
                                        currentId = route.sessionId,
                                        sessions = remember(sessions, owner) { sessions.filter { it.assistantOwnerId == owner } },
                                        onCreate = vm::createAssistant,
                                        onSelect = vm::switchAssistant,
                                        onRename = vm::renameAssistant,
                                    )
                                }
                            } else null,
                            sessionId = state.currentSessionId,
                            readingPosition = if (preview) org.agent567.android.ui.chat.rememberChatReadingPosition() else readingPosition,
                            onViewComputer = if (route.surface == ChatSurface.Desktop && (route.deviceId != null ||
                                sessions.any { it.id == route.sessionId && it.remoteDeviceId != null })) vm::viewChatComputer else null,
                            draftHandoff = state.draftHandoff,
                            onStartDraftHandoff = if (route.surface == ChatSurface.Cloud && state.messages.any { it.conversationText.isNotBlank() }) {
                                { vm.startDraftHandoff(route.sessionId) }
                            } else null,
                            onToggleDraftHandoffMessage = vm::toggleDraftHandoffMessage,
                            onClearDraftHandoffSelection = vm::clearDraftHandoffSelection,
                            onExitDraftHandoff = vm::exitDraftHandoff,
                            onOpenDraftHandoffPreview = vm::openDraftHandoffPreview,
                            onDismissDraftHandoffPreview = vm::exitDraftHandoff,
                            onSelectDraftHandoffDevice = vm::setDraftHandoffDevice,
                            onSelectDraftHandoffTargetType = vm::setDraftHandoffTargetType,
                            onSelectDraftHandoffTargetSession = vm::setDraftHandoffTargetSession,
                            onRefreshDraftHandoffTarget = vm::refreshDraftHandoffTarget,
                            onReconnectDraftHandoff = vm::reconnectForDraftHandoff,
                            onConfirmDraftHandoff = vm::sendDraftHandoff,
                            draftHandoffDevices = state.devices,
                            draftHandoffHasSavedPairing = container.preferences.remotePairingId != null,
                            draftHandoffCurrentRemoteSessionId = sessions.firstOrNull { it.id == route.sessionId }?.remoteSessionId,
                            dictationDeviceId = route.deviceId,
                            onDictated = { snapshot, version, text -> vm.appendDictation(route, snapshot, version, text) },
                            onOpenServiceRoute = { vm.setServiceRoutePickerOpen(true) },
                            desktopServiceRoute = state.desktopServiceRoute.takeIf { state.desktopServiceRouteSessionId == state.currentSessionId },
                            workspaceProject = state.workspaceProjects.firstOrNull { it.id == state.workspaceProjectId },
                            workspaceProjects = state.workspaceProjects,
                            onSelectProject = vm::selectWorkspaceProject,
                            workspaceAiWriteEnabled = state.workspaceAiWriteEnabled,
                            workspaceAiExecuteEnabled = state.workspaceAiExecuteEnabled,
                            workspaceWebSearchEnabled = state.workspaceWebSearchEnabled,
                            onWebSearchEnabled = vm::setWorkspaceWebSearchEnabled,
                            onOpenWorkspace = vm::openWorkspace,
                            title = title,
                            surface = route.surface,
                            messages = state.messages,
                            localHistoryLoading = route.sessionId != null && !state.localHistoryReady,
                            draft = state.draft,
                            pendingImages = state.pendingImages,
                            pendingFiles = state.pendingFiles,
                            isStreaming = state.isStreaming || state.contextBusy,
                            streamingStatus = if (state.contextBusy) "compacting" else state.streamingStatus,
                            inputPredictions = state.inputPredictions,
                            inputPredictionLoading = state.inputPredictionLoading,
                            onSelectInputPrediction = vm::selectInputPrediction,
                            desktopHistoryLoading = state.desktopHistoryLoading,
                            models = chatModels,
                            selectedModel = selected,
                            modelPickerOpen = state.modelPickerOpen,
                            onSelectReasoning = if (route.surface == ChatSurface.Cloud || state.desktopReasoningSupported) vm::selectReasoningLevel else null,
                            reasoningSaving = state.reasoningSaving,
                            modelPickerNotice = state.modelPickerNotice,
                            activeGroup = state.active567Group,
                            availableGroups = state.available567Groups,
                            groupPickerOpen = state.groupPickerOpen,
                            onOpenContext = { vm.setContextPanelOpen(true) },
                            onOpenWorkbench = { vm.setWorkbenchOpen(true) },
                            onOpenGroupPicker = { vm.setGroupPickerOpen(true) },
                            onCloseGroupPicker = { vm.setGroupPickerOpen(false) },
                            onSelectGroup = vm::setActive567Group,
                            onRefreshCatalog = if (route.surface == ChatSurface.Desktop) {
                                { vm.refreshDesktopSessionModels() }
                            } else {
                                { vm.syncModelCatalog() }
                            },
                            catalogLoading = if (route.surface == ChatSurface.Desktop) state.desktopCatalogLoading else state.catalogLoading || state.modelSyncing,
                            groupDirectoryUnavailable = state.groupDirectoryUnavailable,
                            chatCatalogUnavailable = state.chatCatalogUnavailable,
                            imageCatalogUnavailable = state.imageCatalogUnavailable,
                            chatSelectionRemoved = state.chatSelectionRemoved,
                            imageSelectionRemoved = state.imageSelectionRemoved,
                            onAcknowledgeCatalog = vm::acknowledgeCatalogChange,
                            activeImageGroup = state.activeImageGroup,
                            activeImageModel = state.activeImageModel,
                            imageGenEnabled = state.imageGenEnabled,
                            imagePickerOpen = state.imagePickerOpen,
                            availableImageModels = state.availableImageModels,
                            imageGroupModelIds = state.imageGroupModelIds,
                            imageModelsLoading = state.imageModelsLoading,
                            imageGroupExpanded = state.imageGroupExpanded,
                            onOpenImagePicker = { vm.setImagePickerOpen(true) },
                            onCloseImagePicker = { vm.setImagePickerOpen(false) },
                            onToggleGroupExpanded = vm::setImageGroupExpanded,
                            onToggleImageGen = vm::setImageGenEnabled,
                            onSelectImageGroup = vm::setActiveImageGroup,
                            onSelectImageModel = vm::setActiveImageModel,
                            chatError = state.chatError,
                            pendingRemoteTurn = sessions.firstOrNull { it.id == state.currentSessionId }?.pendingRemoteTurn != null,
                            onCancelPendingRemoteTurn = vm::cancelPendingRemoteTurn,
                            onDraftChange = vm::onDraftChange,
                            onSend = { taskNotifications.requestPermission(); vm.sendMessage() },
                            queuedInputs = state.queuedInputs,
                            onQueueMessage = if (state.isStreaming && !state.contextBusy && vm.canQueueMessage()) vm::queueMessage else null,
                            onRemoveQueuedInput = vm::removeQueuedInput,
                            onResumeQueue = vm::resumeQueuedInputs,
                            onStop = { if (state.contextBusy) vm.cancelChatContextOperation() else vm.stopStreaming() },
                            onRetryAssistant = { taskNotifications.requestPermission(); vm.retryLastError(it) },
                            onContinueAssistant = { taskNotifications.requestPermission(); vm.continueLastResponse(it) },
                            onBack = vm::navigateBackFromSecondary,
                            onOpenModelPicker = { vm.setModelPicker(true) },
                            onCloseModelPicker = { vm.setModelPicker(false) },
                            onSelectModel = vm::selectModel,
                            onErrorAction = vm::handleErrorAction,
                            onDismissError = vm::clearChatError,
                            onImagesPicked = vm::addPendingImages,
                            onRemovePendingImage = vm::removePendingImage,
                            onAddPendingFile = vm::addPendingDocument,
                            onRemovePendingFile = vm::removePendingDocument,
                            pendingQuestion = state.pendingQuestion?.takeIf { it.sessionId == state.currentSessionId },
                            questionSubmitting = state.isQuestionSubmitting,
                            onToggleQuestionOption = vm::toggleQuestionOption,
                            onSubmitQuestion = vm::submitQuestion,
                            onCustomAnswer = vm::setCustomQuestionAnswer,
                        )
                        if (state.contextPanelOpen) ChatContextSheet(
                            desktop = route.surface == ChatSurface.Desktop,
                            snapshot = state.contextSnapshot,
                            loading = state.contextLoading,
                            busy = state.contextBusy,
                            hasSession = state.currentSessionId != null,
                            error = state.contextError,
                            notice = state.contextNotice,
                            onDismiss = { vm.setContextPanelOpen(false) },
                            onRefresh = vm::refreshChatContext,
                            onCompact = vm::compactChatContext,
                            onAutoChange = vm::setChatAutoCompaction,
                            onCapacityChange = vm::setChatContextCapacity,
                            onInferenceApiChange = vm::setChatInferenceApi,
                            onOpenWorkbench = { vm.setWorkbenchOpen(true) },
                            onReset = vm::resetChatContext,
                            onCancel = vm::cancelChatContextOperation,
                        )
                        if (state.workbenchOpen) {
                            val workbenchSessionId = state.currentSessionId
                            key(workbenchSessionId) { SessionWorkbenchDialog(
                                desktop = route.surface == ChatSurface.Desktop,
                                context = state.contextSnapshot?.workspace,
                                snapshot = state.workbenchSnapshot,
                                collaboration = state.projectCollaborationSnapshot,
                                collaborationLoading = state.projectCollaborationLoading,
                                collaborationError = state.projectCollaborationError,
                                detail = state.workbenchDetail,
                                messages = state.messages,
                                pendingFiles = state.pendingFiles,
                                pendingImages = state.pendingImages,
                                busy = state.contextBusy || state.isStreaming,
                                loading = state.workbenchLoading,
                                error = state.workbenchError ?: state.contextError,
                                onSaveContext = vm::updateChatContextSelection,
                                onRefresh = vm::loadSessionWorkbench,
                                onRefreshCollaboration = vm::loadProjectCollaboration,
                                onControlCollaboration = vm::controlProjectCollaboration,
                                onSelect = vm::loadSessionWorkbenchDetail,
                                onScope = vm::setPendingDocumentScope,
                                onRemoveFile = vm::removePendingDocument,
                                onRemoveImage = vm::removePendingImage,
                                readOriginal = { id -> vm.readWorkbenchAttachment(requireNotNull(workbenchSessionId), id) },
                                readThumbnail = { id -> vm.readWorkbenchThumbnail(requireNotNull(workbenchSessionId), id) },
                                listFiles = { path, offset -> vm.listSessionFiles(requireNotNull(workbenchSessionId), path, offset) },
                                readFile = { path -> vm.readSessionFile(requireNotNull(workbenchSessionId), path) },
                                saveOriginal = { file, write -> vm.saveSessionOriginal(requireNotNull(workbenchSessionId), file, write) },
                                uploadFile = { file, progress -> vm.uploadSessionFile(requireNotNull(workbenchSessionId), file, progress) },
                                onUseFilePath = { path -> vm.appendUploadedPath(requireNotNull(workbenchSessionId), path) },
                                onDismiss = { vm.setWorkbenchOpen(false) },
                            ) }
                        }
                    }
                    AppRoute.Plan -> if ((state.user?.id ?: 0) > 0) {
                        org.agent567.android.ui.me.BillingScreen(
                            requireNotNull(state.user), container.client.subscription, org.agent567.android.ui.me.BillingSection.Subscriptions,
                            vm::navigateBackFromSecondary, vm::refreshQuota,
                        )
                    } else PlanScreen(
                            subscription = state.subscription,
                            subscriptionLoadFailed = state.subscriptionLoadFailed,
                            loggedIn = state.user != null,
                            onBack = vm::navigateBackFromSecondary,
                            onRefresh = vm::refreshCatalog,
                            onLogin = vm::openLogin,
                        )
                    AppRoute.Workspace -> {
                        val displayedWorkspace = state
                        WorkspaceScreen(
                            projects = state.workspaceProjects,
                            files = state.workspaceFiles,
                            selectedProjectId = state.workspaceProjectId,
                            selectedFilePath = state.workspaceFilePath,
                            fileContent = state.workspaceEditor?.text.orEmpty(),
                            readOnlyReason = state.workspaceEditor?.readOnlyReason,
                            readingFile = state.workspaceFilePath != null && state.workspaceEditor == null,
                            loading = state.workspaceLoading,
                            saving = state.workspaceSaving,
                            error = state.workspaceError,
                            repository = container.localWorkspace,
                            previewOpen = state.workspacePreviewOpen,
                            onBack = vm::navigateBackFromSecondary,
                            onRefresh = vm::refreshWorkspace,
                            onCreateProject = vm::createWorkspaceProject,
                            onSelectProject = vm::selectWorkspaceProject,
                            onSelectFile = vm::selectWorkspaceFile,
                            onContentChange = { vm.setWorkspaceFileContent(it, displayedWorkspace) },
                            onSave = { vm.saveWorkspaceFile(displayedWorkspace) },
                            onDeleteProject = vm::deleteWorkspaceProject,
                            onPreviewChange = vm::setWorkspacePreviewOpen,
                            aiWriteEnabled = state.workspaceAiWriteEnabled,
                            onAiWriteEnabled = vm::setWorkspaceAiWriteEnabled,
                            aiExecuteEnabled = state.workspaceAiExecuteEnabled,
                            onAiExecuteEnabled = vm::setWorkspaceAiExecuteEnabled,
                            termuxInstallSource = state.termuxInstallSource,
                            onTermuxInstallSourceChange = vm::setTermuxInstallSource,
                            termuxInstallProgress = vm.termuxInstallation.collectAsState().value?.progress,
                            onRefreshTermuxInstall = vm::refreshTermuxInstall,
                            onDismissTermuxInstall = vm::dismissTermuxInstall,
                            webSearchEnabled = state.workspaceWebSearchEnabled,
                            onWebSearchEnabled = vm::setWorkspaceWebSearchEnabled,
                            externalRootUri = state.workspaceExternalRootUri,
                            onChooseExternalRoot = onRequestWorkspaceDirectory,
                            onClearExternalRoot = vm::clearWorkspaceDirectory,
                            termuxEnvironment = state.termuxEnvironment,
                            termuxCommand = state.termuxCommand,
                            termuxFallbackCommand = state.termuxFallbackCommand,
                            termuxRunning = state.termuxRunning,
                            hasTermuxRun = state.termuxRunId != null,
                            termuxOutput = state.termuxOutput,
                            onInspectTermux = vm::inspectTermux,
                            onCheckTermuxCommand = vm::checkTermuxCommand,
                            onTermuxCommandChange = { vm.setTermuxCommand(it, displayedWorkspace) },
                            onRunTermux = { vm.runTermuxCommand(displayedWorkspace) },
                            onPrepareTermuxFallback = vm::prepareTermuxFallback,
                            onReadTermuxOutput = vm::readTermuxResult,
                            onCopyTermuxCommand = onCopyTermuxCommand,
                            onOpenTermux = onOpenTermux,
                        )
                    }
                    AppRoute.Extensions ->
                        ExtensionsScreen(
                            registry = vm.mobileAbilities,
                            projectCount = state.workspaceProjects.size,
                            webSearchEnabled = state.workspaceWebSearchEnabled,
                            onWebSearchEnabled = vm::setWorkspaceWebSearchEnabled,
                            aiWriteEnabled = state.workspaceAiWriteEnabled,
                            aiExecuteEnabled = state.workspaceAiExecuteEnabled,
                            onlineDeviceCount = state.devices.count { it.status == org.agent567.android.domain.device.DeviceStatus.Online },
                            onBack = vm::navigateBackFromSecondary,
                            onOpenWorkspace = vm::openWorkspace,
                            onOpenDevices = vm::openRemoteDevices,
                            onOpenSettings = vm::openSettings,
                        )
                    AppRoute.Settings ->
                        SettingsScreen(
                            section = SettingsSection.Behavior,
                            toolRoundLimit = state.toolRoundLimit,
                            suggestedToolRounds = state.suggestedToolRounds,
                            onToolRoundLimit = vm::setToolRoundLimit,
                            startupPage = state.startupPage,
                            motionEnabled = state.motionEnabled,
                            inputPredictionEnabled = state.inputPredictionEnabled,
                            migrationBackupLimitMb = state.migrationBackupLimitMb,
                            onMigrationBackupLimitMb = vm::setMigrationBackupLimitMb,
                            onStartupPage = vm::setStartupPage,
                            onMotionEnabled = vm::setMotionEnabled,
                            onInputPredictionEnabled = vm::setInputPredictionEnabled,
                            onClearLocalData = vm::clearLocalSessions,
                            onExportMigration = vm::exportSessionMigration,
                            devices = state.devices,
                            onSendMigration = vm::sendSessionMigrationToDesktop,
                            onImportMigration = vm::importSessionMigration,
                            onBack = vm::navigateBackFromSecondary,
                            confirmBeforeDelete = state.confirmBeforeDelete,
                            onConfirmBeforeDelete = vm::setConfirmBeforeDelete,
                            autoRequestDesktopScreen = state.autoRequestDesktopScreen,
                            onAutoRequestDesktopScreen = vm::setAutoRequestDesktopScreen,
                            showBottomNavLabels = state.showBottomNavLabels,
                            onShowBottomNavLabels = vm::setShowBottomNavLabels,
                        )
                    AppRoute.SettingsData ->
                        SettingsScreen(
                            section = SettingsSection.Data,
                            startupPage = state.startupPage,
                            motionEnabled = state.motionEnabled,
                            inputPredictionEnabled = state.inputPredictionEnabled,
                            migrationBackupLimitMb = state.migrationBackupLimitMb,
                            onMigrationBackupLimitMb = vm::setMigrationBackupLimitMb,
                            onStartupPage = vm::setStartupPage,
                            onMotionEnabled = vm::setMotionEnabled,
                            onInputPredictionEnabled = vm::setInputPredictionEnabled,
                            onClearLocalData = vm::clearLocalSessions,
                            onExportMigration = vm::exportSessionMigration,
                            devices = state.devices,
                            onSendMigration = vm::sendSessionMigrationToDesktop,
                            onImportMigration = vm::importSessionMigration,
                            onBack = vm::navigateBackFromSecondary,
                            confirmBeforeDelete = state.confirmBeforeDelete,
                            onConfirmBeforeDelete = vm::setConfirmBeforeDelete,
                            autoRequestDesktopScreen = state.autoRequestDesktopScreen,
                            onAutoRequestDesktopScreen = vm::setAutoRequestDesktopScreen,
                            showBottomNavLabels = state.showBottomNavLabels,
                            onShowBottomNavLabels = vm::setShowBottomNavLabels,
                        )
                    AppRoute.Account -> org.agent567.android.ui.me.AccountScreen(
                        user = state.user,
                        repository = container.client.subscription,
                        refreshing = state.quotaRefreshing,
                        busy = state.authLoading,
                        onRefresh = vm::refreshQuota,
                        onBack = vm::navigateBackFromSecondary,
                        onLogin = vm::openLogin,
                        onLogout = vm::logout,
                        onSaveName = vm::saveProfileName,
                        onChangePassword = vm::changeProfilePassword,
                        onSendEmailCode = vm::sendProfileEmailCode,
                        onBindEmail = vm::bindProfileEmail,
                        balance = { user ->
                            AccountBalance(user, vm::refreshQuota, state.quotaRefreshing, vm::topupWithKey,
                                vm::createPayOrder, showRefresh = false, enabled = !state.authLoading,
                                repository = container.client.subscription)
                        },
                    )
                    AppRoute.About ->
                        AboutScreen(
                            onBack = vm::navigateBackFromSecondary,
                            onCheckUpdate = vm::checkAppUpdate,
                            knownUpdate = appUpdates.result?.takeIf { it.hasUpdate },
                            updateDownloads = updateDownloads,
                            downloadSource = state.downloadSource,
                            customDownloadPrefix = state.customDownloadPrefix,
                            onSaveDownloadSource = vm::setGitHubDownloadSource,
                        )
                }
            }
            }
            if (state.phoneChatOpenFailed) {
                androidx.compose.material3.AlertDialog(
                    onDismissRequest = vm::dismissPhoneChatError,
                    text = { Text(Str.phoneChatOpenFailed) },
                    confirmButton = { TextButton(onClick = vm::dismissPhoneChatError) { Text(Str.confirm) } },
                )
            } else if (appUpdates.prompt && appUpdates.result?.hasUpdate == true) {
                val update = requireNotNull(appUpdates.result)
                val download by updateDownloads.state.collectAsState()
                if (state.route == AppRoute.About || download.hasDownloadFor(update.latestVersion)) {
                    LaunchedEffect(update) { vm.dismissUpdateNotice() }
                } else {
                    AppUpdateDialog(
                        update = update,
                        onRecheck = {
                            vm.dismissUpdateNotice()
                            vm.openAbout()
                        },
                        onDownload = {
                            vm.dismissUpdateNotice()
                            updateDownloads.start(it)
                            vm.openAbout()
                        },
                        onDismiss = vm::dismissUpdateNotice,
                    )
                }
            }
            state.abilityRequest?.let { request ->
                if (state.route is AppRoute.Chat && state.currentSessionId == request.sessionId) {
                    org.agent567.android.ui.extensions.AbilityApproval(request.confirmation) { request.decision.complete(it) }
                } else {
                    LaunchedEffect(request) { request.decision.complete(false) }
                }
            }
            state.termuxInstallRequest?.let { request ->
                if (state.route is AppRoute.Chat && state.currentSessionId == request.sessionId) {
                    androidx.compose.material3.AlertDialog(
                        onDismissRequest = { request.decision.complete(false) },
                        title = { Text("在 Termux 安装 ${request.packageName}？") },
                        text = {
                            Text(
                                "安装源：${request.source.label}\n将联网下载并安装软件包及其依赖，保留现有配置。此操作会更改手机上的 Termux 环境，所有项目都可使用。\n\n" +
                                    termuxInstallCommand(request.packageName, request.source),
                                modifier = Modifier.verticalScroll(rememberScrollState()),
                            )
                        },
                        confirmButton = { TextButton(onClick = { request.decision.complete(true) }) { Text("安装") } },
                        dismissButton = { TextButton(onClick = { request.decision.complete(false) }) { Text("取消") } },
                    )
                } else {
                    LaunchedEffect(request) { request.decision.complete(false) }
                }
            }
            val pending = state.pendingQuestion
            val currentChatHasPending = state.route is AppRoute.Chat && pending?.sessionId == state.currentSessionId
            AnimatedVisibility(
                visible = pending != null && !currentChatHasPending,
                modifier = Modifier.align(Alignment.TopCenter),
                enter = fadeIn(tween(optionalMotionDuration(state.motionEnabled, 200))) + slideInVertically(tween(optionalMotionDuration(state.motionEnabled, 200))) { -it },
                exit = fadeOut(tween(optionalMotionDuration(state.motionEnabled, 180))) + slideOutVertically(tween(optionalMotionDuration(state.motionEnabled, 180))) { -it },
            ) {
                PendingQuestionNotice(
                    onOpen = {
                        pending?.let { question ->
                            val session = sessions.firstOrNull { it.id == question.sessionId }
                            vm.openChat(
                                sessionId = question.sessionId,
                                surface = ChatSurface.Desktop,
                                title = session?.title.orEmpty(),
                            )
                        }
                    },
                )
            }
        }
    }
    }
}

@Composable
private fun PendingQuestionNotice(
    modifier: Modifier = Modifier,
    onOpen: () -> Unit,
) {
    Surface(
        modifier = modifier.padding(top = 12.dp, start = 16.dp, end = 16.dp),
        shape = androidx.compose.foundation.shape.RoundedCornerShape(12.dp),
        color = MaterialTheme.colorScheme.secondaryContainer,
        tonalElevation = 3.dp,
    ) {
        TextButton(onClick = onOpen) {
            Text(Str.pendingDesktopQuestion)
        }
    }
}


@Composable
private fun WorkspaceDrawer(
    vm: AppViewModel,
    state: AppUiState,
    sessions: List<SessionListItem>,
    taskCount: Int,
    scroll: androidx.compose.foundation.ScrollState,
    close: () -> Unit,
) {
    fun go(action: () -> Unit) {
        close()
        action()
    }
    Column(Modifier.verticalScroll(scroll).padding(horizontal = 12.dp, vertical = 16.dp)) {
        Text(Str.appName, style = MaterialTheme.typography.headlineSmall, modifier = Modifier.padding(16.dp))
        NavigationDrawerItem(label = { Text(Str.newConversation) }, selected = false,
            onClick = { go(vm::openNewPhoneDraft) }, icon = { Icon(Icons.Default.Add, null) })
        NavigationDrawerItem(label = { Text(Str.sessionsTitle) }, selected = false,
            onClick = { go(vm::openSessionHistory) }, icon = { Icon(Icons.Default.History, null) })
        NavigationDrawerItem(modifier = Modifier.tourTarget(TourStep.Models), label = { Text("模型分组") }, selected = false,
            onClick = { go(vm::openModelGroups) }, icon = { Icon(Icons.Default.Tune, null) })
        NavigationDrawerItem(label = { Text(Str.taskCenterTitle) }, selected = false,
            badge = { if (taskCount > 0) Text(taskCount.toString()) },
            onClick = { go(vm::openTaskCenter) }, icon = { Icon(Icons.Default.TaskAlt, null) })
        if (sessions.isNotEmpty()) {
            Text("最近会话", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.agent567Extra.secondaryText,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp))
            sessions.take(5).forEach { item ->
                NavigationDrawerItem(
                    label = { Text(item.listTitle, maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis) },
                    selected = item.id == state.currentSessionId && state.route is AppRoute.Chat,
                    onClick = {
                        // Back from a recent chat should reveal the list the user chose it from.
                        if (state.route.tab != MainTab.Assistant) close()
                        vm.openSessionItem(item)
                    },
                    icon = { Icon(Icons.Default.ChatBubbleOutline, null) },
                )
            }
        }
        Spacer(Modifier.height(16.dp))
        NavigationDrawerItem(modifier = Modifier.tourTarget(TourStep.Settings), label = { Text(Str.me) }, selected = false,
            onClick = { go(vm::openProfile) }, icon = { Icon(Icons.Default.Settings, null) })
        NavigationDrawerItem(modifier = Modifier.tourTarget(TourStep.Abilities), label = { Text("插件与能力") }, selected = false,
            onClick = { go(vm::openExtensions) }, icon = { Icon(Icons.Default.Extension, null) })
        NavigationDrawerItem(label = { Text("关于") }, selected = false,
            onClick = { go(vm::openAbout) }, icon = { Icon(Icons.Default.Info, null) })
    }
}

@Composable
internal fun MobileNavigationFrame(
    selected: MainTab?,
    onSelect: (MainTab) -> Unit,
    attentionCount: Int = 0,
    showLabels: Boolean = true,
    drawer: @Composable (close: () -> Unit) -> Unit = {},
    content: @Composable (openDrawer: (() -> Unit)?) -> Unit,
) {
    // Keep the drawer and its close animation alive while a secondary page covers the tab.
    val showingDrawer = LocalTourTarget.current?.step?.drawer == true
    val drawerState = key(showingDrawer) { rememberDrawerState(if (showingDrawer) DrawerValue.Open else DrawerValue.Closed) }
    val scope = rememberCoroutineScope()
    if (selected == null) {
        content(null)
        return
    }
    val close: () -> Unit = { scope.launch { drawerState.close() } }
    var drawerWidthPx by remember { mutableIntStateOf(0) }
    val density = LocalDensity.current
    val blurSteps = remember(density) {
        List(9) { step ->
            val radius = with(density) { step.dp.toPx() }
            if (step == 0) null else BlurEffect(radius, radius, TileMode.Clamp)
        }
    }
    ModalNavigationDrawer(
        drawerState = drawerState,
        scrimColor = Color.Black.copy(alpha = 0.20f),
        drawerContent = {
            BoxWithConstraints {
                ModalDrawerSheet(
                    modifier = Modifier.width(minOf(maxWidth * 0.76f, 300.dp))
                        .onSizeChanged { drawerWidthPx = it.width },
                    drawerShape = RoundedCornerShape(topEnd = 22.dp, bottomEnd = 22.dp),
                ) { drawer(close) }
            }
        },
    ) {
        PlatformBackHandler(drawerState.isOpen, close)
        BoxWithConstraints(Modifier.fillMaxSize().graphicsLayer {
            // Read the offset in the draw phase so dragging never recomposes the chat.
            val offset = drawerState.currentOffset
            val fraction = if (drawerWidthPx > 0 && offset.isFinite()) (1f + offset / drawerWidthPx).coerceIn(0f, 1f) else 0f
            renderEffect = blurSteps[(fraction * blurSteps.lastIndex).toInt()]
        }) {
            // A landscape phone can be wide enough for a rail but too short for all four tabs.
            val useRail = minOf(maxWidth, maxHeight) >= 600.dp
            val typing = WindowInsets.ime.getBottom(LocalDensity.current) > 0
            Scaffold(
                contentWindowInsets = WindowInsets(0, 0, 0, 0),
                bottomBar = {
                    if (!useRail && !typing) Agent567BottomBar(selected, onSelect, showLabels, attentionCount = attentionCount)
                },
            ) { padding ->
                Row(Modifier.padding(padding).consumeWindowInsets(padding).fillMaxSize()) {
                    if (useRail) Agent567NavigationRail(selected, onSelect, attentionCount)
                    Box(Modifier.weight(1f).fillMaxSize()) {
                        content { scope.launch { drawerState.open() } }
                    }
                }
            }
        }
    }
}
