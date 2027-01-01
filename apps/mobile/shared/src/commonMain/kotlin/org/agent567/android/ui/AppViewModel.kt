package org.agent567.android.ui

import org.agent567.android.AppVersion

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.onStart
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi
import org.agent567.android.app.AppContainer
import org.agent567.android.app.StartupPage
import org.agent567.android.app.ThemeMode
import org.agent567.android.data.session.SessionMigrationBackup
import org.agent567.android.core.model.ChatRole
import org.agent567.android.core.model.AssistantReplayState
import org.agent567.android.core.model.ChatMessage
import org.agent567.android.core.model.ChatContentPart
import org.agent567.android.core.model.ChatStreamEvent
import org.agent567.android.core.model.LlmModel
import org.agent567.android.ui.chat.capabilityReference
import org.agent567.android.core.model.groupModelKind
import org.agent567.android.core.model.outputKind
import org.agent567.android.core.model.isImageOnlyGroup
import org.agent567.android.core.model.SubscriptionStatus
import org.agent567.android.core.model.TokenUsage
import org.agent567.android.core.model.User
import org.agent567.android.core.net.NetworkAvailability
import org.agent567.android.core.net.ChatNetworkLostException
import org.agent567.android.core.net.isChatNetworkLoss
import org.agent567.android.core.net.RefreshOutcome
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import org.agent567.android.domain.chat.MobileContextException
import org.agent567.android.domain.remote.connection.RemoteRequestException
import kotlinx.coroutines.TimeoutCancellationException
import org.agent567.android.domain.chat.MobileContextManager
import org.agent567.android.domain.session.ChatContextSnapshot
import org.agent567.android.domain.chat.CONTINUE_PROMPT
import org.agent567.android.domain.chat.continuationContext
import org.agent567.android.domain.chat.prepareRetryTurn
import org.agent567.android.domain.chat.MAX_DIRECT_FILE_BYTES
import org.agent567.android.domain.chat.ATTACHMENT_TOOL
import org.agent567.android.domain.chat.ChatAttachmentReader
import org.agent567.android.domain.chat.prepareAttachments
import org.agent567.android.domain.chat.resolveChatAttachments
import org.agent567.android.domain.chat.shouldClearPendingImagesOnSessionChange
import org.agent567.android.domain.conversation.RemoteSessionModelCatalog
import org.agent567.android.domain.conversation.RemotePromptFileAttachment
import org.agent567.android.domain.conversation.RemoteDesktopSessionSummary
import org.agent567.android.domain.conversation.RemoteDesktopHistoryMessage
import org.agent567.android.domain.conversation.RemoteToolboxAbility
import org.agent567.android.domain.conversation.RemoteConversationException
import org.agent567.android.domain.conversation.RemoteTurnUnresolvedException
import org.agent567.android.domain.remote.connection.RemotePairingIdentityChanged
import org.agent567.android.domain.error.ErrorMapper
import org.agent567.android.domain.error.UiError
import org.agent567.android.domain.error.UiErrorAction
import org.agent567.android.domain.remote.PairedDesktopCredentials
import org.agent567.android.domain.remote.PairingInvite
import org.agent567.android.domain.remote.parsePairingInvite
import org.agent567.android.domain.device.DesktopDevice
import org.agent567.android.domain.device.DeviceStatus
import org.agent567.android.domain.device.SessionListItem
import org.agent567.android.domain.session.ConversationOrigin
import org.agent567.android.domain.session.LocalMessage
import org.agent567.android.domain.session.PendingRemoteTurn
import org.agent567.android.domain.session.MessageImage
import org.agent567.android.domain.session.MessageStatus
import org.agent567.android.domain.session.PendingQuestion
import org.agent567.android.domain.session.ToolTrace
import org.agent567.android.domain.session.SessionDraft
import org.agent567.android.domain.session.SessionStore
import org.agent567.android.domain.session.QueuedInput
import org.agent567.android.domain.session.nowEpochMs
import org.agent567.android.data.session.MigrationBackupTooLargeException
import org.agent567.android.ui.i18n.Str
import org.agent567.android.domain.session.PendingFileAttachment
import org.agent567.android.domain.session.MessageFileAttachment
import org.agent567.android.domain.workspace.exceedsEditorLimit
import org.agent567.android.domain.workspace.WorkspaceEditorFile
import org.agent567.android.domain.workspace.LocalWorkspaceFile
import org.agent567.android.domain.workspace.LocalWorkspaceProject
import org.agent567.android.domain.workspace.WorkspaceTemplate
import org.agent567.android.domain.workspace.LocalWorkspaceToolExecutor
import org.agent567.android.domain.ability.AbilityConfirmation
import org.agent567.android.domain.ability.MobileAbilityTools
import org.agent567.android.domain.workspace.buildMobileWorkspaceAgentContext
import org.agent567.android.domain.workspace.shouldPersistMobileToolResult
import org.agent567.android.domain.workspace.defaultTermuxCommand
import org.agent567.android.domain.workspace.TermuxEnvironment
import org.agent567.android.domain.workspace.TermuxFeedback
import org.agent567.android.domain.workspace.TermuxInstallTracker
import org.agent567.android.domain.workspace.TermuxInstallSource
import org.agent567.android.domain.workspace.validateTermuxCommand
import org.agent567.android.domain.workspace.formatTermuxOutput
import org.agent567.android.ui.media.MAX_MESSAGE_IMAGE_TOTAL_BYTES
import org.agent567.android.ui.media.MAX_MESSAGE_FILE_COUNT
import org.agent567.android.ui.media.MAX_MESSAGE_FILE_TOTAL_BYTES
import org.agent567.android.ui.media.MAX_PICKED_IMAGE_COUNT
import org.agent567.android.ui.media.byteSize
import org.agent567.android.ui.media.pickedByteSize
import org.agent567.android.ui.chat.toolActivityLabel
import org.agent567.android.ui.chat.MobileSlashRequest
import org.agent567.android.ui.chat.parseMobileSlashRequest
import org.agent567.android.ui.chat.DraftHandoffState
import org.agent567.android.ui.chat.DraftHandoffSignature
import org.agent567.android.ui.chat.DRAFT_HANDOFF_MAX_MESSAGES
import org.agent567.android.ui.chat.formatDraftHandoffText
import org.agent567.android.ui.chat.isMessageSelectableForDraftHandoff
import org.agent567.android.ui.chat.newDraftHandoffIdempotencyKey
import org.agent567.android.ui.chat.validateDraftHandoffText
import org.agent567.android.domain.conversation.RemoteDraftTargetType
import org.agent567.android.ui.navigation.AppRoute
import org.agent567.android.ui.navigation.ChatSurface
import org.agent567.android.ui.navigation.MainTab
import org.agent567.android.ui.navigation.pushPage
import org.agent567.android.ui.navigation.tab
import org.agent567.android.ui.chat.resolveDraftHandoffDevice
import org.agent567.android.ui.connect.withDistinctDeviceNames
import org.agent567.android.ui.sessions.previewLabel
import kotlin.random.Random

data class DeviceSession(val deviceId: String, val summary: RemoteDesktopSessionSummary) {
    val listId: String get() = "remote:${deviceId.length}:$deviceId:${summary.id}"
}

// A first pairing can recover before we know the desktop ID. Keep its identity out of UI text and logs.
class RemoteConnectionIssue(
    val error: UiError,
    val deviceId: String? = null,
    internal val pairingId: String? = null,
)

data class AppUiState(
    val bootstrapped: Boolean = false,
    val mainAccessGranted: Boolean = false,
    val route: AppRoute = AppRoute.Boot,
    val backStack: List<AppRoute> = emptyList(),
    val themeMode: ThemeMode = ThemeMode.System,
    val startupPage: StartupPage = StartupPage.NewChat,
    val motionEnabled: Boolean = true,
    val inputPredictionEnabled: Boolean = true,
    val toolRoundLimit: Int? = null,
    val suggestedToolRounds: Int = 8,
    val workspaceAiWriteEnabled: Boolean = false,
    val workspaceAiExecuteEnabled: Boolean = false,
    val termuxInstallSource: TermuxInstallSource = TermuxInstallSource.Current,
    val workspaceWebSearchEnabled: Boolean = false,
    val autoRequestDesktopScreen: Boolean = false,
    val showBottomNavLabels: Boolean = true,
    val confirmBeforeDelete: Boolean = true,
    val migrationBackupLimitMb: Int = 50,
    val downloadSource: String = org.agent567.android.app.AppPreferences.DOWNLOAD_SOURCE_GITHUB,
    val customDownloadPrefix: String = "",
    val serverUrl: String = "",
	val serviceRoutePickerOpen: Boolean = false,
	val serviceRoutePending: org.agent567.android.core.ServiceRoute? = null,
	val serviceRouteResults: Map<org.agent567.android.core.ServiceRoute, org.agent567.android.core.ServiceRouteResult> = emptyMap(),
	val serviceRouteChanged: Boolean = false,
	val serviceRouteCatalog: org.agent567.android.core.ServiceRouteCatalog = org.agent567.android.core.ServiceRouteCatalog(),
	val serviceRouteCatalogRefreshing: Boolean = false,
    val user: User? = null,
    val subscription: SubscriptionStatus? = null,
    val subscriptionLoadFailed: Boolean = false,
    val models: List<LlmModel> = emptyList(),
    val selectedModelId: String? = null,
    val desktopModels: List<LlmModel> = emptyList(),
    val desktopSelectedModelId: String? = null,
    val desktopModelUnavailable: Boolean = false,
    val desktopReasoningSupported: Boolean = false,
    val reasoningSaving: Boolean = false,
    val modelSyncing: Boolean = false,
    val modelPickerNotice: String? = null,
    val desktopServiceRoute: String? = null,
    val desktopServiceRouteSessionId: String? = null,
    val currentSessionId: String? = null,
    val messages: List<LocalMessage> = emptyList(),
    val localHistoryReady: Boolean = false,
    val draft: String = "",
    val queuedInputs: List<QueuedInput> = emptyList(),
    val pendingImages: List<MessageImage> = emptyList(),
    val pendingFiles: List<PendingFileAttachment> = emptyList(),
    val retryFileSelection: org.agent567.android.ui.chat.RetryFileSelection? = null,
    val isStreaming: Boolean = false,
    val runningSessionIds: Set<String> = emptySet(),
    val sharedContentToPlace: org.agent567.android.domain.session.SharedDraftContent? = null,
    val sharedContentBusy: Boolean = false,
    val sharedContentQueued: Int = 0,
    val sharedContentError: String? = null,
    /** 面向用户的短状态，不透传 Desktop 内部思考文本或异常原文。 */
    val streamingStatus: String? = null,
    val inputPredictions: List<String> = emptyList(),
    val inputPredictionLoading: Boolean = false,
    val contextPanelOpen: Boolean = false,
    val contextSnapshot: ChatContextSnapshot? = null,
    val workbenchSnapshot: org.agent567.android.domain.session.SessionWorkbenchSnapshot? = null,
    val workbenchDetail: org.agent567.android.domain.session.SessionWorkbenchDetail? = null,
    val workbenchLoading: Boolean = false,
    val workbenchOpen: Boolean = false,
    val workbenchError: String? = null,
    val projectCollaborationSnapshot: org.agent567.android.domain.session.ProjectCollaborationSnapshot? = null,
    val projectCollaborationLoading: Boolean = false,
    val projectCollaborationError: String? = null,
    val contextLoading: Boolean = false,
    val contextBusy: Boolean = false,
    val contextError: String? = null,
    val contextNotice: String? = null,
    val modelPickerOpen: Boolean = false,
    val available567Groups: Map<String, org.agent567.android.core.api.ApiGroupInfoDto> = emptyMap(),
    val active567Group: String? = null,
    val groupPickerOpen: Boolean = false,
    val activeImageGroup: String? = null,
    val activeImageModel: String? = null,
    val imageGenEnabled: Boolean = true,
    val imagePickerOpen: Boolean = false,
    val availableImageModels: List<String> = emptyList(),
    val imageGroupModelIds: List<String> = emptyList(),
    val imageModelsLoading: Boolean = false,
    val imageGroupExpanded: Boolean = false,
    val remoteConnecting: Boolean = false,
    val desktopSessionsLoading: Boolean = false,
    val desktopSessionsError: String? = null,
    val desktopSessionsWarning: String? = null,
    /** 配对与设备管理错误，只在连接相关页面展示。 */
    val remoteIssue: RemoteConnectionIssue? = null,
    val desktopIdentityWarnings: Set<String> = emptySet(),
    val sessionDeletionError: UiError? = null,
    val phoneChatOpenFailed: Boolean = false,
    /** 当前聊天的错误提示；切换会话时清空，后台任务不得写入。 */
    val chatError: UiError? = null,
    val authError: UiError? = null,
    val authLoading: Boolean = false,
    val loggingOut: Boolean = false,
    val loginModeEmail: Boolean = false,
    val catalogLoading: Boolean = false,
    val groupDirectoryUnavailable: Boolean = false,
    val chatCatalogUnavailable: Boolean = false,
    val imageCatalogUnavailable: Boolean = false,
    val chatSelectionRemoved: String? = null,
    val imageSelectionRemoved: String? = null,
    val desktopCatalogLoading: Boolean = false,
    val accountVerifying: Boolean = false,
    val accountVerificationMessage: String? = null,
    val quotaRefreshing: Boolean = false,
    val passwordVisible: Boolean = false,
    val sessionQuery: String = "",
    val topupDialogOpen: Boolean = false,
    val topupLoading: Boolean = false,
    val topupMessage: String? = null,
    val sessionFilterIndex: Int = 0,
    val discoverChannelIndex: Int = 1,
    /** New conversations start in the phone-direct channel. Desktop pairing remains selectable. */
    val newConversationChannelIndex: Int = 1,
    val devices: List<DesktopDevice> = emptyList(),
    val toolboxDeviceId: String? = null,
    val toolboxAbilities: List<RemoteToolboxAbility> = emptyList(),
    val toolboxLoading: Boolean = false,
    val toolboxError: String? = null,
    val toolboxQuery: String = "",
    val remoteDesktopSessions: List<DeviceSession> = emptyList(),
    val desktopHistoryLoading: Boolean = false,
    val pendingQuestion: PendingQuestion? = null,
    val isQuestionSubmitting: Boolean = false,
    val draftHandoff: DraftHandoffState = DraftHandoffState(),
    val workspaceProjects: List<LocalWorkspaceProject> = emptyList(),
    val workspaceFiles: List<LocalWorkspaceFile> = emptyList(),
    val workspaceProjectId: String? = null,
    val workspaceFilePath: String? = null,
    val workspaceEditor: WorkspaceEditorFile? = null,
    val workspaceLoading: Boolean = false,
    val workspaceLoaded: Boolean = false,
    val workspaceSaving: Boolean = false,
    val workspacePreviewOpen: Boolean = false,
    val workspaceError: String? = null,
    val workspaceExternalRootUri: String? = null,
    val termuxEnvironment: TermuxEnvironment = TermuxEnvironment(false, false, "尚未检查 Termux"),
    internal val workspaceCommandDrafts: Map<String, String> = emptyMap(),
    val termuxFallbackCommand: String = "",
    val termuxRunning: Boolean = false,
    val termuxRunId: String? = null,
    val termuxOutput: TermuxFeedback = TermuxFeedback(),
    val termuxInstallRequest: TermuxInstallRequest? = null,
    val abilityRequest: MobileAbilityRequest? = null,
) {
    val remoteError: UiError? get() = remoteIssue?.error
    val remoteErrorDeviceId: String? get() = remoteIssue?.deviceId

    internal fun commandDraftKey(projectId: String) = "$projectId@${workspaceExternalRootUri.orEmpty()}"

    val termuxCommand: String
        get() {
            val project = workspaceProjects.firstOrNull { it.id == workspaceProjectId } ?: return ""
            return workspaceCommandDrafts[commandDraftKey(project.id)] ?: defaultTermuxCommand(project.template, workspaceFiles)
        }
}

class MobileAbilityRequest internal constructor(val sessionId: String, internal val confirmation: AbilityConfirmation) {
    internal val decision = CompletableDeferred<Boolean>()
}

class TermuxInstallRequest(val sessionId: String, val packageName: String, val source: TermuxInstallSource) {
    internal val decision = CompletableDeferred<Boolean>()
}

val AppUiState.canNavigateBack: Boolean
    get() = backStack.isNotEmpty() || (route.tab == null && route != AppRoute.Boot && route != AppRoute.Login) ||
        imagePickerOpen || groupPickerOpen || modelPickerOpen || workbenchOpen || contextPanelOpen || draftHandoff.selectionMode

private val AppUiState.draftKey: String?
    get() = currentSessionId ?: SessionStore.NEW_CHAT_DRAFT.takeIf {
        route == AppRoute.NewChat || route !is AppRoute.Chat && backStack.lastOrNull() == AppRoute.NewChat
    }

private fun SessionDraft.hasContent() =
    text.isNotEmpty() || images.isNotEmpty() || files.isNotEmpty() || queue.isNotEmpty()


private data class PreferenceSnapshot(
    val theme: ThemeMode,
    val server: String,
    val startupPage: StartupPage,
    val motion: Boolean,
    val confirmDelete: Boolean,
)

private const val STREAMING_UI_THROTTLE_MS = 70L
private const val STREAMING_DISK_CHECKPOINT_MS = 1_000L
private const val STREAMING_PERSIST_INTERVAL_MS = 1_000L
private const val NEW_SESSION_SEND_RESERVATION = "__new-session-send__"
private const val REMOTE_GENERATED_IMAGE_CHUNK_BYTES = 48 * 1024
private const val REMOTE_GENERATED_IMAGE_MAX_BYTES = 12 * 1024 * 1024
private const val MAX_ASSISTANT_MESSAGE_CHARS = 1_000_000
private const val RECOVERY_TRUNCATION_NOTICE = "\n\n[恢复内容较长，任务结束后将读取完整记录]"
private const val MAX_TOOL_TRACE_FIELD_CHARS = 8 * 1024
private const val MAX_TOOL_TRACE_EVENTS = 80
private const val MAX_REQUEST_IMAGE_COUNT = 6
private const val MAX_REQUEST_IMAGE_CONTEXT_BYTES = 12 * 1024 * 1024

private fun formatBackupSizeMb(bytes: Long): String =
    ((bytes + 1024L * 1024L - 1) / (1024L * 1024L)).toString()

private fun safeRemoteConnectionError(error: Throwable): String =
    (error.message ?: "Connection failed")
        .replace(Regex("(?i)(pairing|resume|bootstrap|fingerprint)=([^&\\s]+)"), "\$1=[redacted]")
        .replace(Regex("(?i)wss?://[^\\s]+"), "<remote-url>")
        .take(240)

class AppViewModel(
    private val container: AppContainer,
) : ViewModel() {
    private val _state =
        MutableStateFlow(
            AppUiState(
                themeMode = container.preferences.themeMode.value,
                serverUrl = container.preferences.serverUrl.value,
                serviceRouteCatalog = container.preferences.serviceRouteCatalog(),
                startupPage = container.preferences.startupPage.value,
                motionEnabled = container.preferences.motionEnabled.value,
                inputPredictionEnabled = container.preferences.inputPredictionEnabled.value,
                toolRoundLimit = container.preferences.toolRoundLimit.value,
                suggestedToolRounds = container.preferences.suggestedToolRounds,
                workspaceAiWriteEnabled = container.preferences.workspaceAiWriteEnabled.value,
                workspaceAiExecuteEnabled = container.preferences.workspaceAiExecuteEnabled.value,
                termuxInstallSource = container.preferences.termuxInstallSource.value,
                workspaceWebSearchEnabled = container.preferences.workspaceWebSearchEnabled.value,
                workspaceProjectId = container.preferences.workspaceProjectId.value,
                workspaceExternalRootUri = container.localWorkspace.externalRootUri.value,
                workspaceCommandDrafts = container.preferences.workspaceCommandDrafts,
                autoRequestDesktopScreen = container.preferences.autoRequestDesktopScreen.value,
                showBottomNavLabels = container.preferences.showBottomNavLabels.value,
                confirmBeforeDelete = container.preferences.confirmBeforeDelete.value,
                migrationBackupLimitMb = container.preferences.migrationBackupLimitMb.value,
                downloadSource = container.preferences.downloadSource,
                customDownloadPrefix = container.preferences.customPrefix,
            ),
        )
    val state: StateFlow<AppUiState> = _state.asStateFlow()

    private val authPersistence = Mutex()
    private var authRevision = 0L
    private var authJob: Job? = null
    private var workspaceJob: Job? = null
    private var localWorkspaceJob: Job? = null
    private var projectCreationJob: Job? = null
    private val projectSelection = Mutex()
    private var commandSaveJob: Job? = null
    private var termuxPollingJob: Job? = null
    private val restoringDesktops = mutableMapOf<String, Job>()
    private var savedDesktops = container.preferences.pairedDesktops
    private var pairingConnectJob: Job? = null
    private var connectingPairingId: String? = null
    private var serviceRouteJob: Job? = null
    private var serviceRouteRevision = 0L
    private var serviceRouteCatalogJob: Job? = null
    private var serviceRouteCatalogRevision = 0L

    fun setServiceRoutePickerOpen(open: Boolean) {
        if (!open) { serviceRouteRevision++; serviceRouteJob?.cancel(); serviceRouteJob = null; serviceRouteCatalogRevision++; serviceRouteCatalogJob?.cancel(); serviceRouteCatalogJob = null }
        _state.update { it.copy(serviceRoutePickerOpen = open, serviceRoutePending = null, serviceRouteChanged = false, serviceRouteCatalog = container.preferences.serviceRouteCatalog(), serviceRouteCatalogRefreshing = false) }
        if (open) refreshServiceRouteCatalog()
    }

    fun refreshServiceRouteCatalog(force: Boolean = false) {
        if (serviceRouteCatalogJob?.isActive == true) return
        val revision = ++serviceRouteCatalogRevision
        _state.update { it.copy(serviceRouteCatalogRefreshing = true) }
        serviceRouteCatalogJob = viewModelScope.launch {
            try {
                val catalog = container.refreshServiceRoutes(force)
                if (revision == serviceRouteCatalogRevision) _state.update { it.copy(serviceRouteCatalog = catalog) }
            } finally {
                if (revision == serviceRouteCatalogRevision) _state.update { it.copy(serviceRouteCatalogRefreshing = false) }
            }
        }
    }

    fun checkServiceRoute(route: org.agent567.android.core.ServiceRoute, select: Boolean) {
        if (serviceRouteJob?.isActive == true) return
        val revision = ++serviceRouteRevision
        _state.update { it.copy(serviceRoutePending = route, serviceRouteChanged = false) }
        serviceRouteJob = viewModelScope.launch {
            try {
                val result = if (select) container.selectServiceRoute(route) else container.probeServiceRoute(route)
                if (revision != serviceRouteRevision) return@launch
                _state.update { it.copy(serverUrl = container.preferences.serverUrl.value, serviceRouteResults = it.serviceRouteResults + (route to result), serviceRouteChanged = select && result.ok) }
                if (select && result.ok && container.tokenStore.accessToken != null) refreshCatalog()
            } finally {
                if (revision == serviceRouteRevision) _state.update { it.copy(serviceRoutePending = null) }
            }
        }
    }

    private val contextOperations = mutableMapOf<String, Job>()
    private var workbenchReadJob: Job? = null
    private var projectCollaborationJob: Job? = null
    private var contextReadJob: Job? = null
    private val mobileContext = MobileContextManager(container.sessionStore) { modelId, messages, group ->
        if (group == null) throw MobileContextException("请先选择对话分组")
        try {
            withTimeout(180_000) {
                val result = StringBuilder()
                val requestClient = kotlin.coroutines.coroutineContext[org.agent567.android.app.RequestClientContext]?.client ?: container.client
                requestClient.chat.stream(modelId, messages, groupName = group, imageGenModel = null).collect { event ->
                    when (event) {
                        is ChatStreamEvent.Delta -> {
                            result.append(event.text)
                            if (result.length > 12_000) throw MobileContextException("摘要过长，原上下文已保留")
                        }
                        is ChatStreamEvent.Error -> throw event.exception
                        is ChatStreamEvent.Finished -> if (event.finishReason == "length") throw MobileContextException("摘要被截断，原上下文已保留")
                        else -> Unit
                    }
                }
                result.toString()
            }
        } catch (error: TimeoutCancellationException) {
            throw MobileContextException("摘要生成超时，原上下文已保留，请重试")
        }
    }

    val taskNotifications = org.agent567.android.domain.notifications.TaskNotifications()
    private val remoteTaskNotifications = org.agent567.android.domain.notifications.RemoteTaskNotifications(taskNotifications)

    fun openTaskNotification(sessionId: String, action: String? = null) {
        if (!_state.value.mainAccessGranted) return
        val revision = authRevision
        viewModelScope.launch {
            val session = container.sessionStore.getSession(sessionId) ?: return@launch
            if (revision != authRevision) return@launch
            openChat(session.id, if (session.origin == ConversationOrigin.Desktop) ChatSurface.Desktop else ChatSurface.Cloud, session.title, session.remoteDeviceId)
        }
    }

    /** System sharing is a scoped draft operation; it never submits a prompt. */
    fun openSharedText(text: String, targetSessionId: String? = null) = openSharedContent(
        org.agent567.android.domain.session.SharedDraftContent("text", text, epoch = container.sharedContentEpoch.value, targetSessionId = targetSessionId))

    private val sharedContentQueue = ArrayDeque<org.agent567.android.domain.session.SharedDraftContent>()

    fun openSharedContent(content: org.agent567.android.domain.session.SharedDraftContent) {
        if (!_state.value.mainAccessGranted || content.epoch != container.sharedContentEpoch.value) return
        val bounded = if (content.textTooLong || content.text.length > org.agent567.android.domain.session.MAX_SHARED_TEXT_CHARACTERS)
            content.copy(text = "", files = emptyList(), textTooLong = true, targetSessionId = null)
        else content
        val pending = listOfNotNull(_state.value.sharedContentToPlace) + sharedContentQueue.toList()
        val totalBytes = (pending + bounded).sumOf { share -> share.files.sumOf { it.bytes.size.toLong() } }
        if (pending.size >= org.agent567.android.domain.session.MAX_PENDING_SHARES || totalBytes > MAX_MESSAGE_FILE_TOTAL_BYTES) {
            _state.update { it.copy(sharedContentError = Str.shareQueueFull) }
            return
        }
        if (_state.value.sharedContentToPlace != null || _state.value.sharedContentBusy) {
            sharedContentQueue.addLast(bounded)
            _state.update { it.copy(sharedContentQueued = sharedContentQueue.size) }
        } else showSharedContent(bounded)
    }

    private fun showSharedContent(content: org.agent567.android.domain.session.SharedDraftContent?) {
        _state.update { it.copy(
            sharedContentToPlace = content,
            sharedContentQueued = sharedContentQueue.size,
            sharedContentError = when {
                content?.textTooLong == true -> Str.shareTextTooLong
                content?.rejected == true -> Str.shareReadFailed
                else -> null
            },
        ) }
        if (content?.targetSessionId != null && !content.rejected && !content.textTooLong) placeSharedText(content.targetSessionId)
    }

    private fun advanceSharedContent() {
        showSharedContent(if (sharedContentQueue.isEmpty()) null else sharedContentQueue.removeFirst())
    }

    fun dismissSharedText() { if (!_state.value.sharedContentBusy) advanceSharedContent() }

    fun placeSharedText(targetSessionId: String?) {
        val content = _state.value.sharedContentToPlace ?: return
        if (_state.value.sharedContentBusy || content.text.isBlank() && content.files.isEmpty()) return
        val owner = composerOwner() ?: run { _state.update { it.copy(sharedContentError = Str.draftAccountPending) }; return }
        val revision = authRevision
        if (targetSessionId == null && container.tokenStore.accessToken == null) { openLogin(); return }
        _state.update { it.copy(sharedContentBusy = true) }
        viewModelScope.launch {
            try {
                var target = targetSessionId?.let { container.sessionStore.getSession(it) }
                if (targetSessionId != null && target?.isVisibleTo(container.preferences.authUserId) != true) error("Missing destination")
                if (authRevision != revision || composerOwner() != owner) return@launch
                val prior = target?.let { destination ->
                    if (_state.value.currentSessionId == destination.id) currentComposerDraft()
                    else composerDrafts[destination.id] ?: draftPersistence.withLock { container.sessionStore.getDraft(destination.id, owner) }
                } ?: org.agent567.android.domain.session.SessionDraft()
                if (authRevision != revision || composerOwner() != owner) return@launch
                val latest = target?.let { destination ->
                    if (_state.value.currentSessionId == destination.id) currentComposerDraft()
                    else composerDrafts[destination.id] ?: prior
                } ?: prior
                val files = latest.files + content.files
                val text = listOf(latest.text, content.text).filter { it.isNotBlank() }.joinToString("\n\n")
                val fileBytes = files.sumOf { it.bytes.size.toLong() }
                val error = when {
                    files.size > MAX_MESSAGE_FILE_COUNT -> Str.documentAttachmentLimit
                    target?.origin != ConversationOrigin.Desktop && fileBytes > MAX_DIRECT_FILE_BYTES -> Str.directFilesLimit
                    fileBytes > MAX_MESSAGE_FILE_TOTAL_BYTES -> Str.shareFileLimit
                    files.any { it.bytes.size !in 1..org.agent567.android.ui.media.MAX_MESSAGE_FILE_BYTES } -> Str.shareFileLimit
                    text.length > org.agent567.android.domain.session.MAX_SHARED_TEXT_CHARACTERS -> Str.shareTextTooLong
                    else -> null
                }
                if (error != null) {
                    _state.update { it.copy(sharedContentError = error) }
                    return@launch
                }
                if (target == null) {
                    target = createPhoneSession()
                    if (authRevision != revision || composerOwner() != owner) { container.sessionStore.deleteSession(target.id); return@launch }
                }
                val appended = latest.copy(text = text, files = files)
                // Publish the in-memory draft before navigation; the existing persistence
                // path reports save failure without discarding this draft or attachments.
                saveComposerDraft(target.id, appended)
                _state.update { state ->
                    if (state.currentSessionId == target.id) state.copy(draft = appended.text, pendingImages = appended.images, pendingFiles = appended.files, sharedContentToPlace = null, sharedContentError = null)
                    else state.copy(sharedContentToPlace = null, sharedContentError = null)
                }
                openChat(target.id, if (target.origin == ConversationOrigin.Desktop) ChatSurface.Desktop else ChatSurface.Cloud, target.title, target.remoteDeviceId)
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) { if (revision == authRevision) _state.update { it.copy(sharedContentError = Str.draftRestoreFailed) } }
            finally {
                if (revision == authRevision) {
                    _state.update { it.copy(sharedContentBusy = false) }
                    if (_state.value.sharedContentToPlace == null) advanceSharedContent()
                }
            }
        }
    }

    private val streamJobs = mutableMapOf<String, Job>()
    private val remoteRecoveryJobs = mutableMapOf<String, Job>()
    private val pendingSendReservations = mutableSetOf<String>()
    // A saved queue survives a restart as drafts. Only a live, explicitly started queue auto-sends.
    private val activeQueueIds = mutableSetOf<String>()
    private val retryPreparingSessions = mutableSetOf<String>()
    private val termuxInstallations = TermuxInstallTracker(container.termuxBridge)
    internal val termuxInstallation = termuxInstallations.installation
    private val remoteImageFetches = mutableSetOf<String>()
    private val streamStatuses = mutableMapOf<String, String>()
    private var messagesCollectJob: Job? = null
    private var desktopQuestionJob: Job? = null
    private var questionSubscription: Pair<String, String>? = null
    private var questionRevision = 0L
    private var hasRemoteQuestionState = false
    private var observedQuestionId: String? = null
    private val answeredQuestionRequests = mutableSetOf<Pair<String, String>>()
    private val questionWrites = Mutex()
    private var handoffTargetJob: Job? = null
    private val catalogJobs = mutableMapOf<String, Job>()
    private val catalogErrors = mutableMapOf<String, String>()
    private val partialCatalogs = mutableSetOf<String>()
    private val catalogWarning get() = Str.desktopSessionPartialLoadWarning.takeIf { partialCatalogs.isNotEmpty() }
    private var desktopHistoryJob: Job? = null
    private val inputPredictionJobs = mutableMapOf<String, Job>()
    private val inputPredictionsBySession = mutableMapOf<String, List<String>>()
    private val inputPredictionLoadingSessions = mutableSetOf<String>()
    private val desktopSessionModelJobs = mutableMapOf<String, Deferred<Pair<String, RemoteSessionModelCatalog>?>>()
    private val drafts = mutableMapOf<String, String>()
    private val composerDrafts = mutableMapOf<String, org.agent567.android.domain.session.SessionDraft>()
    private var entryDraftSessionId: String? = null
    // Project and assistant menus allocate a session before the first message.
    // A draft may be cleared again, so retain the previous destination until a turn is saved.
    private data class NewPhoneDraft(val id: String, val previousSessionId: String?)
    private var newPhoneDraft: NewPhoneDraft? = null
    private val draftPersistence = Mutex()
    private var draftReadJob: Job? = null

    private fun composerOwner(): String? = container.preferences.authUserId.takeIf { it > 0 }?.toString()
        ?: if (container.tokenStore.accessToken == null) container.preferences.pairedDraftOwnerId?.let { "paired:$it" } ?: "local" else null

    private var cachedDraftOwner = composerOwner()
    private var cachedDraftRevision = authRevision

    private fun syncDraftOwner() {
        val owner = composerOwner()
        if (owner == cachedDraftOwner) return
        // An existing login can resolve its account ID after the composer is already usable.
        // Explicit login and logout both advance authRevision and must never adopt that input.
        val verifyingExistingLogin = cachedDraftOwner == null && cachedDraftRevision == authRevision &&
            container.preferences.authUserId > 0
        val entry = composerDrafts[SessionStore.NEW_CHAT_DRAFT]?.takeIf { verifyingExistingLogin }
        draftReadJob?.cancel()
        draftWriter.flush()
        drafts.clear()
        composerDrafts.clear()
        entryDraftSessionId = null
        newPhoneDraft = null
        cachedDraftOwner = owner
        cachedDraftRevision = authRevision
        if (entry != null) saveComposerDraft(SessionStore.NEW_CHAT_DRAFT, entry)
    }

    private val draftWriter = ComposerDraftWriter(viewModelScope,
        write = { sid, owner, snapshot -> draftPersistence.withLock { container.sessionStore.saveDraft(sid, owner, snapshot) } },
        report = { sid, owner, snapshot, saved ->
            if (owner == composerOwner() && composerDrafts[sid] === snapshot) {
                if (_state.value.draftKey == sid) {
                    if (!saved) _state.update { it.copy(chatError = UiError(Str.draftSaveFailed, Str.draftSaveFailedHint, UiErrorAction.None)) }
                    else if (_state.value.chatError?.title in listOf(Str.draftSaveFailed, Str.draftAccountPending)) _state.update { it.copy(chatError = null) }
                } else if (saved && sid != SessionStore.NEW_CHAT_DRAFT) composerDrafts.remove(sid)
            }
        },
    )

    fun flushComposerDrafts() { draftWriter.flush() }

    private fun currentComposerDraft() = _state.value.run {
        val hasContent = draft.isNotEmpty() || pendingImages.isNotEmpty() || pendingFiles.isNotEmpty()
        org.agent567.android.domain.session.SessionDraft(
            draft, pendingImages, pendingFiles, queuedInputs,
            workspaceProjectId = workspaceProjectId.takeIf { hasContent && draftKey == SessionStore.NEW_CHAT_DRAFT },
        )
    }

    private fun persistCurrentDraft(immediate: Boolean = true) {
        val state = _state.value
        val sid = state.draftKey ?: return
        saveComposerDraft(sid, currentComposerDraft(), immediate)
    }

    private fun saveComposerDraft(sid: String, input: org.agent567.android.domain.session.SessionDraft, immediate: Boolean = true) {
        if (sid == SessionStore.NEW_CHAT_DRAFT) entryDraftSessionId = null
        val draft = when {
            _state.value.currentSessionId == sid -> input.copy(queue = _state.value.queuedInputs)
            input.queue.isEmpty() && sid in composerDrafts -> input.copy(queue = composerDrafts[sid]?.queue.orEmpty())
            else -> input
        }
        composerDrafts[sid] = draft
        drafts[sid] = draft.text
        if (sid == newPhoneDraft?.id && draft.hasContent() && container.preferences.lastSessionId != sid) {
            container.preferences.lastSessionId = sid
        }
        val owner = composerOwner() ?: run {
            _state.update { it.copy(chatError = UiError(Str.draftAccountPending, Str.draftAccountPendingHint, UiErrorAction.None)) }
            return
        }
        draftWriter.submit(sid, owner, draft, immediate)
    }

    private fun rememberOrdinaryChat(sessionId: String) {
        newPhoneDraft = null
        container.preferences.lastSessionId = sessionId
    }
    private var pendingLoginAction: PendingLoginAction? = null
    private var pendingNewChatDraft = ""

    init {
        viewModelScope.launch {
            _state.map { it.mainAccessGranted }.distinctUntilChanged().collectLatest { signedIn ->
                if (signedIn) termuxInstallations.monitor(container.localWorkspace, container.termuxBridge)
            }
        }
        viewModelScope.launch {
            container.localWorkspace.externalRootUri.collect { uri ->
                _state.update { it.withWorkspaceRoot(uri) }
            }
        }
        viewModelScope.launch {
            _state.map { if (it.mainAccessGranted) it.workspaceLocation() else null }.distinctUntilChanged().collect { location ->
                cancelTermuxPolling()
                if (location == null) return@collect
                _state.update { it.copy(termuxEnvironment = TermuxEnvironment(false, false, "正在检查项目目录…")) }
                inspectTermux()
            }
        }
        viewModelScope.launch {
            _state.map { it.user?.id }.distinctUntilChanged().collect { id ->
                if (id != null && id > 0) {
                    syncDraftOwner()
                    val sid = _state.value.draftKey
                    if (sid == SessionStore.NEW_CHAT_DRAFT) {
                        if (sid !in composerDrafts) readComposerDraft(sid)
                    } else if (sid != null) {
                        if (composerDrafts.containsKey(sid)) persistCurrentDraft()
                        else attachSession(sid)
                    }
                }
            }
        }
        viewModelScope.launch {
            var wasUnavailable = false
            container.networkAvailability.collectLatest { availability ->
                if (availability == NetworkAvailability.Available && wasUnavailable) {
                    recoverConnections()
                }
                wasUnavailable = availability == NetworkAvailability.Unavailable
                if (availability == NetworkAvailability.Unavailable) {
                    // Android can lose the previous default network before publishing its replacement.
                    // Let the transport finish or report an actual error during that handoff.
                    delay(4_000)
                    if (container.networkAvailability.value != NetworkAvailability.Unavailable) return@collectLatest
                    val phoneSessions = container.sessionStore.sessions.value
                        .filter { it.origin == ConversationOrigin.Cloud }.map { it.id }.toSet()
                    streamJobs.filterKeys { it in phoneSessions }.values.toList()
                        .forEach { it.cancel(ChatNetworkLostException()) }
                    contextOperations.filterKeys { it in phoneSessions }.values.toList()
                        .forEach { it.cancel(ChatNetworkLostException()) }
                }
            }
        }
        viewModelScope.launch {
            combine(
                container.preferences.themeMode,
                container.preferences.serverUrl,
                container.preferences.startupPage,
                container.preferences.motionEnabled,
                container.preferences.confirmBeforeDelete,
            ) { theme, server, startupPage, motion, confirmDelete ->
                PreferenceSnapshot(theme, server, startupPage, motion, confirmDelete)
            }
                .collect { preferences ->
                    _state.update {
                        it.copy(
                            themeMode = preferences.theme,
                            serverUrl = preferences.server,
                            startupPage = preferences.startupPage,
                            motionEnabled = preferences.motion,
                            confirmBeforeDelete = preferences.confirmDelete,
                        )
                    }
                }
        }
        viewModelScope.launch {
            container.preferences.migrationBackupLimitMb.collect { limitMb ->
                _state.update { it.copy(migrationBackupLimitMb = limitMb) }
            }
        }
        viewModelScope.launch {
            container.preferences.inputPredictionEnabled.collect { enabled ->
                _state.update { it.copy(inputPredictionEnabled = enabled) }
            }
        }
        viewModelScope.launch {
            container.preferences.workspaceAiWriteEnabled.collect { enabled ->
                _state.update { it.copy(workspaceAiWriteEnabled = enabled) }
            }
        }
        viewModelScope.launch {
            container.preferences.workspaceAiExecuteEnabled.collect { enabled ->
                _state.update { it.copy(workspaceAiExecuteEnabled = enabled) }
            }
        }
        viewModelScope.launch {
            container.preferences.termuxInstallSource.collect { source ->
                _state.update { it.copy(termuxInstallSource = source) }
            }
        }
        viewModelScope.launch {
            container.preferences.workspaceWebSearchEnabled.collect { enabled ->
                _state.update { it.copy(workspaceWebSearchEnabled = enabled) }
            }
        }
        viewModelScope.launch {
            container.preferences.workspaceProjectId.collect { projectId ->
                _state.update { state ->
                    if (state.browsingWorkspace() && state.workspaceProjectId == null) {
                        state.copy(workspaceProjectId = projectId)
                    }
                    else state
                }
            }
        }
        viewModelScope.launch {
            container.preferences.autoRequestDesktopScreen.collect { enabled ->
                _state.update { it.copy(autoRequestDesktopScreen = enabled) }
            }
        }
        viewModelScope.launch {
            container.preferences.showBottomNavLabels.collect { enabled ->
                _state.update { it.copy(showBottomNavLabels = enabled) }
            }
        }
        viewModelScope.launch {
            container.unauthorizedEpoch.collect { epoch ->
                if (epoch > 0 && _state.value.mainAccessGranted && container.tokenStore.accessToken.isNullOrBlank()) {
                    forceLogout(keepLocalSessions = true, message = "登录已失效，请重新登录")
                }
            }
        }
        viewModelScope.launch {
            var onlineDeviceIds = container.remoteConversationGateway.devices.value
                .filter { it.status == org.agent567.android.domain.device.DeviceStatus.Online }
                .mapTo(mutableSetOf()) { it.id }
            container.remoteConversationGateway.devices.collect { devices ->
                if (!_state.value.mainAccessGranted) return@collect
                val tracked = mutableSetOf<String>()
                val onlineDevices = devices.filter { it.status == org.agent567.android.domain.device.DeviceStatus.Online }
                val currentOnlineDeviceIds = onlineDevices.mapTo(mutableSetOf()) { it.id }
                val newlyOnlineDeviceIds = currentOnlineDeviceIds - onlineDeviceIds
                val gone = onlineDeviceIds - currentOnlineDeviceIds
                onlineDevices.forEach { device ->
                    device.activeConversation?.let { active ->
                        val local = container.sessionStore.sessions.value.firstOrNull { it.remoteDeviceId == device.id && it.remoteSessionId == active.id }
                        if (local != null && !isSessionBusy(local.id)) {
                            tracked += local.id
                            remoteTaskNotifications.observe(local.id, active.status)
                        }
                    }
                }
                remoteTaskNotifications.retain(tracked)
                publishDesktopList(devices)
                val route = _state.value.route
                if (route is AppRoute.DeviceCapabilities && route.deviceId in newlyOnlineDeviceIds) {
                    refreshToolbox(route.deviceId)
                }
                val catalogVisible = route == AppRoute.Sessions || route == AppRoute.TaskCenter
                val returningToCatalog = _state.value.backStack.any { it == AppRoute.Sessions || it == AppRoute.TaskCenter }
                if (newlyOnlineDeviceIds.isNotEmpty() && (catalogVisible || returningToCatalog)) {
                    loadDesktopSessions(newlyOnlineDeviceIds)
                    if (route == AppRoute.TaskCenter) resultInboxCoordinator.refresh()
                }
                val handoff = _state.value.draftHandoff
                if (handoff.previewOpen && (handoff.targetDeviceId in gone || handoff.targetDeviceId in newlyOnlineDeviceIds ||
                        handoff.targetDeviceId == null && newlyOnlineDeviceIds.isNotEmpty())) {
                    refreshDraftHandoffTarget()
                }
                val visibleSessionId = _state.value.currentSessionId
                if (visibleSessionId != null && gone.isNotEmpty()) {
                    val visible = container.sessionStore.sessions.value.firstOrNull { it.id == visibleSessionId }
                    if (visible?.remoteDeviceId in gone) {
                        stopQuestionObservation()
                        hasRemoteQuestionState = true
                        updateVisibleSession(visibleSessionId) { it.copy(pendingQuestion = null) }
                    }
                }
                if (newlyOnlineDeviceIds.isNotEmpty()) resumeDesktopQuestions(newlyOnlineDeviceIds)
                onlineDeviceIds = currentOnlineDeviceIds
            }
        }
        bootstrap()
    }

    private fun bootstrap() {
        viewModelScope.launch {
            val preferences = container.preferences
            // PAT logins used to duplicate the token in the plain account field.
            if (preferences.authLoginType == "token" && preferences.authAccount != null) preferences.authAccount = null
            val token = container.tokenStore.accessToken ?: preferences.authToken
            if (token.isNullOrBlank()) {
                _state.update { it.copy(bootstrapped = true, route = AppRoute.Login) }
                return@launch
            }
            val refreshToken = container.tokenStore.refreshToken ?: preferences.authRefreshToken ?: token
            val savedGroup = container.preferences.active567Group?.takeUnless(::isImageOnlyGroup)
            if (savedGroup == null && container.preferences.active567Group != null) {
                container.preferences.active567Group = null
                container.preferences.lastModelId = null
            }
            val savedImageGroup = container.preferences.activeImageGroup
            val savedImageEnabled = container.preferences.imageGenEnabled

            val cachedUsername = container.preferences.authUsername
            val cachedUser = if (!cachedUsername.isNullOrBlank()) {
                User(
                    id = container.preferences.authUserId,
                    username = cachedUsername,
                    nickname = cachedUsername,
                    phone = null,
                    email = null,
                    avatar = "",
                    isActive = true,
                    createdAt = null,
                    quota = container.preferences.authQuota,
                )
            } else {
                null
            }

            container.preferences.restoreCachedModelCatalog()
            val savedImageModel = preferences.activeImageModel?.takeIf {
                container.client.models.supportsGeneration(it, savedImageGroup)
            }
            val initialCachedModels = cachedModels(savedGroup)
            val initialImageGroup = cachedImageGroup(savedImageGroup)
            val initialImages = container.client.models.drawingModels(initialImageGroup)
            val initialSelected = resolveModelId(container.preferences.lastModelId, initialCachedModels)
                ?: initialCachedModels.firstOrNull()?.id

            _state.update {
                it.copy(
                    active567Group = savedGroup,
                    available567Groups = container.preferences.cachedGroups,
                    activeImageGroup = savedImageGroup,
                    activeImageModel = if (savedImageGroup == null) null else savedImageModel ?: initialImages.firstOrNull(),
                    availableImageModels = initialImages,
                    imageGroupModelIds = initialImageGroup.map { it.id },
                    imageGenEnabled = savedImageEnabled,
                    chatSelectionRemoved = container.preferences.catalogChange(false),
                    imageSelectionRemoved = container.preferences.catalogChange(true),
                    user = cachedUser,
                    models = initialCachedModels,
                    selectedModelId = initialSelected,
                )
            }
            if (container.tokenStore.accessToken.isNullOrBlank() || container.tokenStore.refreshToken.isNullOrBlank()) {
                container.client.auth.installSession(token, refreshToken)
            }
            if (container.preferences.authToken.isNullOrBlank()) {
                container.preferences.authToken = token
            }
            if (container.preferences.authRefreshToken.isNullOrBlank() && !refreshToken.isNullOrBlank()) {
                container.preferences.authRefreshToken = refreshToken
            }
            // Reuse the persisted session. Authenticated API calls refresh tokens through
            // TokenRefresher, which only falls back to account login after refresh rejection.
            loadWorkspace(container.preferences.startupPage.value)
        }
    }

    private suspend fun loadWorkspace(page: StartupPage, verifiedUser: User? = null) {
        if (container.tokenStore.accessToken.isNullOrBlank()) return
        val revision = authRevision
        val owner = container.preferences.authUserId
        val store = container.sessionStore
        val session = try {
            when (page) {
                StartupPage.Assistant -> store.selectedAssistant(owner) ?: createPhoneSession(assistantOwnerId = owner)
                StartupPage.LastSession -> {
                    val last = container.preferences.lastSessionId?.let { store.getSession(it) }
                    when {
                        last == null || !last.isVisibleTo(owner) -> null
                        last.assistantOwnerId != null -> null
                        last.origin == ConversationOrigin.Desktop -> last.takeIf {
                            container.remoteConversationGateway.devices.value.any { device ->
                                device.id == last.remoteDeviceId && device.status == DeviceStatus.Online
                            }
                        }
                        else -> last
                    }
                }
                else -> null
            }
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            null
        }
        if (revision != authRevision || owner != container.preferences.authUserId || container.tokenStore.accessToken.isNullOrBlank()) return
        if (!container.preferences.welcomed) {
            container.preferences.tourPending = true
            container.preferences.welcomed = true
        }
        syncDraftOwner()
        val route = when {
            session != null -> AppRoute.Chat(
                sessionId = session.id,
                surface = if (session.origin == ConversationOrigin.Desktop) ChatSurface.Desktop else ChatSurface.Cloud,
                title = session.title,
                deviceId = session.remoteDeviceId,
                isAssistant = session.assistantOwnerId != null,
                isEntry = session.assistantOwnerId == null,
            )
            page == StartupPage.Devices -> AppRoute.RemoteDevices
            page == StartupPage.Sessions -> AppRoute.Sessions
            page == StartupPage.Programming -> AppRoute.Programming
            else -> AppRoute.NewChat
        }
        _state.update {
            it.copy(
                bootstrapped = true,
                mainAccessGranted = true,
                route = route,
                backStack = emptyList(),
                currentSessionId = session?.id,
                phoneChatOpenFailed = page == StartupPage.Assistant && session == null,
                localHistoryReady = false,
                catalogLoading = true,
                imageModelsLoading = true,
            )
        }
        refreshWorkspace()
        publishDesktopList()
        restorePairedDesktopConnection()
        if (session != null) attachSession(session.id)
        if (route == AppRoute.NewChat) restoreNewChat()
        if (route == AppRoute.Sessions) loadDesktopSessions()
        restorePendingQuestion()

        workspaceJob?.cancel()
        val client = container.client
        workspaceJob = viewModelScope.launch(org.agent567.android.app.RequestClientContext(client)) {
            if (verifiedUser != null) {
                applyVerifiedProfile(client, revision, verifiedUser)
            } else {
                refreshWorkspaceSnapshot(client, revision)
            }
        }
        refreshGroupCatalog()
    }

    private fun isCurrentAccount(client: org.agent567.android.core.Agent567Client, revision: Long): Boolean {
        return authRevision == revision && container.client === client && container.tokenStore.accessToken != null
    }

    private fun applyVerifiedProfile(client: org.agent567.android.core.Agent567Client, revision: Long, user: User) {
        if (!isCurrentAccount(client, revision)) return
        container.preferences.authUsername = user.nickname.ifBlank { user.username }
        container.preferences.authQuota = user.quota
        container.preferences.authUserId = user.id
        val subscription = client.subscription.forUser(user)
        _state.update { it.copy(
            user = user,
            subscription = subscription,
            subscriptionLoadFailed = false,
            accountVerifying = false,
            accountVerificationMessage = null,
        ) }
    }

    private suspend fun refreshWorkspaceSnapshot(client: org.agent567.android.core.Agent567Client, revision: Long) {
        if (!isCurrentAccount(client, revision)) return
        _state.update { it.copy(accountVerifying = true, accountVerificationMessage = null) }
        try {
            applyVerifiedProfile(client, revision, client.auth.me())
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            if (isCurrentAccount(client, revision)) _state.update { it.copy(
                accountVerifying = false,
                accountVerificationMessage = when {
                    error is org.agent567.android.core.error.Agent567Exception.Unauthorized -> "登录凭据暂时无法恢复，请在账号页重新验证登录"
                    error is org.agent567.android.core.error.Agent567Exception.Api && error.httpStatus == 429 -> error.message
                    else -> Str.accountVerificationUnavailable
                },
            ) }
        }
    }

    // Navigation events share the active read. A group choice cancels it and starts one for the new selection.
    private var groupCatalogJob: Job? = null
    private var groupCatalogClient: org.agent567.android.core.Agent567Client? = null
    private var groupCatalogRevision = -1L

    private fun cachedModels(group: String?): List<LlmModel> {
        if (group == null) return emptyList()
        val repository = container.client.models
        return repository.conversationModels(repository.cachedGroupModels(group))
    }

    private fun cachedImageGroup(group: String?) = group?.let { container.client.models.cachedGroupModels(it) }.orEmpty()

    private fun chooseImage(previous: String?, ids: List<String>, allIds: List<String> = emptyList()) =
        previous?.takeIf { it in ids || it in allIds }
            ?: ids.firstOrNull()

    private fun refreshGroupCatalog(restart: Boolean = false, explicitGroups: Set<String> = emptySet()) {
        val client = container.client
        val revision = authRevision
        if (!isCurrentAccount(client, revision) || _state.value.loggingOut) return
        if (!restart && groupCatalogClient === client && groupCatalogRevision == revision && groupCatalogJob?.isActive == true) return
        groupCatalogJob?.cancel()
        groupCatalogClient = client
        groupCatalogRevision = revision
        groupCatalogJob = viewModelScope.launch(org.agent567.android.app.RequestClientContext(client)) {
            _state.update { it.copy(catalogLoading = true, imageModelsLoading = true) }
            val groups = catalogOrNull { client.models.getAvailableGroups() }
            // Keep the cached pickers usable while /self and /groups load concurrently. A legacy
            // session without an account ID must settle its cache namespace before any writes.
            if (container.preferences.authUserId <= 0L) workspaceJob?.join()
            currentCoroutineContext().ensureActive()
            if (!isCurrentAccount(client, revision)) return@launch
            val catalogOwner = container.preferences.authUserId
            fun sameOwner() = catalogOwner <= 0L || catalogOwner == container.preferences.authUserId
            val current = _state.value
            val chat = current.active567Group?.takeUnless(::isImageOnlyGroup)?.takeIf { groups == null || it in groups }
            val image = current.activeImageGroup?.takeIf { groups == null || it in groups }
            val cachedChat = if (chat == null) emptyList() else if (chat == current.active567Group) current.models else cachedModels(chat)
            val changedImageGroup = if (image == current.activeImageGroup) null else cachedImageGroup(image)
            val cachedImages = changedImageGroup?.let(client.models::drawingModels) ?: current.availableImageModels
            if (groups != null) {
                container.preferences.cachedGroups = groups
                (current.available567Groups.keys + listOfNotNull(current.active567Group, current.activeImageGroup)).filterNot { it in groups }
                    .forEach(container.preferences::removeCachedGroup)
                container.preferences.active567Group = chat
                container.preferences.activeImageGroup = image
            }
            val chatGroupRemoved = current.active567Group?.takeIf { groups != null && it !in groups }
            val imageGroupRemoved = current.activeImageGroup?.takeIf { groups != null && it !in groups }
            chatGroupRemoved?.let { container.preferences.setCatalogChange(false, "分组「$it」") }
            imageGroupRemoved?.let { container.preferences.setCatalogChange(true, "绘图分组「$it」") }
            _state.update { it.copy(available567Groups = groups ?: it.available567Groups, active567Group = chat, activeImageGroup = image,
                groupDirectoryUnavailable = groups == null,
                chatSelectionRemoved = chatGroupRemoved?.let { name -> "分组「$name」" } ?: it.chatSelectionRemoved,
                imageSelectionRemoved = imageGroupRemoved?.let { name -> "绘图分组「$name」" } ?: it.imageSelectionRemoved,
                models = cachedChat, selectedModelId = if (chat == null) null else if (chat == current.active567Group) it.selectedModelId else resolveModelId(null, cachedChat),
                imageGroupModelIds = changedImageGroup?.map { model -> model.id } ?: it.imageGroupModelIds,
                availableImageModels = cachedImages, activeImageModel = if (image == current.activeImageGroup) it.activeImageModel else chooseImage(null, cachedImages)) }
            if (image != current.activeImageGroup) container.preferences.activeImageModel = _state.value.activeImageModel
            val chatRead = async {
                if (chat == null) emptyList() else catalogOrNull {
                    client.models.refreshGroupModels(chat, chat in explicitGroups)
                }
            }
            val imageRead = if (image != null && image != chat) async { catalogOrNull { client.models.refreshGroupModels(image, image in explicitGroups) } } else null
            val groupModels = chatRead.await()?.takeIf { sameOwner() }
            currentCoroutineContext().ensureActive()
            if (!isCurrentAccount(client, revision) || _state.value.active567Group != chat) return@launch
            val shared = chat != null && image == chat
            val chatModels = groupModels?.let(client.models::conversationModels)
            val previousChat = _state.value.selectedModelId
                ?: container.preferences.lastModelId.takeIf { chatGroupRemoved == null && chat !in explicitGroups }
            val selected = chatModels?.let { resolveModelId(previousChat, it) }
            val removedChat = previousChat?.takeIf { chat != null && chatModels != null && it != selected && chatGroupRemoved == null }
                ?.let { "模型「$it」" }
            if (chat != null && groupModels != null) {
                container.preferences.setCachedGroupModels(chat, groupModels.map { it.id })
                container.preferences.lastModelId = selected
                if (removedChat != null) container.preferences.setCatalogChange(false, removedChat)
            }
            fun AppUiState.withChatCatalog() = copy(
                models = chatModels ?: models,
                selectedModelId = if (chatModels == null) selectedModelId else selected,
                chatSelectionRemoved = removedChat ?: chatSelectionRemoved,
                catalogLoading = false,
                chatCatalogUnavailable = groupModels == null,
            )
            // Independent groups can finish separately. Publish both views of a shared group in one emission.
            if (!shared) _state.update { it.withChatCatalog() }
            // Gateways without named drawing groups can still accept an explicitly configured image model.
            // Only a response for its own group proves that model was removed.
            val images = when {
                image == null -> null
                shared -> groupModels
                else -> imageRead?.await()?.takeIf { sameOwner() }
            }
            currentCoroutineContext().ensureActive()
            if (!isCurrentAccount(client, revision) || _state.value.activeImageGroup != image) return@launch
            val allIds = images?.map { it.id }
            val ids = images?.let(client.models::drawingModels)
            val previous = _state.value.activeImageModel
            val chosen = if (ids != null && allIds != null) chooseImage(previous, ids, allIds) else previous
            val removed = previous?.takeIf { it != chosen && imageGroupRemoved == null }?.let { "绘图模型「$it」" }
            if (allIds != null) {
                if (image != null && image != chat) container.preferences.setCachedGroupModels(image, allIds)
                container.preferences.activeImageModel = chosen
                if (removed != null) container.preferences.setCatalogChange(true, removed)
            }
            _state.update {
                val state = if (shared) it.withChatCatalog() else it
                state.copy(
                    imageGroupModelIds = allIds ?: state.imageGroupModelIds,
                    availableImageModels = ids ?: state.availableImageModels,
                    activeImageModel = chosen,
                    imageSelectionRemoved = removed ?: state.imageSelectionRemoved,
                    imageModelsLoading = false,
                    imageCatalogUnavailable = image != null && images == null,
                )
            }
        }
    }

    fun retryGroupCatalog() = refreshGroupCatalog()

    private var publicCatalogJob: Job? = null

    fun syncModelCatalog(force: Boolean = true) {
        refreshGroupCatalog()
        val client = container.client
        val revision = authRevision
        if (!isCurrentAccount(client, revision) || publicCatalogJob?.isActive == true) return
        publicCatalogJob = viewModelScope.launch {
            _state.update { it.copy(modelSyncing = true, modelPickerNotice = null) }
            try {
                val refreshed = container.preferences.publicModels.refresh(force)
                if (!isCurrentAccount(client, revision)) return@launch
                if (!refreshed && force) {
                    _state.update { it.copy(modelPickerNotice = "公开模型资料更新失败，已保留现有信息。") }
                }
                // A group fetch can finish with the previous snapshot. Rebuild from the latest IDs once it settles.
                groupCatalogJob?.join()
                if (!isCurrentAccount(client, revision)) return@launch
                val state = _state.value
                val group = state.active567Group ?: return@launch
                val models = cachedModels(group)
                if (models.isEmpty() && container.preferences.getCachedGroupModels(group).isEmpty()) return@launch
                val selected = resolveModelId(state.selectedModelId, models)
                val removed = state.selectedModelId?.takeIf { it != selected }?.let { "模型「$it」" }
                if (removed != null) container.preferences.setCatalogChange(false, removed)
                container.preferences.lastModelId = selected
                val images = client.models.drawingModels(cachedImageGroup(state.activeImageGroup))
                _state.update {
                    it.copy(models = models, selectedModelId = selected, chatSelectionRemoved = removed ?: it.chatSelectionRemoved,
                        availableImageModels = images)
                }
            } finally {
                _state.update { it.copy(modelSyncing = false) }
            }
        }
    }

    fun acknowledgeCatalogChange(image: Boolean) {
        container.preferences.setCatalogChange(image, null)
        _state.update { if (image) it.copy(imageSelectionRemoved = null) else it.copy(chatSelectionRemoved = null) }
    }

    fun loginForGroupSelection() {
        pendingLoginAction = PendingLoginAction.GroupSelection
        openLogin()
    }

    fun openLogin() { if (!_state.value.loggingOut) navigate(AppRoute.Login) }

    /** 从本地消息恢复尚未回答的问题，让重启后仍能从主壳进入正确会话。 */
    private fun restorePendingQuestion() {
        val revision = authRevision
        val owner = container.preferences.authUserId
        val initialQuestionRevision = questionRevision
        viewModelScope.launch {
            for (session in container.sessionStore.sessions.value) {
                if (session.origin != ConversationOrigin.Desktop || !session.isVisibleTo(owner)) continue
                val messages = container.sessionStore.getMessages(session.id)
                if (revision != authRevision || owner != container.preferences.authUserId ||
                    initialQuestionRevision != questionRevision || _state.value.pendingQuestion != null) return@launch
                val pending = messages.cachedQuestion(session.id) ?: continue
                if (container.sessionStore.sessions.value.none { it.id == session.id && it.isVisibleTo(owner) }) continue
                _state.update { state ->
                    if (state.pendingQuestion != null || state.loggingOut ||
                        (state.currentSessionId == session.id && hasRemoteQuestionState)) state
                    else state.copy(pendingQuestion = pending)
                }
                return@launch
            }
        }
    }

    private fun List<LocalMessage>.cachedQuestion(sid: String): PendingQuestion? =
        asReversed().firstNotNullOfOrNull { message ->
            message.pendingQuestion?.takeIf {
                message.role == ChatRole.Assistant && !it.isSandboxApproval && it.sessionId == sid &&
                    (sid to it.requestId) !in answeredQuestionRequests
            }
        }

    fun openPlan() = navigate(AppRoute.Plan)

    fun openSettings() = navigate(AppRoute.Settings)

    fun openWorkspace() = navigate(AppRoute.Workspace)

    private fun AppUiState.workspaceChat(): AppRoute.Chat? {
        val source = if (route == AppRoute.Workspace) backStack.lastOrNull() else route
        return (source as? AppRoute.Chat)?.takeIf { it.surface == ChatSurface.Cloud && it.sessionId == currentSessionId }
    }

    private fun AppUiState.browsingWorkspace() =
        route == AppRoute.Programming || route == AppRoute.Workspace && workspaceChat() == null

    private fun AppUiState.sameProjectOwner(source: AppUiState): Boolean {
        if (workspaceExternalRootUri != source.workspaceExternalRootUri) return false
        val chat = source.workspaceChat()
        return if (chat == null) route == source.route && workspaceChat() == null else workspaceChat() == chat
    }

    fun openProjectWorkspace(projectId: String) {
        val current = _state.value
        if (current.route != AppRoute.Programming || current.workspaceProjects.none { it.id == projectId }) return
        container.preferences.setWorkspaceProjectId(projectId)
        _state.update { it.selectProject(projectId) }
        openWorkspace()
    }

    fun newProjectChat(projectId: String) {
        val current = _state.value
        if (current.route != AppRoute.Programming || current.workspaceProjects.none { it.id == projectId }) return
        openPhoneChat(assistant = false, projectId = projectId)
    }

    fun openExtensions() = navigate(AppRoute.Extensions)

    internal val mobileAbilities get() = container.mobileAbilities

    private suspend fun confirmAbility(sid: String, confirmation: AbilityConfirmation): Boolean {
        val request = MobileAbilityRequest(sid, confirmation)
        _state.update {
            if (it.route is AppRoute.Chat && it.currentSessionId == sid && it.abilityRequest == null && it.termuxInstallRequest == null) {
                it.copy(abilityRequest = request)
            } else it
        }
        if (_state.value.abilityRequest !== request) return false
        try {
            return withTimeoutOrNull(120_000) { request.decision.await() } == true &&
                _state.value.currentSessionId == sid && _state.value.route is AppRoute.Chat
        } finally {
            _state.update { if (it.abilityRequest === request) it.copy(abilityRequest = null) else it }
        }
    }

    fun refreshWorkspace() {
        if (!_state.value.mainAccessGranted || localWorkspaceJob?.isActive == true) return
        localWorkspaceJob = viewModelScope.launch {
            _state.update { it.copy(workspaceLoading = true, workspaceLoaded = false, workspaceError = null) }
            try {
                container.localWorkspace.refresh()
                val projects = container.localWorkspace.projects.value
                val defaultProjectId = container.preferences.workspaceProjectId.value
                    ?.takeIf { id -> projects.any { it.id == id } }
                    ?: projects.firstOrNull()?.id
                container.preferences.setWorkspaceProjectId(defaultProjectId)
                _state.update { state ->
                    // A scan can finish after the user changes conversations or unbinds a project.
                    val current = state.workspaceProjectId?.takeIf { id -> projects.any { it.id == id } }
                    val selected = when {
                        state.browsingWorkspace() -> current ?: defaultProjectId
                        state.draftKey == SessionStore.NEW_CHAT_DRAFT -> current
                        else -> state.workspaceProjectId
                    }
                    val selectionChanged = current == null || state.workspaceProjectId != selected
                    state.copy(
                        workspaceProjects = projects,
                        workspaceProjectId = selected,
                        workspaceLoading = false,
                        workspaceLoaded = true,
                        workspaceFiles = if (selected == null || selectionChanged) emptyList() else state.workspaceFiles,
                        workspaceFilePath = if (selected == null || selectionChanged) null else state.workspaceFilePath,
                        workspaceEditor = if (selected == null || selectionChanged) null else state.workspaceEditor,
                        workspacePreviewOpen = selected != null && !selectionChanged && state.workspacePreviewOpen,
                    )
                }
                val visible = _state.value
                if (visible.route !is AppRoute.Chat) {
                    visible.workspaceProjectId?.takeIf { id -> projects.any { it.id == id } }?.let { loadWorkspaceFiles(it) }
                }
            } catch (error: CancellationException) {
                throw error
            } catch (error: Throwable) {
                _state.update { it.copy(workspaceLoading = false, workspaceLoaded = false, workspaceError = error.message ?: "无法读取本地项目") }
            }
        }
    }

    internal suspend fun ensureWorkspaceLoaded(): Boolean {
        localWorkspaceJob?.takeIf { it.isActive }?.join()
        if (!_state.value.workspaceLoaded) {
            refreshWorkspace()
            localWorkspaceJob?.join()
        }
        return _state.value.workspaceLoaded
    }

    fun createWorkspaceProject(name: String, template: WorkspaceTemplate) {
        val source = _state.value
        if (!source.mainAccessGranted || projectCreationJob?.isActive == true) return
        projectCreationJob = viewModelScope.launch {
            _state.update { it.copy(workspaceLoading = true, workspaceError = null) }
            try {
                val project = container.localWorkspace.createProject(name, template)
                if (_state.value.workspaceExternalRootUri != source.workspaceExternalRootUri) return@launch
                _state.update { it.copy(workspaceProjects = container.localWorkspace.projects.value) }
                if (_state.value.workspaceProjectId == source.workspaceProjectId) applyProjectSelection(source, project.id)
            } catch (error: CancellationException) {
                throw error
            } catch (error: Throwable) {
                _state.update { if (it.sameProjectOwner(source)) it.copy(workspaceError = error.message ?: "无法创建项目") else it }
            } finally {
                _state.update { if (it.workspaceExternalRootUri == source.workspaceExternalRootUri) it.copy(workspaceLoading = false) else it }
            }
        }
    }

    private fun AppUiState.selectProject(projectId: String?): AppUiState =
        if (workspaceProjectId == projectId) copy(workspaceError = null)
        else copy(
            workspaceProjectId = projectId, workspaceFiles = emptyList(), workspaceFilePath = null,
            workspaceEditor = null, workspacePreviewOpen = false, workspaceError = null,
        )

    fun selectWorkspaceProject(projectId: String?) {
        val current = _state.value
        if (!current.mainAccessGranted) return
        val chat = current.workspaceChat()
        if (projectId == null && chat == null) return
        if (projectId != null && current.workspaceProjects.none { it.id == projectId }) return
        if (current.route is AppRoute.Chat && chat == null) return
        viewModelScope.launch {
            try {
                applyProjectSelection(current, projectId)
            } catch (error: CancellationException) {
                throw error
            } catch (error: Throwable) {
                if (!_state.value.sameProjectOwner(current)) return@launch
                if (_state.value.route is AppRoute.Chat) {
                    _state.update { it.copy(chatError = UiError("项目切换失败", "请检查手机存储空间后重试。")) }
                } else _state.update { it.copy(workspaceError = error.message ?: "无法绑定这个项目") }
            }
        }
    }

    private suspend fun applyProjectSelection(source: AppUiState, projectId: String?) {
        // Keep rapid choices in order even when a previous write is still in flight.
        projectSelection.withLock {
            if (!_state.value.sameProjectOwner(source)) return
            if (projectId != null && container.localWorkspace.projects.value.none { it.id == projectId }) return
            val chat = source.workspaceChat()
            if (chat == null) {
                container.preferences.setWorkspaceProjectId(projectId)
            } else if (chat.sessionId != null) {
                val store = container.sessionStore
                if (store.sessions.value.none { it.id == chat.sessionId && it.origin == ConversationOrigin.Cloud }) return
                store.bindWorkspaceProject(chat.sessionId, projectId)
                if (!_state.value.sameProjectOwner(source)) return
            }
            if (_state.value.workspaceProjectId != projectId) cancelTermuxPolling()
            _state.update { it.selectProject(projectId) }
            if (chat == AppRoute.NewChat) persistCurrentDraft()
        }
        if (projectId != null && _state.value.route !is AppRoute.Chat) loadWorkspaceFiles(projectId)
    }

    internal suspend fun listComposerFiles(projectId: String): List<String> {
        val selected = _state.value
        if ((selected.route as? AppRoute.Chat)?.surface != ChatSurface.Cloud || selected.workspaceProjectId != projectId) return emptyList()
        val owner = selected.currentSessionId
        val root = selected.workspaceExternalRootUri
        fun stillBound(): Boolean {
            val state = _state.value
            if (state.route != selected.route || state.currentSessionId != owner || state.workspaceProjectId != projectId ||
                state.workspaceExternalRootUri != root || container.localWorkspace.externalRootUri.value != root) return false
            val session = owner?.let { id -> container.sessionStore.sessions.value.find { it.id == id } }
            if (owner != null && session?.origin != ConversationOrigin.Cloud) return false
            return owner == null || session?.workspaceProjectId == projectId
        }
        if (!stillBound()) return emptyList()
        if (container.localWorkspace.projects.value.none { it.id == projectId }) container.localWorkspace.refresh()
        if (!stillBound()) return emptyList()
        val files = container.localWorkspace.listFiles(projectId)
        return if (stillBound()) files.map { it.path } else emptyList()
    }

    private suspend fun loadWorkspaceFiles(projectId: String) {
        val selected = _state.value
        if (selected.workspaceProjectId != projectId) return
        try {
            val files = container.localWorkspace.listFiles(projectId).distinctBy { it.path }
            val latest = _state.value
            if (!latest.sameWorkspace(selected)) return
            val path = latest.workspaceFilePath?.takeIf { name -> files.any { it.path == name } } ?: files.firstOrNull()?.path
            _state.update {
                it.copy(workspaceProjects = container.localWorkspace.projects.value, workspaceFiles = files, workspaceError = null)
            }
            if (path == null) {
                _state.update { it.copy(workspaceFilePath = null, workspaceEditor = null, workspacePreviewOpen = false) }
            } else if (latest.workspaceFilePath == selected.workspaceFilePath && latest.workspaceEditor === selected.workspaceEditor) {
                readWorkspaceFile(projectId, path)
            }
        } catch (error: Throwable) {
            if (error is CancellationException) throw error
            if (_state.value.sameWorkspace(selected)) _state.update { it.copy(workspaceError = error.message ?: "无法读取项目文件") }
        }
    }

    fun selectWorkspaceFile(path: String) {
        val projectId = _state.value.workspaceProjectId ?: return
        viewModelScope.launch { readWorkspaceFile(projectId, path) }
    }

    private var workspaceReadRevision = 0L

    private suspend fun readWorkspaceFile(projectId: String, path: String) {
        val selected = _state.value
        if (selected.workspaceProjectId != projectId || selected.workspaceFiles.none { it.path == path }) return
        val revision = ++workspaceReadRevision
        fun isCurrent(state: AppUiState) = revision == workspaceReadRevision &&
            state.sameWorkspace(selected) && state.workspaceFilePath == path
        _state.update {
            it.copy(workspaceFilePath = path, workspaceEditor = null, workspacePreviewOpen = false, workspaceError = null)
        }
        try {
            val file = container.localWorkspace.readForEditor(projectId, path) ?: error("文件不存在或无法读取")
            _state.update { if (isCurrent(it)) it.copy(workspaceEditor = file) else it }
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            _state.update {
                if (isCurrent(it)) it.copy(workspaceFilePath = null, workspaceError = error.message ?: "无法读取文件") else it
            }
        }
    }

    fun setWorkspaceFileContent(content: String, displayed: AppUiState = _state.value) {
        _state.update { state ->
            val file = state.workspaceEditor ?: return@update state
            when {
                !state.sameWorkspace(displayed) || state.workspaceFilePath != displayed.workspaceFilePath -> state
                file.readOnlyReason != null -> state
                content.exceedsEditorLimit() -> state.copy(workspaceError = "编辑上限为 65,536 个字符、2,048 行，已保留原内容。")
                '\u0000' in content -> state.copy(workspaceError = "无法插入二进制内容。")
                else -> state.copy(workspaceEditor = file.copy(text = content), workspaceError = null)
            }
        }
    }

    fun saveWorkspaceFile(displayed: AppUiState = _state.value) {
        val selected = _state.value
        val projectId = selected.workspaceProjectId ?: return
        val path = selected.workspaceFilePath ?: return
        val file = selected.workspaceEditor ?: return
        if (!selected.sameWorkspace(displayed) || path != displayed.workspaceFilePath) return
        if (selected.workspaceSaving || file.readOnlyReason != null || file.text.exceedsEditorLimit()) return
        _state.update { it.copy(workspaceSaving = true, workspaceError = null) }
        viewModelScope.launch {
            try {
                if (!_state.value.sameWorkspace(selected) || _state.value.workspaceFilePath != path) return@launch
                container.localWorkspace.writeFile(projectId, path, file.text)
                val files = container.localWorkspace.listFiles(projectId).distinctBy { it.path }
                _state.update {
                    if (!it.sameWorkspace(selected)) it
                    else it.copy(workspaceProjects = container.localWorkspace.projects.value, workspaceFiles = files)
                }
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                _state.update {
                    if (!it.sameWorkspace(selected) || it.workspaceFilePath != path) it
                    else it.copy(workspaceError = error.message ?: "文件保存失败")
                }
            } finally {
                _state.update { it.copy(workspaceSaving = false) }
            }
        }
    }

    fun setWorkspacePreviewOpen(open: Boolean) {
        _state.update { it.copy(workspacePreviewOpen = open) }
    }

    fun setWorkspaceAiWriteEnabled(enabled: Boolean) {
        container.preferences.setWorkspaceAiWriteEnabled(enabled)
    }

    fun setWorkspaceAiExecuteEnabled(enabled: Boolean) {
        container.preferences.setWorkspaceAiExecuteEnabled(enabled)
    }

    fun setTermuxInstallSource(source: TermuxInstallSource) {
        container.preferences.setTermuxInstallSource(source)
    }

    fun setWorkspaceWebSearchEnabled(enabled: Boolean) {
        container.preferences.setWorkspaceWebSearchEnabled(enabled)
    }

    private fun AppUiState.withWorkspaceRoot(uri: String?): AppUiState {
        if (uri == workspaceExternalRootUri) return this
        return copy(workspaceExternalRootUri = uri, workspaceLoaded = false, workspaceProjects = emptyList(),
            workspaceFiles = emptyList(), workspaceFilePath = null, workspaceEditor = null, workspacePreviewOpen = false, workspaceError = null)
    }

    fun attachWorkspaceDirectory(uri: String) {
        cancelTermuxPolling()
        viewModelScope.launch {
            try {
                container.localWorkspace.attachExternalRoot(uri)
                _state.update { it.withWorkspaceRoot(uri) }
                localWorkspaceJob?.cancelAndJoin()
                refreshWorkspace()
            } catch (error: CancellationException) {
                throw error
            } catch (error: Throwable) {
                _state.update { it.copy(workspaceError = error.message ?: "无法使用这个项目目录") }
            }
        }
    }

    fun clearWorkspaceDirectory() {
        cancelTermuxPolling()
        viewModelScope.launch {
            try {
                container.localWorkspace.clearExternalRoot()
                _state.update { it.withWorkspaceRoot(null) }
                localWorkspaceJob?.cancelAndJoin()
                refreshWorkspace()
            } catch (error: CancellationException) {
                throw error
            } catch (error: Throwable) {
                _state.update { it.copy(workspaceError = error.message ?: "无法切换回应用内项目目录") }
            }
        }
    }

    fun setTermuxCommand(command: String, displayed: AppUiState = _state.value) {
        val current = _state.value
        val projectId = current.workspaceProjectId ?: return
        if (!current.sameWorkspace(displayed)) return
        if (current.termuxRunning || current.workspaceProjects.none { it.id == projectId }) return
        if (command.length > 4_000) {
            _state.update { it.copy(workspaceError = "运行命令超过 4,000 个字符，已保留修改前的命令。") }
            return
        }
        val key = current.commandDraftKey(projectId)
        _state.update {
            it.copy(
                workspaceCommandDrafts = it.workspaceCommandDrafts + (key to command), workspaceError = null,
                termuxFallbackCommand = "", termuxRunId = null, termuxOutput = TermuxFeedback(),
            )
        }
        saveWorkspaceCommands()
    }

    private fun saveWorkspaceCommands() {
        commandSaveJob?.cancel()
        commandSaveJob = viewModelScope.launch {
            delay(250)
            persistWorkspaceCommands()
        }
    }

    fun flushWorkspaceCommands() {
        if (commandSaveJob?.isActive != true) return
        commandSaveJob?.cancel()
        persistWorkspaceCommands()
    }

    private fun persistWorkspaceCommands() {
        try {
            container.preferences.workspaceCommandDrafts = _state.value.workspaceCommandDrafts
        } catch (_: Exception) {
            _state.update { it.copy(workspaceError = "运行命令暂时只能在本次打开应用期间保留。") }
        }
    }

    private fun AppUiState.workspaceLocation() = Triple(
        workspaceExternalRootUri,
        workspaceProjectId,
        workspaceProjectId?.let { id -> workspaceProjects.firstOrNull { it.id == id }?.directoryName },
    )

    private fun AppUiState.sameWorkspace(other: AppUiState) =
        mainAccessGranted && other.mainAccessGranted && workspaceLocation() == other.workspaceLocation()

    fun prepareTermuxFallback() {
        val current = _state.value
        if (!current.mainAccessGranted) return
        val uri = current.workspaceExternalRootUri ?: return
        val projectId = current.workspaceProjectId ?: return
        if (current.termuxRunning) return
        viewModelScope.launch {
            try {
                val plan = container.termuxBridge.prepareFallback(uri, projectId, current.termuxCommand)
                _state.update {
                    if (!it.sameWorkspace(current) || it.termuxCommand != current.termuxCommand || it.termuxRunning) it
                    else it.copy(termuxRunId = plan.request.runId, termuxFallbackCommand = plan.command, termuxOutput = TermuxFeedback())
                }
            } catch (error: Throwable) {
                if (error is CancellationException) throw error
                if (_state.value.sameWorkspace(current)) _state.update { it.copy(termuxOutput = TermuxFeedback(error.message ?: "无法生成 Termux 命令")) }
            }
        }
    }

    fun inspectTermux() {
        val current = _state.value
        if (!current.mainAccessGranted) return
        viewModelScope.launch {
            val environment = try {
                container.termuxBridge.inspect(current.workspaceExternalRootUri, current.workspaceProjectId)
            } catch (error: Throwable) {
                if (error is CancellationException) throw error
                TermuxEnvironment(false, false, "无法检查 Termux 环境，可尝试手动运行。")
            }
            _state.update { if (it.sameWorkspace(current)) it.copy(termuxEnvironment = environment) else it }
        }
    }

    suspend fun checkTermuxCommand(): TermuxFeedback {
        val current = _state.value
        if (!current.mainAccessGranted) return TermuxFeedback("请先登录。")
        val uri = current.workspaceExternalRootUri ?: return TermuxFeedback("请先选择共享目录。")
        val projectId = current.workspaceProjectId ?: return TermuxFeedback("请先选择项目。")
        return try {
            container.termuxBridge.checkCommand(uri, projectId, current.termuxCommand)
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            TermuxFeedback(error.message ?: "无法检测 Termux 环境。")
        }
    }

    private suspend fun confirmTermuxInstall(sessionId: String, packageName: String, source: TermuxInstallSource): Boolean {
        val request = TermuxInstallRequest(sessionId, packageName, source)
        _state.update {
            if (it.route is AppRoute.Chat && it.currentSessionId == sessionId && it.termuxInstallRequest == null) {
                it.copy(termuxInstallRequest = request)
            } else it
        }
        if (_state.value.termuxInstallRequest !== request) return false
        try {
            return withTimeoutOrNull(90_000) { request.decision.await() } == true &&
                _state.value.currentSessionId == sessionId && _state.value.route is AppRoute.Chat
        } finally {
            _state.update { if (it.termuxInstallRequest === request) it.copy(termuxInstallRequest = null) else it }
        }
    }

    fun refreshTermuxInstall() {
        viewModelScope.launch { termuxInstallations.refresh(container.localWorkspace, container.termuxBridge) }
    }

    fun dismissTermuxInstall(runId: String) {
        viewModelScope.launch { termuxInstallations.dismiss(runId) }
    }

    fun runTermuxCommand(confirmed: AppUiState = _state.value) {
        if (!_state.value.mainAccessGranted) return
        val current = _state.value
        val uri = current.workspaceExternalRootUri ?: return
        val projectId = current.workspaceProjectId ?: return
        if (current.termuxRunning || !current.sameWorkspace(confirmed) || current.termuxCommand != confirmed.termuxCommand) return
        _state.update { it.copy(termuxRunning = true, termuxFallbackCommand = "", termuxRunId = null, termuxOutput = TermuxFeedback()) }
        termuxPollingJob = viewModelScope.launch(start = CoroutineStart.LAZY) {
            try {
                val command = validateTermuxCommand(current.termuxCommand)
                val environment = container.termuxBridge.inspect(uri, projectId)
                if (!_state.value.sameWorkspace(current) || _state.value.termuxCommand != current.termuxCommand) return@launch
                _state.update { it.copy(termuxEnvironment = environment) }
                require(environment.usable) { environment.message }
                val request = container.termuxBridge.execute(uri, projectId, command)
                if (!_state.value.sameWorkspace(current)) return@launch
                _state.update { it.copy(termuxRunId = request.runId, termuxOutput = TermuxFeedback("已发送到 Termux，等待输出…")) }
                var started = false
                repeat(600) { poll ->
                    delay(1_000)
                    when (readTermuxOutput(projectId, request.runId)) {
                        TermuxProgress.Finished -> return@launch
                        TermuxProgress.Running -> started = true
                        TermuxProgress.Waiting -> if (!started && poll >= 14) {
                            _state.update { it.copy(termuxOutput = TermuxFeedback("尚未收到日志或回执。请先检查 Termux 通知和存储授权，再读取运行结果，避免重复执行。")) }
                            return@launch
                        }
                    }
                }
                _state.update { it.copy(termuxOutput = TermuxFeedback(it.termuxOutput.text + "\n等待输出超时，请先在 Termux 确认执行状态。")) }
            } catch (error: CancellationException) {
                throw error
            } catch (error: Throwable) {
                if (_state.value.sameWorkspace(current)) _state.update { it.copy(termuxOutput = TermuxFeedback(error.message ?: "Termux 执行失败")) }
            } finally {
                if (termuxPollingJob === currentCoroutineContext()[Job]) _state.update { it.copy(termuxRunning = false) }
            }
        }
        termuxPollingJob?.start()
    }

    fun readTermuxResult() {
        val current = _state.value
        val projectId = current.workspaceProjectId ?: return
        val runId = current.termuxRunId ?: return
        if (current.termuxRunning) return
        viewModelScope.launch {
            if (readTermuxOutput(projectId, runId) == TermuxProgress.Waiting && current.termuxFallbackCommand.isNotEmpty()) {
                _state.update { if (it.termuxRunId != runId) it else it.copy(termuxOutput = TermuxFeedback("尚未收到结果，请在 Termux 执行复制的命令后再读取。")) }
            }
        }
    }

    private enum class TermuxProgress { Waiting, Running, Finished }

    private suspend fun readTermuxOutput(projectId: String, runId: String): TermuxProgress {
        val raw = try {
            container.localWorkspace.readExecutionLog(projectId, runId)
        } catch (error: Throwable) {
            if (error is CancellationException) throw error
            if (_state.value.termuxRunId == runId) _state.update { it.copy(termuxOutput = TermuxFeedback(error.message ?: "无法读取 Termux 输出")) }
            return TermuxProgress.Finished
        }
        if (_state.value.termuxRunId != runId || _state.value.workspaceProjectId != projectId) return TermuxProgress.Finished
        if (raw == null) {
            val receipt = container.termuxBridge.resultWithoutLog(projectId, runId) ?: return TermuxProgress.Waiting
            _state.update { it.copy(termuxOutput = TermuxFeedback(receipt)) }
            return TermuxProgress.Finished
        }
        val (output, finished) = formatTermuxOutput(raw)
        _state.update { it.copy(termuxOutput = if (output.text.isBlank()) TermuxFeedback("等待命令输出…") else output) }
        return if (finished) TermuxProgress.Finished else TermuxProgress.Running
    }

    private fun cancelTermuxPolling() {
        termuxPollingJob?.cancel()
        termuxPollingJob = null
        _state.update { it.copy(termuxRunning = false, termuxRunId = null, termuxFallbackCommand = "", termuxOutput = TermuxFeedback()) }
    }

    fun deleteWorkspaceProject(projectId: String) {
        if (!_state.value.mainAccessGranted) return
        val draftKey = _state.value.commandDraftKey(projectId)
        cancelTermuxPolling()
        viewModelScope.launch {
            try {
                val previousDefaultProjectId = container.preferences.workspaceProjectId.value
                container.localWorkspace.deleteProject(projectId)
                _state.update { it.copy(workspaceCommandDrafts = it.workspaceCommandDrafts - draftKey) }
                saveWorkspaceCommands()
                val remaining = container.localWorkspace.projects.value
                container.sessionStore.sessions.value
                    .filter { session ->
                        session.origin == ConversationOrigin.Cloud && session.workspaceProjectId == projectId
                    }
                    .forEach { session -> container.sessionStore.bindWorkspaceProject(session.id, null) }
                val nextDefaultProjectId = if (previousDefaultProjectId == projectId) remaining.firstOrNull()?.id else previousDefaultProjectId
                container.preferences.setWorkspaceProjectId(nextDefaultProjectId)
                val visibleProjectId = when {
                    _state.value.workspaceProjectId == projectId -> nextDefaultProjectId.takeIf { _state.value.browsingWorkspace() }
                    else -> _state.value.workspaceProjectId
                }
                _state.update { it.copy(workspaceProjects = remaining, workspaceProjectId = visibleProjectId, workspaceFiles = emptyList(), workspaceFilePath = null, workspaceEditor = null, workspacePreviewOpen = false, workspaceError = null) }
                visibleProjectId?.let { loadWorkspaceFiles(it) }
            } catch (error: Throwable) {
                if (error is CancellationException) throw error
                _state.update { it.copy(workspaceError = error.message ?: "无法删除项目") }
            }
        }
    }

    fun openDataSettings() = navigate(AppRoute.SettingsData)


    private val updateController = org.agent567.android.ui.updates.AppUpdateController(container.preferences, { container.client.models.checkAppUpdate() })
    val appUpdates = updateController.state

    fun checkAppUpdateAutomatically() { viewModelScope.launch { updateController.check(automatic = true) } }
    fun dismissUpdateNotice() = updateController.dismiss()
    fun checkAppUpdate(onResult: (org.agent567.android.core.api.AppUpdateCheckResult) -> Unit) {
        viewModelScope.launch { updateController.check(automatic = false)?.let(onResult) }
    }

    fun openAbout() = navigate(AppRoute.About)
    fun openAccount() = navigate(AppRoute.Account)

    fun saveProfileName(name: String, onComplete: (String?) -> Unit) {
        val user = _state.value.user ?: return
        val revision = authRevision
        val client = container.client
        viewModelScope.launch(org.agent567.android.app.RequestClientContext(client)) {
            try {
                val updated = withContext(Dispatchers.IO) { client.auth.updateDisplayName(user, name) }
                if (!isCurrentAccount(client, revision) || _state.value.user?.id != user.id) {
                    onComplete("账号或线路已变化，请刷新个人资料")
                    return@launch
                }
                withContext(Dispatchers.IO) { authPersistence.withLock {
                    if (isCurrentAccount(client, revision)) container.preferences.authUsername = updated.nickname.ifBlank { updated.username }
                } }
                if (!isCurrentAccount(client, revision)) return@launch
                _state.update { it.copy(user = updated) }
                onComplete(null)
            } catch (error: CancellationException) { throw error }
            catch (error: Exception) { onComplete(ErrorMapper.from(error).message) }
        }
    }

    fun changeProfilePassword(original: String, password: String, onComplete: (String?) -> Unit) =
        runProfileAction(onComplete, afterSuccess = {
            if (container.preferences.authLoginType == "account") container.preferences.authPassword = password
            container.preferences.authToken = container.tokenStore.accessToken
            container.preferences.authRefreshToken = container.tokenStore.refreshToken
        }) { client, user -> client.auth.updatePassword(user, original, password); null }

    fun sendProfileEmailCode(email: String, onComplete: (String?) -> Unit) =
        runProfileAction(onComplete) { client, user -> client.auth.sendBindingEmailCode(user, email); null }

    fun bindProfileEmail(email: String, code: String, onComplete: (String?) -> Unit) =
        runProfileAction(onComplete) { client, user -> client.auth.bindEmail(user, email, code) }

    private fun runProfileAction(
        onComplete: (String?) -> Unit,
        afterSuccess: () -> Unit = {},
        action: suspend (org.agent567.android.core.Agent567Client, User) -> User?,
    ) {
        val user = _state.value.user ?: return onComplete("请先登录")
        val client = container.client
        val revision = authRevision
        viewModelScope.launch(org.agent567.android.app.RequestClientContext(client)) {
            try {
                val updated = withContext(Dispatchers.IO) { action(client, user) }
                if (!isCurrentAccount(client, revision) || _state.value.user?.id != user.id) {
                    onComplete("账号或线路已变化，请重新打开个人资料")
                    return@launch
                }
                withContext(Dispatchers.IO) { authPersistence.withLock {
                    if (isCurrentAccount(client, revision)) afterSuccess()
                } }
                if (!isCurrentAccount(client, revision)) return@launch
                if (updated != null) _state.update { it.copy(user = updated) }
                onComplete(null)
            } catch (error: CancellationException) { throw error }
            catch (error: Exception) { onComplete(ErrorMapper.from(error).message) }
        }
    }

    /** 登录后继续用户刚刚发起的高意图操作，避免登录成功后把用户丢回首页。 */
    fun openCloudConversation() {
        if (container.tokenStore.accessToken.isNullOrBlank()) {
            pendingLoginAction = PendingLoginAction.CloudConversation
            openLogin()
        } else {
            newChat(pendingNewChatDraft.also { pendingNewChatDraft = "" })
        }
    }

    fun selectMainTab(tab: MainTab) {
        val state = _state.value
        if (!state.mainAccessGranted) return
        if (state.route == AppRoute.Sessions && tab == MainTab.Sessions && state.backStack.isEmpty()) return
        if (tab == MainTab.Assistant && currentAssistantOwner() != null) return
        when (tab) {
            MainTab.Devices -> {
                clearRemoteError()
                navigate(AppRoute.RemoteDevices, parents = emptyList())
            }
            MainTab.Sessions -> {
                _state.update { it.copy(sessionFilterIndex = 0, sessionQuery = "") }
                navigate(AppRoute.Sessions, parents = emptyList())
                loadDesktopSessions()
            }
            MainTab.Programming -> {
                navigate(AppRoute.Programming, parents = emptyList())
                _state.update { it.selectProject(container.preferences.workspaceProjectId.value) }
            }
            MainTab.Assistant -> openPhoneChat(assistant = true)
        }
    }

    private suspend fun createPhoneSession(
        assistantOwnerId: Long? = null,
        newAssistantTitle: String? = null,
        projectId: String? = null,
    ): org.agent567.android.domain.session.ChatSession {
        val model = currentModel()
        return container.sessionStore.createSession(
            title = newAssistantTitle ?: if (assistantOwnerId == null) SessionStore.DEFAULT_TITLE else Str.tabAssistant,
            modelId = model?.id,
            modelName = model?.name,
            workspaceProjectId = projectId,
            assistantOwnerId = assistantOwnerId,
            createAdditionalAssistant = newAssistantTitle != null,
        )
    }

    private var creatingAssistant: Job? = null

    private fun openPhoneChat(
        assistant: Boolean,
        newAssistantTitle: String? = null,
        projectId: String? = null,
    ) {
        if (!_state.value.mainAccessGranted) return
        val source = _state.value.route
        val owner = container.preferences.authUserId
        val revision = authRevision
        if (assistant && newAssistantTitle == null) {
            container.sessionStore.selectedAssistant(owner)?.let {
                openChat(it.id)
                return
            }
        }
        fun sameAccount() = revision == authRevision && owner == container.preferences.authUserId
        fun stillCurrent() = _state.value.route === source && sameAccount()
        val job = viewModelScope.launch {
            if (!sameAccount()) return@launch
            val session = try {
                createPhoneSession(if (assistant) owner else null, newAssistantTitle, projectId)
            } catch (error: CancellationException) {
                throw error
            } catch (_: Exception) {
                if (stillCurrent()) _state.update { it.copy(phoneChatOpenFailed = true) }
                return@launch
            }
            if (!stillCurrent()) {
                if (!assistant) deleteEmptyDraftSessionOnExit(session.id)
                return@launch
            }
            if (!assistant) newPhoneDraft = NewPhoneDraft(session.id, container.preferences.lastSessionId)
            openChat(session.id, title = session.title)
            if (source is AppRoute.Chat) source.sessionId?.let(::deleteEmptyDraftSessionOnExit)
        }
        if (newAssistantTitle != null) creatingAssistant = job
    }

    private fun currentAssistantOwner(targetId: String? = null): Long? {
        val state = _state.value
        val route = state.route as? AppRoute.Chat ?: return null
        if (!route.isAssistant || state.loggingOut) return null
        val owner = container.preferences.authUserId
        val sessions = container.sessionStore.sessions.value
        fun owns(id: String?) = sessions.any { it.id == id && it.assistantOwnerId == owner }
        return owner.takeIf { owns(route.sessionId) && (targetId == null || owns(targetId)) }
    }

    fun createAssistant(title: String) {
        if (currentAssistantOwner() == null || title.isBlank() || creatingAssistant?.isActive == true) return
        openPhoneChat(assistant = true, newAssistantTitle = title.trim())
    }

    fun switchAssistant(sessionId: String) {
        if (sessionId == _state.value.currentSessionId || currentAssistantOwner(sessionId) == null) return
        openChat(sessionId)
    }

    fun renameAssistant(sessionId: String, title: String) {
        val owner = currentAssistantOwner(sessionId) ?: return
        val name = title.trim()
        if (name.isEmpty()) return
        val revision = authRevision
        viewModelScope.launch {
            if (revision != authRevision || owner != container.preferences.authUserId) return@launch
            try {
                container.sessionStore.renameAssistant(owner, sessionId, name)
                if (revision != authRevision || owner != container.preferences.authUserId) return@launch
                _state.update { state ->
                    fun renamed(route: AppRoute) =
                        if (route is AppRoute.Chat && route.isAssistant && route.sessionId == sessionId) route.copy(title = name) else route
                    state.copy(route = renamed(state.route), backStack = state.backStack.map(::renamed))
                }
            } catch (error: CancellationException) {
                throw error
            } catch (_: Exception) {
                if (revision == authRevision && currentAssistantOwner() == owner) {
                    _state.update { it.copy(chatError = UiError("重命名失败", "请检查手机存储空间后重试。", UiErrorAction.None)) }
                }
            }
        }
    }

    fun dismissPhoneChatError() = _state.update { it.copy(phoneChatOpenFailed = false) }

    fun startNewPhoneChat() {
        val chat = _state.value.route as? AppRoute.Chat ?: return
        if (chat.surface != ChatSurface.Cloud || chat.sessionId == null) return
        openPhoneChat(assistant = false)
    }

    fun openProfile() {
        refreshGroupCatalog()
        navigate(AppRoute.Me)
    }

    fun openSessionHistory() = selectMainTab(MainTab.Sessions)

    fun openNewPhoneDraft() {
        if (_state.value.route != AppRoute.NewChat || cachedDraftOwner != composerOwner()) openChat(null, isEntry = true)
    }

    fun startFromSessionList() {
        if (_state.value.sessionFilterIndex == 1) openNewConversation(channelIndex = 0)
        else openNewPhoneDraft()
    }

    fun openSessionItem(item: SessionListItem) {
        if (item.remoteSessionId != null && container.sessionStore.sessions.value.none { it.id == item.id }) {
            openDesktopSession(item.remoteSessionId, item.title, item.remoteDeviceId)
        } else {
            openChat(item.id, if (item.isCloud) ChatSurface.Cloud else ChatSurface.Desktop, item.title, item.remoteDeviceId)
        }
    }

    fun openRemoteDevices() {
        if (_state.value.route != AppRoute.RemoteDevices) clearRemoteError()
        navigate(AppRoute.RemoteDevices)
    }

    fun setToolboxQuery(query: String) {
        _state.update { it.copy(toolboxQuery = query) }
    }

    fun refreshToolbox(deviceId: String) = loadToolbox(deviceId, install = null)

    fun installToolboxAbility(deviceId: String, ability: RemoteToolboxAbility) {
        if (!ability.installable || ability.installed || ability.type !in setOf("skill", "plugin")) return
        val current = _state.value
        if (current.toolboxDeviceId != deviceId || ability !in current.toolboxAbilities) return
        loadToolbox(deviceId, install = ability)
    }

    private var toolboxJob: Job? = null

    private fun loadToolbox(deviceId: String, install: RemoteToolboxAbility?) {
        val current = _state.value
        if (current.route != AppRoute.DeviceCapabilities(deviceId)) return
        val sameDevice = current.toolboxDeviceId == deviceId
        if (sameDevice && current.toolboxLoading && toolboxJob?.isActive == true) return
        val gateway = container.remoteConversationGateway
        val online = gateway.devices.value.any { it.id == deviceId && it.status == DeviceStatus.Online }
        _state.update { it.copy(
            toolboxDeviceId = deviceId,
            toolboxAbilities = if (sameDevice && online) it.toolboxAbilities else emptyList(),
            toolboxQuery = if (sameDevice) it.toolboxQuery else "",
            toolboxLoading = online,
            toolboxError = null,
        ) }
        toolboxJob?.cancel()
        if (!online) return
        toolboxJob = viewModelScope.launch {
            try {
                if (install != null && gateway.installDesktopToolboxAbility(deviceId, install.type, install.slug) != true) {
                    throw RemoteConversationException("未收到安装确认，请刷新目录核对安装结果")
                }
                currentCoroutineContext().ensureActive()
                val abilities = gateway.readDesktopToolbox(deviceId)
                    ?: throw RemoteConversationException("暂时无法读取能力目录，请刷新重试")
                currentCoroutineContext().ensureActive()
                _state.update { it.copy(toolboxAbilities = abilities, toolboxLoading = false) }
            } catch (error: Throwable) {
                if (error is CancellationException) throw error
                currentCoroutineContext().ensureActive()
                _state.update { it.copy(toolboxLoading = false, toolboxError = ErrorMapper.from(error).message) }
            }
        }
    }

    fun openDeviceDetail(deviceId: String) {
        navigate(AppRoute.DeviceDetail(deviceId))
    }

    fun viewChatComputer() {
        val chat = _state.value.route as? AppRoute.Chat ?: return
        if (chat.surface != ChatSurface.Desktop) return
        val deviceId = chat.deviceId ?: container.sessionStore.sessions.value.firstOrNull { it.id == chat.sessionId }?.remoteDeviceId ?: return
        navigate(AppRoute.DeviceDetail(deviceId))
    }

    fun openDeviceCapabilities(deviceId: String) {
        navigate(AppRoute.DeviceCapabilities(deviceId))
    }

    fun openNewConversation(channelIndex: Int = 1) {
        _state.update { it.copy(newConversationChannelIndex = channelIndex) }
        navigate(AppRoute.NewConversation())
    }

    fun setNewConversationChannel(index: Int) {
        _state.update { it.copy(newConversationChannelIndex = index) }
    }

    fun setDiscoverChannel(index: Int) {
        _state.update { it.copy(discoverChannelIndex = index) }
    }

    fun handlePairingInvite(target: String) {
        if (!_state.value.mainAccessGranted) return
        val invite = parsePairingInvite(target)
        if (invite == null) {
            openRemoteDevices()
            _state.update {
                it.copy(remoteIssue = RemoteConnectionIssue(UiError(Str.invalidPairingInvite, Str.invalidPairingInviteHint)))
            }
            return
        }
        if (_state.value.route == AppRoute.NewChat) openRemoteDevices()
        connectDesktop(target, invite)
    }

    fun connectDesktop(target: String) {
        if (!_state.value.mainAccessGranted) return
        val value = target.trim()
        if (value.startsWith("agent567://") || value.startsWith("vetta://")) handlePairingInvite(value)
        else connectDesktop(value, invite = null)
    }

    private fun connectDesktop(target: String, invite: PairingInvite?) {
        if (pairingConnectJob != null || invite != null && !checkPairingRecords()) return
        val previousRestore = invite?.let { restoringDesktops.remove(it.pairingId) }
        previousRestore?.cancel()
        val gateway = container.remoteConversationGateway
        val initialIds = gateway.devices.value.map { it.id }.toSet()
        val routeBeforeConnect = _state.value.route
        _state.update { it.copy(remoteConnecting = true, remoteIssue = null) }
        val connect = viewModelScope.launch(start = CoroutineStart.LAZY) {
            try {
                previousRestore?.join()
                var pairedId: String? = null
                val connected = if (invite == null) gateway.connect(target) else {
                    val saved = savedDesktops.firstOrNull { it.invite.pairingId == invite.pairingId }
                    val pending = container.preferences.pendingDesktopPairings.firstOrNull { it.invite.pairingId == invite.pairingId }
                    val existing = saved ?: pending
                    val updated = existing?.refreshAddresses(invite)
                    if (existing != null && updated == null) throw RemotePairingIdentityChanged()
                    if (updated == null && invite.bootstrapSecret == null) {
                        showRemoteConnectError(Str.remoteResumeInviteNeedsPairing)
                        return@launch
                    }
                    val credentials = updated ?: PairedDesktopCredentials.enroll(invite).also {
                        // The relay can bind this secret before the first hello acknowledgement arrives.
                        container.preferences.addPendingPairing(it)
                    }
                    pairedId = credentials.mobileDeviceId
                    connectPairedDesktop(credentials, resumeFirst = updated != null)
                }
                if (!connected) {
                    showPairingFailure(invite)
                    return@launch
                }
                if (_state.value.route != routeBeforeConnect) return@launch
                val deviceId = pairedId?.let(gateway::deviceIdForPairing)
                val device = if (deviceId != null) gateway.devices.value.firstOrNull { it.id == deviceId }
                    else gateway.devices.value.singleOrNull { it.id !in initialIds } ?: gateway.devices.value.singleOrNull()
                if (routeBeforeConnect == AppRoute.RemoteDevices && device != null) openDeviceDetail(device.id)
            } catch (error: Throwable) {
                if (error is CancellationException) throw error
                if (error is RemotePairingIdentityChanged) showPairingIdentityWarning() else showPairingFailure(invite)
                org.agent567.android.domain.remote.connection.PlatformRemoteLogger.warn(
                    "remote pairing connection failed",
                    mapOf("errorType" to error::class.simpleName, "error" to safeRemoteConnectionError(error)),
                )
            } finally {
                if (pairingConnectJob === currentCoroutineContext()[Job]) {
                    pairingConnectJob = null
                    connectingPairingId = null
                    publishDesktopList()
                }
            }
        }
        connectingPairingId = invite?.pairingId
        pairingConnectJob = connect
        connect.start()
    }

    private fun showPairingFailure(invite: PairingInvite?) {
        val saved = invite?.let { target -> savedDesktops.firstOrNull { it.invite.pairingId == target.pairingId } }
        val message = saved?.deviceName?.let { "$it · ${Str.remoteConnectFailedHint}" } ?: Str.remoteConnectFailedHint
        showRemoteConnectError(message, saved?.deviceId, invite?.pairingId)
    }

    private fun showPairingIdentityWarning() {
        val warning = UiError(Str.remoteIdentityReview, Str.remotePairingChangedHint)
        _state.update { it.copy(remoteIssue = RemoteConnectionIssue(warning)) }
    }

    private fun showRemoteConnectError(message: String, deviceId: String? = null, pairingId: String? = null) {
        val issue = RemoteConnectionIssue(UiError(Str.remoteConnectFailed, message), deviceId, pairingId)
        _state.update { state ->
            if (deviceId != null && state.devices.any { it.id == deviceId && it.status == DeviceStatus.Online }) state
            else state.copy(remoteIssue = issue)
        }
    }

    private fun publishDesktopList(live: List<DesktopDevice> = container.remoteConversationGateway.devices.value) {
        if (!_state.value.mainAccessGranted) return
        val knownIds = live.mapTo(mutableSetOf()) { it.id }
        val remembered = savedDesktops.mapNotNull { record ->
            val id = record.deviceId ?: return@mapNotNull null
            if (!knownIds.add(id)) return@mapNotNull null
            val restoring = record.invite.pairingId in restoringDesktops
            DesktopDevice(
                id = id, name = record.deviceName ?: id, osLabel = record.osLabel ?: Str.desktopDevice,
                host = "", status = if (restoring) DeviceStatus.Connecting else DeviceStatus.Offline,
                channel = org.agent567.android.domain.device.ConnectChannel.Remote,
            )
        }
        val connecting = pairingConnectJob != null || restoringDesktops.isNotEmpty()
        val devices = live + remembered
        val online = devices.filter { it.status == DeviceStatus.Online }.mapTo(mutableSetOf()) { it.id }
        val waiting = connecting || devices.any { it.status == DeviceStatus.Connecting }
        // Publish the device and its catalog together, including explicit disconnects.
        (catalogJobs.keys - online).forEach { catalogJobs.remove(it)?.cancel() }
        catalogErrors.keys.retainAll(online)
        partialCatalogs.retainAll(online)
        val toolboxOffline = _state.value.toolboxDeviceId?.let { it !in online } == true
        if (toolboxOffline) toolboxJob?.cancel()
        _state.update { state ->
            val showCatalog = state.route == AppRoute.Sessions || state.route == AppRoute.TaskCenter
            val awaitingCatalog = online.isEmpty() && (showCatalog || state.desktopSessionsLoading)
            val issue = state.remoteIssue
            val recovered = issue?.deviceId in online || issue?.pairingId != null && savedDesktops.any {
                it.invite.pairingId == issue.pairingId && it.deviceId in online
            }
            state.copy(
                devices = devices,
                remoteConnecting = connecting,
                remoteIssue = issue.takeUnless { recovered },
                desktopIdentityWarnings = state.desktopIdentityWarnings.intersect(knownIds) - online,
                toolboxAbilities = if (toolboxOffline) emptyList() else state.toolboxAbilities,
                toolboxLoading = !toolboxOffline && state.toolboxLoading,
                toolboxError = if (toolboxOffline) null else state.toolboxError,
                remoteDesktopSessions = state.remoteDesktopSessions.filter { it.deviceId in online },
                desktopSessionsLoading = if (awaitingCatalog) waiting else catalogJobs.isNotEmpty(),
                desktopSessionsError = when {
                    awaitingCatalog -> Str.desktopSessionConnectFirst.takeUnless { waiting || state.route == AppRoute.TaskCenter }
                    state.desktopSessionsError == Str.resultInboxFailed -> state.desktopSessionsError
                    else -> catalogErrors.values.firstOrNull()
                },
                desktopSessionsWarning = catalogWarning,
            )
        }
    }

    private suspend fun connectPairedDesktop(
        credentials: PairedDesktopCredentials,
        resumeFirst: Boolean,
        resumeOnly: Boolean = false,
    ): Boolean {
        var authenticated = credentials
        val gateway = container.remoteConversationGateway
        val targets = if (resumeOnly) credentials.targets().map { it.copy(bootstrap = null) } else credentials.targets()
        return gateway.connectPaired(targets, credentials.mobileDeviceId, resumeFirst) { route ->
            withContext(Dispatchers.Main.immediate) {
                val preferences = container.preferences
                val pending = preferences.pendingDesktopPairings.any { it.mobileDeviceId == credentials.mobileDeviceId }
                if (!pending && savedDesktops.none { it.mobileDeviceId == credentials.mobileDeviceId }) return@withContext
                val id = gateway.deviceIdForPairing(credentials.mobileDeviceId)
                authenticated = authenticated.authenticated(route, gateway.devices.value.firstOrNull { it.id == id })
                preferences.rememberDesktop(authenticated)
                savedDesktops = preferences.pairedDesktops
                if (pending) preferences.clearPendingPairing(credentials.mobileDeviceId)
                publishDesktopList()
            }
        }
    }

    private fun checkPairingRecords(): Boolean {
        if (container.preferences.pairingRecordsReadable()) return true
        val issue = UiError("无法读取配对记录", "本机配对记录已保留，请解锁手机后重试。")
        _state.update { it.copy(remoteIssue = RemoteConnectionIssue(issue)) }
        return false
    }

    fun disconnectDesktop(deviceId: String) {
        if (!checkPairingRecords()) return
        val record = savedDesktops.firstOrNull { it.deviceId == deviceId }
        val restoring = record?.let { restoringDesktops.remove(it.invite.pairingId) }
        restoring?.cancel()
        container.preferences.forgetDesktop(deviceId)
        savedDesktops = container.preferences.pairedDesktops
        viewModelScope.launch {
            restoring?.join()
            container.remoteConversationGateway.disconnect(deviceId)
            publishDesktopList()
            resultInboxCoordinator.removeDevice(deviceId)
            if (_state.value.route == AppRoute.DeviceDetail(deviceId)) navigateBackFromSecondary()
        }
    }

    fun reconnectDesktop(deviceId: String) {
        if (!_state.value.mainAccessGranted) return
        val record = savedDesktops.firstOrNull { it.deviceId == deviceId } ?: return
        restoreDesktop(record)
        if (_state.value.route == AppRoute.DeviceDetail(deviceId)) navigateBackFromSecondary()
    }

    internal fun recoverConnections() {
        val state = _state.value
        if (!state.mainAccessGranted || container.networkAvailability.value == NetworkAvailability.Unavailable) return
        val gateway = container.remoteConversationGateway
        if (!gateway.retryConnection()) restorePairedDesktopConnection()
        val route = state.route as? AppRoute.Chat ?: return
        val sid = route.sessionId ?: return
        if (route.surface != ChatSurface.Desktop || state.currentSessionId != sid || isSessionBusy(sid)) return
        val pending = container.sessionStore.sessions.value.firstOrNull { it.id == sid }?.pendingRemoteTurn ?: return
        if (gateway.devices.value.any { it.id == pending.deviceId && it.status == DeviceStatus.Online }) {
            resumePendingRemoteTurn(sid)
        }
    }

    private fun restorePairedDesktopConnection() {
        if (!checkPairingRecords()) return
        val live = container.remoteConversationGateway.devices.value
        // A lost first acknowledgement can leave another computer pending. Resume only on
        // startup, keeping any new enrollment request for an explicit scan.
        val records = (savedDesktops + container.preferences.pendingDesktopPairings).distinctBy { it.invite.pairingId }
        for (record in records) {
            if (live.any { it.id == record.deviceId && it.status != DeviceStatus.Offline }) continue
            if (record.deviceId == null && live.isNotEmpty() && container.remoteConversationGateway.deviceIdForPairing(record.mobileDeviceId) != null) continue
            restoreDesktop(record, automatic = true)
        }
    }

    private fun restoreDesktop(credentials: PairedDesktopCredentials, automatic: Boolean = false) {
        val pairingId = credentials.invite.pairingId
        if (pairingId == connectingPairingId || pairingId in restoringDesktops) return
        if (!automatic) clearRemoteError()
        val pending = savedDesktops.none { it.mobileDeviceId == credentials.mobileDeviceId }
        val restore = viewModelScope.launch(start = CoroutineStart.LAZY) {
            try {
                for (attempt in 0..(if (pending) 0 else 2)) {
                    if (attempt > 0) delay(attempt * 2_000L)
                    val connected = try {
                        connectPairedDesktop(credentials, resumeFirst = true, resumeOnly = pending)
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (_: RemotePairingIdentityChanged) {
                        // A background resume may belong to a different computer or an unfinished enrollment.
                        // Keep its warning on the saved device. Explicit scans still verify trust immediately.
                        val id = credentials.deviceId
                        if (id != null) {
                            _state.update { state ->
                                if (state.devices.any { it.id == id && it.status == DeviceStatus.Online }) state
                                else state.copy(desktopIdentityWarnings = state.desktopIdentityWarnings + id)
                            }
                        } else if (!automatic) showPairingIdentityWarning()
                        return@launch
                    } catch (_: Exception) {
                        false
                    }
                    if (!connected) continue
                    if (!_state.value.mainAccessGranted) return@launch
                    val chat = _state.value.route as? AppRoute.Chat
                    val owner = container.remoteConversationGateway.deviceIdForPairing(credentials.mobileDeviceId)
                    if (chat?.surface == ChatSurface.Desktop && chat.sessionId != null && chat.deviceId == owner) {
                        val session = container.sessionStore.getSession(chat.sessionId)
                        if (session?.remoteSessionId != null && session.pendingRemoteTurn == null && !isSessionBusy(session.id)) {
                            loadDesktopSessionDetail(session.id, session.remoteSessionId)
                        }
                    }
                    return@launch
                }
                if (pending || automatic) return@launch
                showRemoteConnectError(credentials.deviceName?.let { "$it · ${Str.remoteConnectFailedHint}" } ?: Str.remoteConnectFailedHint, credentials.deviceId)
            } finally {
                if (restoringDesktops[pairingId] === currentCoroutineContext()[Job]) {
                    restoringDesktops.remove(pairingId)
                    publishDesktopList()
                }
            }
        }
        restoringDesktops[pairingId] = restore
        publishDesktopList()
        restore.start()
    }

    fun setSessionQuery(query: String) {
        _state.update { it.copy(sessionQuery = query) }
    }

    fun setSessionFilter(index: Int) {
        _state.update { it.copy(sessionFilterIndex = index) }
        if (index == 1) loadDesktopSessions()
    }

    fun openDesktopSessions() {
        _state.update { it.copy(sessionFilterIndex = 1) }
        navigate(AppRoute.Sessions)
        loadDesktopSessions()
    }

    fun refreshDesktopSessions() {
        loadDesktopSessions()
    }

    fun startDraftHandoff(sessionId: String?) {
        val chat = _state.value.route as? AppRoute.Chat ?: return
        if (chat.surface != ChatSurface.Cloud || sessionId == null) return
        _state.update { it.copy(draftHandoff = DraftHandoffState(sessionId = sessionId, selectionMode = true)) }
    }

    fun toggleDraftHandoffMessage(messageId: String) {
        val current = _state.value.draftHandoff
        val message = _state.value.messages.firstOrNull { it.id == messageId } ?: return
        if (!isMessageSelectableForDraftHandoff(message)) return
        val next = if (messageId in current.selectedMessageIds) current.selectedMessageIds - messageId
        else if (current.selectedMessageIds.size >= DRAFT_HANDOFF_MAX_MESSAGES) current.selectedMessageIds
        else current.selectedMessageIds + messageId
        _state.update { it.copy(draftHandoff = current.copy(selectedMessageIds = next, error = null, pendingSignature = null, pendingIdempotencyKey = null)) }
    }

    fun clearDraftHandoffSelection() = _state.update { it.copy(draftHandoff = it.draftHandoff.copy(selectedMessageIds = emptyList(), previewOpen = false, error = null)) }

    fun exitDraftHandoff() = _state.update { it.copy(draftHandoff = DraftHandoffState()) }

    fun openDraftHandoffPreview() {
        val current = _state.value
        val handoff = current.draftHandoff
        val text = formatDraftHandoffText(current.messages, handoff.selectedMessageIds)
        val error = validateDraftHandoffText(text)
        if (handoff.selectedMessageIds.isEmpty() || error != null) {
            _state.update { it.copy(draftHandoff = handoff.copy(error = error ?: Str.draftHandoffSelectHint)) }
            return
        }
        val device = resolveDraftHandoffDevice(current.devices, handoff.targetDeviceId)
        _state.update { it.copy(draftHandoff = handoff.copy(previewOpen = true, targetDeviceId = handoff.targetDeviceId ?: device?.id, error = null)) }
        refreshDraftHandoffTarget()
    }

    fun setDraftHandoffDevice(deviceId: String) {
        val state = _state.value
        val current = state.draftHandoff
        if (current.sending || !current.previewOpen || deviceId == current.targetDeviceId) return
        if (state.devices.none { it.id == deviceId && it.status == DeviceStatus.Online }) return
        _state.update { it.copy(draftHandoff = current.copy(
            targetDeviceId = deviceId, targetSessionId = null, desktopSupported = null,
            availableSessions = emptyList(), pendingIdempotencyKey = null, pendingSignature = null, error = null,
        )) }
        refreshDraftHandoffTarget()
    }

    fun refreshDraftHandoffTarget() {
        val handoff = _state.value.draftHandoff
        if (!handoff.previewOpen || handoff.sending) return
        handoffTargetJob?.cancel()
        val device = resolveDraftHandoffDevice(_state.value.devices, handoff.targetDeviceId)
        if (device?.status != DeviceStatus.Online) {
            _state.update { it.copy(draftHandoff = handoff.copy(desktopSupported = false,
                sessionsLoading = false, availableSessions = emptyList(), error = Str.draftHandoffDesktopOffline)) }
            return
        }
        _state.update { it.copy(draftHandoff = handoff.copy(targetDeviceId = device.id, sessionsLoading = true, error = null)) }
        handoffTargetJob = viewModelScope.launch {
            try {
                val supported = container.remoteConversationGateway.supportsDesktopDraftAppend(device.id)
                val sessions = if (handoff.targetType == RemoteDraftTargetType.Existing && supported == true)
                    container.remoteConversationGateway.readDesktopSessionCatalog(device.id)?.sessions.orEmpty() else emptyList()
                currentCoroutineContext().ensureActive()
                _state.update { state ->
                    val target = state.draftHandoff
                    if (target.targetDeviceId != device.id || target.sessionId != handoff.sessionId) state
                    else state.copy(draftHandoff = target.copy(desktopSupported = supported,
                        availableSessions = sessions, sessionsLoading = false,
                        targetSessionId = target.targetSessionId?.takeIf { id -> sessions.any { it.id == id } }))
                }
            } catch (error: Throwable) {
                if (error is CancellationException) throw error
                currentCoroutineContext().ensureActive()
                _state.update { state ->
                    if (state.draftHandoff.targetDeviceId != device.id) state
                    else state.copy(draftHandoff = state.draftHandoff.copy(desktopSupported = false,
                        sessionsLoading = false, error = error.message ?: Str.draftHandoffSendFailed))
                }
            }
        }
    }

    fun setDraftHandoffTargetType(type: RemoteDraftTargetType) {
        _state.update { it.copy(draftHandoff = it.draftHandoff.copy(targetType = type, targetSessionId = null, error = null, pendingSignature = null, pendingIdempotencyKey = null)) }
        refreshDraftHandoffTarget()
    }

    fun setDraftHandoffTargetSession(sessionId: String) = _state.update { it.copy(draftHandoff = it.draftHandoff.copy(targetSessionId = sessionId, error = null, pendingSignature = null, pendingIdempotencyKey = null)) }

    fun reconnectForDraftHandoff() {
        val preferred = _state.value.draftHandoff.targetDeviceId
        if (preferred == null) restorePairedDesktopConnection()
        else savedDesktops.firstOrNull { it.deviceId == preferred }?.let(::restoreDesktop)
        refreshDraftHandoffTarget()
    }

    fun sendDraftHandoff() {
        val snapshot = _state.value
        val handoff = snapshot.draftHandoff
        val device = resolveDraftHandoffDevice(snapshot.devices, handoff.targetDeviceId)
        if (handoff.sending || handoff.sessionsLoading || handoff.desktopSupported != true || !handoff.previewOpen) return
        if (device?.status != DeviceStatus.Online || device.id != handoff.targetDeviceId) return
        if (handoff.targetType == RemoteDraftTargetType.Existing && handoff.availableSessions.none { it.id == handoff.targetSessionId }) return
        val text = formatDraftHandoffText(snapshot.messages, handoff.selectedMessageIds)
        val validation = validateDraftHandoffText(text)
        if (validation != null) { _state.update { it.copy(draftHandoff = handoff.copy(error = validation)) }; return }
        if (snapshot.currentSessionId != handoff.sessionId) return
        val signature = DraftHandoffSignature(authRevision, container.preferences.authUserId.toString(),
            snapshot.currentSessionId.orEmpty(), device.id, handoff.targetType, handoff.targetSessionId, text)
        val key = handoff.pendingIdempotencyKey?.takeIf { handoff.pendingSignature == signature } ?: newDraftHandoffIdempotencyKey()
        _state.update { it.copy(draftHandoff = handoff.copy(sending = true, pendingIdempotencyKey = key, pendingSignature = signature, error = null)) }
        viewModelScope.launch {
            try {
                val result = container.remoteConversationGateway.appendDesktopDraft(device.id, key, handoff.targetType, handoff.targetSessionId, text)
                    ?: throw RemoteConversationException(Str.draftHandoffSendFailed)
                if (!result.saved) throw RemoteConversationException(Str.draftHandoffUnconfirmed)
                _state.update {
                    if (it.draftHandoff.pendingIdempotencyKey != key) it
                    else it.copy(draftHandoff = DraftHandoffState(notice = Str.draftHandoffSent, noticeNonce = nowEpochMs()))
                }
            } catch (error: Throwable) {
                if (error is CancellationException) throw error
                _state.update {
                    if (it.draftHandoff.pendingIdempotencyKey != key) it
                    else it.copy(draftHandoff = it.draftHandoff.copy(sending = false, error = error.message ?: Str.draftHandoffSendFailed))
                }
            }
        }
    }

    fun refreshSessions() {
        viewModelScope.launch {
            container.sessionStore.refresh()
            if (_state.value.sessionFilterIndex != 2) loadDesktopSessions()
        }
    }

    fun openPhoneSessions() {
        _state.update { it.copy(sessionFilterIndex = 2) }
        navigate(AppRoute.Sessions)
    }

    fun openTaskCenter() {
        navigate(AppRoute.TaskCenter)
        refreshTaskCenter()
    }

    /**
     * 任务中心优先复用现有设备状态和会话目录。新协议提供增量游标后，
     * 只需在 gateway 层替换刷新实现；旧版本继续走一次目录刷新。
     */
    fun refreshTaskCenter() {
        resultInboxCoordinator.refresh()
        if (!container.remoteConversationGateway.retryConnection()) restorePairedDesktopConnection()
        viewModelScope.launch {
            container.sessionStore.refresh()
            loadDesktopSessions()
        }
    }

    private fun loadDesktopSessions(onlyDeviceIds: Set<String>? = null) {
        if (!_state.value.mainAccessGranted) return
        val online = container.remoteConversationGateway.devices.value.filter { it.status == DeviceStatus.Online }
        if (online.isEmpty()) {
            _state.update { state ->
                val connecting = state.remoteConnecting || state.devices.any { it.status == DeviceStatus.Connecting }
                state.copy(
                    desktopSessionsLoading = connecting,
                    desktopSessionsError = Str.desktopSessionConnectFirst.takeUnless { connecting || state.route == AppRoute.TaskCenter },
                    desktopSessionsWarning = null,
                )
            }
            return
        }
        for (device in online) {
            if (onlyDeviceIds != null && device.id !in onlyDeviceIds) continue
            if (device.id in catalogJobs) continue
            catalogErrors.remove(device.id)
            partialCatalogs.remove(device.id)
            val job = viewModelScope.launch(start = CoroutineStart.LAZY) {
                try {
                    refreshDeviceCatalog(device)
                } catch (error: CancellationException) {
                    throw error
                } catch (error: Throwable) {
                    if (isCurrentCatalogRequest(device.id)) {
                        catalogErrors[device.id] = error.message ?: Str.desktopSessionLoadError
                        _state.update { it.copy(desktopSessionsError = catalogErrors.values.first()) }
                    }
                } finally {
                    if (catalogJobs[device.id] === currentCoroutineContext()[Job]) {
                        catalogJobs.remove(device.id)
                        _state.update { it.copy(desktopSessionsLoading = catalogJobs.isNotEmpty()) }
                    }
                }
            }
            catalogJobs[device.id] = job
            _state.update { it.copy(
                desktopSessionsLoading = true,
                desktopSessionsError = catalogErrors.values.firstOrNull(),
                desktopSessionsWarning = catalogWarning,
            ) }
            job.start()
        }
    }

    private suspend fun isCurrentCatalogRequest(deviceId: String): Boolean {
        val context = currentCoroutineContext()
        context.ensureActive()
        return catalogJobs[deviceId] === context[Job] &&
            container.remoteConversationGateway.devices.value.any { it.id == deviceId && it.status == DeviceStatus.Online }
    }

    private suspend fun refreshDeviceCatalog(device: DesktopDevice) {
        val catalog = container.remoteConversationGateway.readDesktopSessionCatalog(device.id)
            ?: throw RemoteConversationException("电脑暂时无法读取会话列表，请确认设备在线")
        if (!isCurrentCatalogRequest(device.id)) return
        val summaries = catalog.sessions.sortedByDescending { it.updatedAtEpochMs }.distinctBy { it.id }
        val summaryIds = summaries.mapTo(mutableSetOf()) { it.id }
        val emptyRemoteDrafts = container.sessionStore.sessions.value.filter { session ->
            session.origin == ConversationOrigin.Desktop &&
                session.remoteSessionCreatedOnMobile &&
                session.remoteDeviceId == device.id &&
                session.remoteSessionId != null &&
                session.remoteSessionId in summaryIds &&
                drafts[session.id].isNullOrBlank() &&
                !isSessionBusy(session.id) &&
                (_state.value.currentSessionId != session.id || (_state.value.pendingImages.isEmpty() && _state.value.pendingFiles.isEmpty())) &&
                (_state.value.route as? AppRoute.Chat)?.sessionId != session.id
        }
        val removedDrafts = emptyRemoteDrafts.chunked(4).flatMap { batch ->
            coroutineScope {
                batch.map { draft ->
                    async {
                        val remoteId = draft.remoteSessionId ?: return@async null
                        if (container.sessionStore.getMessages(draft.id).isNotEmpty()) return@async null
                        if (!isEmptyRemoteDraftStillDisposable(draft.id)) return@async null
                        val deleted = try {
                            container.remoteConversationGateway.deleteEmptyDesktopSession(device.id, remoteId)
                        } catch (error: CancellationException) {
                            throw error
                        } catch (_: Throwable) {
                            false
                        }
                        if (deleted == true) draft to remoteId else null
                    }
                }.awaitAll().filterNotNull()
            }
        }
        if (!isCurrentCatalogRequest(device.id)) return
        val removedRemoteDraftIds = removedDrafts.mapTo(mutableSetOf()) { it.second }
        removedDrafts.forEach { (draft, _) ->
            if (isEmptyRemoteDraftStillDisposable(draft.id) && container.sessionStore.getMessages(draft.id).isEmpty()) {
                cancelInputPredictionsForSession(draft.id)
                draftWriter.forget(draft.id)
                container.sessionStore.deleteSession(draft.id)
                drafts.remove(draft.id)
                composerDrafts.remove(draft.id)
                if (container.preferences.lastSessionId == draft.id) {
                    container.preferences.lastSessionId = null
                }
            } else {
                // The remote draft was removed while the user reopened it.
                // Keep the local mirror and let the next send create a fresh remote session.
                container.sessionStore.getSession(draft.id)?.let { latest ->
                    container.sessionStore.updateSession(latest.copy(remoteSessionId = null))
                }
            }
        }
        val visibleSummaries = summaries.filterNot { it.id in removedRemoteDraftIds }
        // Keep cached mirrors when the Desktop no longer lists a session.
        // The list can be stale during reconnects or partial history reads;
        // silently deleting the local copy would make that loss permanent.
        visibleSummaries.forEach { summary ->
            val mirror = container.sessionStore.sessions.value.firstOrNull {
                it.origin == ConversationOrigin.Desktop &&
                    it.remoteDeviceId == device.id &&
                    it.remoteSessionId == summary.id
            }
            if (mirror != null && !mirror.titleManuallyEdited && mirror.title != summary.title) {
                if (!isCurrentCatalogRequest(device.id)) return
                container.sessionStore.updateSession(mirror.copy(title = summary.title))
            }
        }
        if (!isCurrentCatalogRequest(device.id)) return
        val entries = visibleSummaries.map { DeviceSession(device.id, it) }
        if (catalog.failedDirectoryCount > 0) partialCatalogs.add(device.id)
        _state.update { state ->
            state.copy(
                remoteDesktopSessions = state.remoteDesktopSessions.filterNot { it.deviceId == device.id } + entries,
                desktopSessionsWarning = catalogWarning,
            )
        }
    }

    fun continueDesktopConversation(deviceId: String, remoteSessionId: String) {
        val device = container.remoteConversationGateway.devices.value.firstOrNull { it.id == deviceId && it.status == org.agent567.android.domain.device.DeviceStatus.Online } ?: return
        val active = device.activeConversation?.takeIf { it.id == remoteSessionId } ?: return
        openDesktopSession(remoteSessionId, active.title, deviceId)
    }

    fun openDesktopSession(remoteSessionId: String, title: String, deviceId: String?) {
        if (!_state.value.mainAccessGranted) return
        viewModelScope.launch {
            val device = container.remoteConversationGateway.devices.value.firstOrNull {
                it.status == DeviceStatus.Online && it.id == deviceId
            } ?: run {
                _state.update { it.copy(remoteIssue = RemoteConnectionIssue(UiError(Str.desktopUnavailable, Str.selectedDesktopUnavailable), deviceId)) }
                return@launch
            }
            val existing = container.sessionStore.sessions.value.firstOrNull {
                it.origin == ConversationOrigin.Desktop &&
                    it.remoteDeviceId == device.id &&
                    it.remoteSessionId == remoteSessionId
            }
            val session = existing ?: container.sessionStore.createSession(
                title = title,
                origin = ConversationOrigin.Desktop,
                remoteDeviceId = device.id,
                remoteSessionId = remoteSessionId,
            )
            openChat(session.id, ChatSurface.Desktop, session.title, device.id)
        }
    }

    fun openChat(
        sessionId: String?,
        surface: ChatSurface = ChatSurface.Cloud,
        title: String = "",
        deviceId: String? = null,
        isEntry: Boolean = false,
    ) {
        if (!_state.value.mainAccessGranted) return
        val destination = container.sessionStore.sessions.value.firstOrNull { it.id == sessionId }
        val owner = container.preferences.authUserId
        if (destination?.isVisibleTo(owner) == false) return
        syncDraftOwner()
        val isAssistant = destination?.assistantOwnerId != null
        if (destination != null && isAssistant) {
            try {
                container.sessionStore.selectAssistant(owner, destination.id)
            } catch (_: Exception) {
                _state.update { it.copy(phoneChatOpenFailed = true) }
                return
            }
        }
        contextReadJob?.cancel()
        workbenchReadJob?.cancel()
        projectCollaborationJob?.cancel()
        _state.update {
            it.copy(
                contextPanelOpen = false,
                workbenchOpen = false,
                workbenchSnapshot = null,
                workbenchDetail = null,
                workbenchLoading = false,
                workbenchError = null,
                projectCollaborationSnapshot = null,
                projectCollaborationLoading = false,
                projectCollaborationError = null,
                contextSnapshot = null,
                contextLoading = false,
                contextError = null,
                contextNotice = null,
                contextBusy = sessionId in contextOperations,
            )
        }
        val previousSessionId = _state.value.currentSessionId
        if (previousSessionId != sessionId) activeQueueIds.clear()
        if (previousSessionId != sessionId && previousSessionId != null && composerDrafts.containsKey(previousSessionId)) {
            val previous = container.sessionStore.sessions.value.firstOrNull { it.id == previousSessionId }
            if (previous?.isVisibleTo(owner) == true) persistCurrentDraft()
        }
        if (surface != ChatSurface.Desktop || sessionId == null) {
            desktopHistoryJob?.cancel()
            _state.update { it.copy(desktopHistoryLoading = false) }
        }
        val clearPending =
            shouldClearPendingImagesOnSessionChange(previousSessionId, sessionId)
        navigate(
            AppRoute.Chat(
                sessionId = sessionId,
                surface = surface,
                title = if (destination?.assistantOwnerId != null) destination.title.ifBlank { Str.tabAssistant } else title,
                deviceId = deviceId,
                isAssistant = isAssistant,
                isEntry = isEntry,
            ),
        )
        if (sessionId != null) {
            attachSession(sessionId, clearPendingImages = clearPending)
            if (surface == ChatSurface.Desktop) {
                val session = container.sessionStore.sessions.value.firstOrNull { it.id == sessionId }
                if (session?.remoteSessionId != null && session.pendingRemoteTurn == null) {
                    loadDesktopSessionDetail(sessionId, session.remoteSessionId)
                } else if (session?.remoteSessionId == null && session?.pendingRemoteTurn == null) {
                    refreshDesktopSessionModels(sessionId)
                }
            }
        } else if (isEntry) {
            restoreNewChat()
        } else {
            detachSessionMessages()
            _state.update {
                it.copy(
                    currentSessionId = null,
                    queuedInputs = emptyList(),
                    workspaceProjectId = if (surface == ChatSurface.Cloud) null else it.workspaceProjectId,
                    messages = emptyList(),
                    chatError = null,
                    draft = "",
                    isStreaming = false,
                    streamingStatus = null,
                    inputPredictions = emptyList(),
                    inputPredictionLoading = false,
                    pendingQuestion = null,
                    pendingImages = if (clearPending) emptyList() else it.pendingImages,
                    pendingFiles = if (clearPending) emptyList() else it.pendingFiles,
                )
            }
        }
    }

    fun setWorkbenchOpen(open: Boolean) {
        _state.update { it.copy(workbenchOpen = open, contextPanelOpen = false) }
        if (open) {
            refreshChatContext()
            loadSessionWorkbench()
            if ((_state.value.route as? AppRoute.Chat)?.surface == ChatSurface.Desktop) loadProjectCollaboration()
        } else {
            workbenchReadJob?.cancel()
            projectCollaborationJob?.cancel()
        }
    }

    fun loadSessionWorkbench() {
        val sid = _state.value.currentSessionId ?: return
        workbenchReadJob?.cancel()
        workbenchReadJob = viewModelScope.launch(start = CoroutineStart.LAZY) {
            updateVisibleSession(sid) { it.copy(workbenchLoading = true, workbenchError = null, workbenchDetail = null) }
            try {
                val session = container.sessionStore.getSession(sid) ?: return@launch
                val data = if (session.origin == ConversationOrigin.Desktop) {
                    requireDesktopContextDevice(session)
                    session.remoteSessionId?.let { container.remoteConversationGateway.readDesktopWorkbench(sid, it) } ?: throw RemoteConversationException(Str.contextDesktopUnsupported)
                } else org.agent567.android.domain.chat.localSessionWorkbench(container.sessionStore.getMessages(sid), isSessionBusy(sid))
                if (workbenchReadJob === currentCoroutineContext()[Job]) updateVisibleSession(sid) { it.copy(workbenchSnapshot = data) }
            } catch (error: Throwable) {
                if (error is CancellationException) throw error
                if (workbenchReadJob === currentCoroutineContext()[Job]) updateVisibleSession(sid) { it.copy(workbenchError = contextOperationError(error)) }
            } finally { if (workbenchReadJob === currentCoroutineContext()[Job]) updateVisibleSession(sid) { it.copy(workbenchLoading = false) } }
        }
        workbenchReadJob?.start()
    }

    fun loadProjectCollaboration() {
        val sid = _state.value.currentSessionId ?: return
        projectCollaborationJob?.cancel()
        projectCollaborationJob = viewModelScope.launch(start = CoroutineStart.LAZY) {
            updateVisibleSession(sid) { it.copy(projectCollaborationSnapshot = null, projectCollaborationLoading = true, projectCollaborationError = null) }
            try {
                val session = container.sessionStore.getSession(sid) ?: return@launch
                require(session.origin == ConversationOrigin.Desktop) { "协作只适用于电脑会话" }
                requireDesktopContextDevice(session)
                val remoteId = session.remoteSessionId ?: throw RemoteConversationException(Str.contextDesktopUnsupported)
                val snapshot = container.remoteConversationGateway.readDesktopProjectCollaboration(sid, remoteId)
                    ?: throw RemoteConversationException(Str.contextDesktopUnsupported)
                if (projectCollaborationJob === currentCoroutineContext()[Job]) updateVisibleSession(sid) { it.copy(projectCollaborationSnapshot = snapshot) }
            } catch (error: Throwable) {
                if (error is CancellationException) throw error
                if (projectCollaborationJob === currentCoroutineContext()[Job]) updateVisibleSession(sid) { it.copy(projectCollaborationError = contextOperationError(error)) }
            } finally {
                if (projectCollaborationJob === currentCoroutineContext()[Job]) updateVisibleSession(sid) { it.copy(projectCollaborationLoading = false) }
            }
        }
        projectCollaborationJob?.start()
    }

    fun controlProjectCollaboration(control: org.agent567.android.domain.session.ProjectCollaborationControl) {
        val sid = _state.value.currentSessionId ?: return
        projectCollaborationJob?.cancel()
        projectCollaborationJob = viewModelScope.launch(start = CoroutineStart.LAZY) {
            updateVisibleSession(sid) { it.copy(projectCollaborationLoading = true, projectCollaborationError = null) }
            try {
                val session = container.sessionStore.getSession(sid) ?: return@launch
                require(session.origin == ConversationOrigin.Desktop) { "协作只适用于电脑会话" }
                requireDesktopContextDevice(session)
                val remoteId = session.remoteSessionId ?: throw RemoteConversationException(Str.contextDesktopUnsupported)
                val snapshot = container.remoteConversationGateway.controlDesktopProjectCollaboration(sid, remoteId, control)
                    ?: throw RemoteConversationException(Str.contextDesktopUnsupported)
                if (projectCollaborationJob === currentCoroutineContext()[Job]) updateVisibleSession(sid) { it.copy(projectCollaborationSnapshot = snapshot) }
            } catch (error: Throwable) {
                if (error is CancellationException) throw error
                if (projectCollaborationJob === currentCoroutineContext()[Job]) updateVisibleSession(sid) { it.copy(projectCollaborationError = contextOperationError(error)) }
            } finally {
                if (projectCollaborationJob === currentCoroutineContext()[Job]) updateVisibleSession(sid) { it.copy(projectCollaborationLoading = false) }
            }
        }
        projectCollaborationJob?.start()
    }

    fun loadSessionWorkbenchDetail(kind: String, id: String) {
        val sid = _state.value.currentSessionId ?: return
        workbenchReadJob?.cancel()
        workbenchReadJob = viewModelScope.launch(start = CoroutineStart.LAZY) {
            updateVisibleSession(sid) { it.copy(workbenchLoading = true, workbenchError = null, workbenchDetail = null) }
            try {
                val session = container.sessionStore.getSession(sid) ?: return@launch
                val detail = if (session.origin == ConversationOrigin.Desktop) {
                    requireDesktopContextDevice(session)
                    session.remoteSessionId?.let { container.remoteConversationGateway.readDesktopWorkbenchDetail(sid, it, kind, id) } ?: throw RemoteConversationException(Str.contextDesktopUnsupported)
                } else {
                    val messages = container.sessionStore.getMessages(sid)
                    val file = if (kind == "attachment") messages.findDocument(id) else null
                    val bytes = file?.let { container.sessionStore.readMessageFileBytes(it) }
                    withContext(Dispatchers.Default) {
                        org.agent567.android.domain.chat.localSessionWorkbenchDetail(messages, kind, id, bytes)
                    }
                }
                if (workbenchReadJob === currentCoroutineContext()[Job]) updateVisibleSession(sid) { it.copy(workbenchDetail = detail) }
            } catch (error: Throwable) {
                if (error is CancellationException) throw error
                if (workbenchReadJob === currentCoroutineContext()[Job]) updateVisibleSession(sid) { it.copy(workbenchError = contextOperationError(error)) }
            } finally { if (workbenchReadJob === currentCoroutineContext()[Job]) updateVisibleSession(sid) { it.copy(workbenchLoading = false) } }
        }
        workbenchReadJob?.start()
    }

    suspend fun listSessionFiles(sid: String, path: String, offset: Int): org.agent567.android.domain.session.RemoteSessionFilePage {
        val session = container.sessionStore.getSession(sid) ?: error(Str.workbenchUnavailable)
        requireDesktopContextDevice(session)
        val remoteId = session.remoteSessionId ?: throw org.agent567.android.domain.session.RemoteFilesUnsupportedException()
        return container.remoteConversationGateway.listDesktopFiles(sid, remoteId, path, offset)
            ?: throw org.agent567.android.domain.session.RemoteFilesUnsupportedException()
    }

    suspend fun uploadSessionFile(
        sid: String,
        file: org.agent567.android.domain.conversation.RemoteUploadSource,
        onProgress: (Int, Int) -> Unit,
    ): String {
        val revision = authRevision
        if (_state.value.currentSessionId != sid) throw CancellationException("Upload scope changed")
        val session = container.sessionStore.getSession(sid) ?: error(Str.workbenchUnavailable)
        requireDesktopContextDevice(session)
        val deviceId = session.remoteDeviceId ?: throw org.agent567.android.domain.session.RemoteFilesUnsupportedException()
        val remoteId = session.remoteSessionId ?: throw org.agent567.android.domain.session.RemoteFilesUnsupportedException()
        return container.remoteConversationGateway.uploadDesktopFile(deviceId, remoteId, file) { done, total ->
            if (revision != authRevision || _state.value.currentSessionId != sid) throw CancellationException("Upload scope changed")
            requireDesktopContextDevice(session)
            onProgress(done, total)
        }
    }

    fun appendUploadedPath(sid: String, path: String) {
        if (_state.value.currentSessionId != sid) return
        onDraftChange(listOf(_state.value.draft, path).filter { it.isNotBlank() }.joinToString("\n\n"))
    }

    suspend fun saveSessionOriginal(
        sid: String,
        file: org.agent567.android.domain.session.RemoteSessionFile,
        write: suspend (ByteArray) -> Unit,
    ) {
        val revision = authRevision
        val session = container.sessionStore.getSession(sid) ?: error(Str.workbenchUnavailable)
        val remoteId = session.remoteSessionId ?: throw org.agent567.android.domain.session.RemoteFilesUnsupportedException()
        fun checkTarget() {
            if (authRevision != revision || _state.value.currentSessionId != sid || !_state.value.workbenchOpen) {
                throw CancellationException("Download scope changed")
            }
            requireDesktopContextDevice(session)
        }
        checkTarget()
        container.remoteConversationGateway.saveDesktopOriginal(sid, remoteId, file) { bytes ->
            checkTarget()
            write(bytes)
        }
    }

    suspend fun readSessionFile(sid: String, path: String): org.agent567.android.domain.session.RemoteSessionFileContent {
        val session = container.sessionStore.getSession(sid) ?: error(Str.workbenchUnavailable)
        requireDesktopContextDevice(session)
        val remoteId = session.remoteSessionId ?: throw org.agent567.android.domain.session.RemoteFilesUnsupportedException()
        return org.agent567.android.domain.session.readRemoteSessionFile { offset, length, modifiedAt ->
            requireDesktopContextDevice(session)
            container.remoteConversationGateway.readDesktopFileChunk(sid, remoteId, path, offset, length, modifiedAt)
        }
    }

    private val workbenchPreviewSlots = kotlinx.coroutines.sync.Semaphore(2)

    suspend fun readWorkbenchThumbnail(sid: String, id: String): String? {
        workbenchPreviewSlots.acquire()
        try {
            if (_state.value.currentSessionId != sid || !_state.value.workbenchOpen) return null
            val session = container.sessionStore.getSession(sid) ?: return null
            requireDesktopContextDevice(session)
            val remoteId = session.remoteSessionId ?: return null
            val detail = container.remoteConversationGateway.readDesktopWorkbenchDetail(sid, remoteId, "attachment", id)
            return org.agent567.android.domain.session.validatedWorkbenchThumbnail(detail?.thumbnailDataUrl)
        } finally { workbenchPreviewSlots.release() }
    }

    private fun List<LocalMessage>.findDocument(id: String): MessageFileAttachment? =
        asSequence().flatMap { it.files }.firstOrNull { it.id == id }

    suspend fun readWorkbenchAttachment(sid: String, id: String): ByteArray {
        val session = container.sessionStore.getSession(sid) ?: error("会话已删除")
        if (session.origin == ConversationOrigin.Cloud) {
            val revision = authRevision
            val file = container.sessionStore.getMessages(sid).findDocument(id) ?: error(Str.workbenchUnavailable)
            val bytes = container.sessionStore.readMessageFileBytes(file) ?: error(Str.workbenchUnavailable)
            check(authRevision == revision && _state.value.currentSessionId == sid) { Str.workbenchUnavailable }
            return bytes
        }
        requireDesktopContextDevice(session)
        val remoteId = session.remoteSessionId ?: error("电脑会话未建立")
        return org.agent567.android.domain.session.readWorkbenchAttachmentChunks { offset, limit ->
            requireDesktopContextDevice(session)
            container.remoteConversationGateway.readDesktopAttachmentChunk(sid, remoteId, id, offset, limit)
        }
    }

    fun setContextPanelOpen(open: Boolean) {
        _state.update { it.copy(contextPanelOpen = open, contextError = null, contextNotice = null) }
        if (open) refreshChatContext() else contextReadJob?.cancel()
    }

    fun refreshChatContext() = loadChatContext()

    private fun loadChatContext(preserveError: Boolean = false) {
        val stateAtRead = _state.value
        val sid = stateAtRead.currentSessionId
        val modelAtRead = currentModel()
        val manualAtRead = modelAtRead?.let { container.preferences.getModelContextOverride(stateAtRead.active567Group, it.id) }
        val automaticAtRead = modelAtRead?.let { container.client.models.resolveContext(it, stateAtRead.active567Group, useManual = false) }
        val reference = modelAtRead?.let { org.agent567.android.core.model.modelContextReference(it) }
        val modelDetails = ChatContextSnapshot(
            contextWindowSource = modelAtRead?.contextWindowSource ?: "unknown", manualContextWindow = manualAtRead,
            modelKey = modelAtRead?.let { kotlinx.serialization.json.JsonArray(listOf(kotlinx.serialization.json.JsonPrimitive(stateAtRead.active567Group), kotlinx.serialization.json.JsonPrimitive(it.id))).toString() },
            inferenceApiOverride = modelAtRead?.let { container.preferences.getModelInferenceApi(stateAtRead.active567Group, it.id)?.wireValue },
            automaticInferenceApi = modelAtRead?.let { org.agent567.android.core.chat.InferenceApi.automatic(it).wireValue },
            modelName = modelAtRead?.name, automaticContextWindow = automaticAtRead?.contextWindow,
            referenceModel = reference?.modelId ?: modelAtRead?.modelId, referenceUrl = reference?.sourceUrl, referenceCheckedAt = reference?.checkedAt,
            referenceIsAlias = reference?.alias == true,
            referenceContextWindow = automaticAtRead?.contextWindow, referenceMaxOutput = modelAtRead?.maxTokens,
            referenceMaxInput = modelAtRead?.maxInputTokens, referenceCapabilities = modelAtRead?.capabilityReference(reference?.capabilities),
        )
        if (sid == null) {
            if ((stateAtRead.route as? AppRoute.Chat)?.surface != ChatSurface.Desktop && modelAtRead != null) _state.update {
                it.copy(contextSnapshot = modelDetails.copy(tokens = 0, contextWindow = modelAtRead.contextWindow), contextLoading = false)
            }
            return
        }
        contextReadJob?.cancel()
        contextReadJob = viewModelScope.launch(start = CoroutineStart.LAZY) {
            updateVisibleSession(sid) { it.copy(contextLoading = true, contextError = if (preserveError) it.contextError else null) }
            try {
                val session = container.sessionStore.getSession(sid) ?: return@launch
                val snapshot = if (session.origin == ConversationOrigin.Desktop) {
                    requireDesktopContextDevice(session)
                    session.remoteSessionId?.let { container.remoteConversationGateway.readDesktopContext(sid, it) }
                        ?: throw RemoteConversationException(Str.contextDesktopUnsupported)
                } else {
                    val messages = container.sessionStore.getMessages(sid)
                    withContext(Dispatchers.Default) {
                        val usage = mobileContext.snapshot(session, messages, modelAtRead?.contextWindow)
                        modelDetails.copy(workspace = usage.workspace, tokens = usage.tokens, contextWindow = usage.contextWindow, estimated = usage.estimated,
                            messageCount = usage.messageCount, autoCompactionEnabled = usage.autoCompactionEnabled, summary = usage.summary)
                    }
                }
                if (contextReadJob === currentCoroutineContext()[Job]) updateVisibleSession(sid) {
                    it.copy(contextSnapshot = snapshot.copy(busy = snapshot.busy || isSessionBusy(sid) || sid in pendingSendReservations), contextBusy = sid in contextOperations)
                }
            } catch (error: Throwable) {
                if (error is CancellationException) throw error
                if (contextReadJob === currentCoroutineContext()[Job]) updateVisibleSession(sid) { it.copy(contextSnapshot = null, contextError = contextOperationError(error)) }
            } finally {
                if (contextReadJob === currentCoroutineContext()[Job]) updateVisibleSession(sid) { it.copy(contextLoading = false) }
            }
        }
        contextReadJob?.start()
    }

    fun compactChatContext() = runContextOperation { session, modelId, window, group ->
        if (session.origin == ConversationOrigin.Desktop) {
            requireDesktopContextDevice(session)
            val snapshot = session.remoteSessionId?.let { container.remoteConversationGateway.compactDesktopContext(session.id, it) }
                ?: throw RemoteConversationException(Str.contextDesktopUnsupported)
            updateVisibleSession(session.id) { it.copy(contextSnapshot = snapshot, contextNotice = Str.contextCompacted) }
        } else {
            val compacted = mobileContext.compact(session.id, modelId ?: throw MobileContextException(Str.contextNoModel), window, group, manual = true)
            updateVisibleSession(session.id) { it.copy(contextNotice = if (compacted) Str.contextCompacted else Str.contextTooShort) }
        }
    }

    fun updateChatContextSelection(selection: org.agent567.android.domain.session.ContextWorkspaceSnapshot) = runContextOperation { session, _, _, _ ->
        if (session.origin == ConversationOrigin.Desktop) {
            requireDesktopContextDevice(session)
            val snapshot = session.remoteSessionId?.let { container.remoteConversationGateway.updateDesktopContextSelection(session.id, it, selection) }
                ?: throw RemoteConversationException(Str.contextDesktopUnsupported)
            updateVisibleSession(session.id) { it.copy(contextSnapshot = snapshot) }
        } else mobileContext.updateSelection(session.id, selection)
    }

    fun setChatContextCapacity(capacity: Long?) {
        val current = _state.value
        val route = current.route as? AppRoute.Chat ?: return
        if (route.surface == ChatSurface.Desktop || current.isStreaming || current.contextBusy) return
        val model = currentModel() ?: return
        if (capacity != null && org.agent567.android.core.model.validModelContext(capacity) == null) {
            _state.update { it.copy(contextError = Str.contextCapacityInvalid) }
            return
        }
        container.preferences.setModelContextOverride(current.active567Group, model.id, capacity)
        val updated = container.client.models.resolveContext(model, current.active567Group)
        _state.update { state -> state.copy(contextNotice = Str.contextCapacitySaved, contextError = null,
            models = state.models.map { if (it.id == updated.id) updated else it }) }
        refreshChatContext()
    }

    fun setChatInferenceApi(api: org.agent567.android.core.chat.InferenceApi?) {
        val current = _state.value
        val route = current.route as? AppRoute.Chat ?: return
        if (route.surface == ChatSurface.Desktop || current.isStreaming || current.contextBusy) return
        val model = currentModel() ?: return
        try {
            container.preferences.setModelInferenceApi(current.active567Group, model.id, api)
            _state.update { it.copy(contextNotice = Str.modelProtocolSaved, contextError = null) }
            refreshChatContext()
        } catch (_: Exception) {
            _state.update { it.copy(contextError = Str.modelProtocolFailed, contextNotice = null) }
        }
    }

    fun setChatAutoCompaction(enabled: Boolean) = runContextOperation { session, _, _, _ ->
        if (session.origin == ConversationOrigin.Desktop) {
            requireDesktopContextDevice(session)
            val snapshot = session.remoteSessionId?.let { container.remoteConversationGateway.setDesktopAutoCompaction(session.id, it, enabled) }
                ?: throw RemoteConversationException(Str.contextDesktopUnsupported)
            updateVisibleSession(session.id) { it.copy(contextSnapshot = snapshot) }
        } else mobileContext.setAuto(session.id, enabled)
    }

    fun resetChatContext() = runContextOperation { session, _, _, _ ->
        if (session.origin == ConversationOrigin.Desktop) {
            requireDesktopContextDevice(session)
            if (_state.value.pendingImages.isNotEmpty() || _state.value.pendingFiles.isNotEmpty()) throw MobileContextException(Str.contextPendingAttachments)
            if (_state.value.currentSessionId == session.id) {
                openChat(null, ChatSurface.Desktop, deviceId = session.remoteDeviceId)
            }
        } else {
            mobileContext.reset(session.id)
            inputPredictionsBySession.remove(session.id)
            updateVisibleSession(session.id) { it.copy(inputPredictions = emptyList(), contextNotice = Str.contextResetDone) }
        }
    }

    fun cancelChatContextOperation() {
        _state.value.currentSessionId?.let { sid ->
            contextOperations[sid]?.cancel()
            updateVisibleSession(sid) { it.copy(contextNotice = Str.contextCancelRequested) }
        }
    }

    private fun requireDesktopContextDevice(session: org.agent567.android.domain.session.ChatSession) {
        if (_state.value.devices.none { it.id == session.remoteDeviceId && it.status == DeviceStatus.Online }) throw RemoteConversationException("电脑连接已断开，请重新连接")
    }

    private fun contextOperationError(error: Throwable): String = when (error) {
        is MobileContextException -> error.message.orEmpty()
        is RemoteRequestException -> error.remoteError.message.take(300)
        else -> ErrorMapper.from(error).message
    }

    private fun runContextOperation(action: suspend (org.agent567.android.domain.session.ChatSession, String?, Long?, String?) -> Unit) {
        val state = _state.value
        val sid = state.currentSessionId ?: return
        if (sid in contextOperations || NEW_SESSION_SEND_RESERVATION in pendingSendReservations || sid in pendingSendReservations || isSessionBusy(sid) || sid in retryPreparingSessions || state.desktopHistoryLoading) return
        val selected = if ((state.route as? AppRoute.Chat)?.surface == ChatSurface.Desktop) state.desktopModels.firstOrNull { it.id == state.desktopSelectedModelId } else currentModel()
        val job = viewModelScope.launch(org.agent567.android.app.RequestClientContext(container.client), start = CoroutineStart.LAZY) {
            updateVisibleSession(sid) { it.copy(contextBusy = true, contextError = null, contextNotice = null) }
            inputPredictionJobs.remove(sid)?.cancel()
            inputPredictionLoadingSessions.remove(sid)
            inputPredictionsBySession.remove(sid)
            updateVisibleSession(sid) { it.copy(inputPredictionLoading = false, inputPredictions = emptyList()) }
            try {
                val session = container.sessionStore.getSession(sid) ?: return@launch
                action(session, selected?.id ?: session.modelId, selected?.contextWindow, state.active567Group)
            } catch (error: Throwable) {
                if (error is CancellationException && !error.isChatNetworkLoss()) throw error
                updateVisibleSession(sid) { it.copy(contextError = contextOperationError(if (error.isChatNetworkLoss()) ChatNetworkLostException() else error)) }
            } finally {
                if (contextOperations[sid] === currentCoroutineContext()[Job]) contextOperations.remove(sid)
                updateVisibleSession(sid) { it.copy(contextBusy = sid in contextOperations) }
                if (_state.value.currentSessionId == sid && (_state.value.contextPanelOpen || _state.value.workbenchOpen)) loadChatContext(preserveError = true)
            }
        }
        contextOperations[sid] = job
        job.start()
    }

    private fun loadDesktopSessionDetail(
        localSessionId: String,
        remoteSessionId: String,
        recoveredMessageId: String? = null,
        receiptTurnId: String? = null,
    ) {
        if (
            recoveredMessageId == null &&
            (isSessionBusy(localSessionId) || container.sessionStore.sessions.value.firstOrNull { it.id == localSessionId }?.pendingRemoteTurn != null)
        ) {
            return
        }
        desktopHistoryJob?.cancel()
        desktopHistoryJob = viewModelScope.launch {
            val pending = container.sessionStore.getSession(localSessionId)?.pendingRemoteTurn
            if (pending?.turnId != receiptTurnId || (recoveredMessageId == null && isSessionBusy(localSessionId))) return@launch
            updateVisibleSession(localSessionId) { it.copy(desktopHistoryLoading = true) }
            try {
                val history = container.remoteConversationGateway.readDesktopSessionHistory(localSessionId, remoteSessionId)
                    ?: throw RemoteConversationException("电脑暂时无法读取这段会话，请确认设备在线")
                val cachedMessageList = container.sessionStore.getMessages(localSessionId)
                val cachedMessages = cachedMessageList.associateBy { it.id }
                val matchedCachedMessageIds = mutableSetOf<String>()
                val recovered = cachedMessages[recoveredMessageId]?.takeUnless { it.awaitingDesktopHistory }
                val recoveredPrefix = recovered?.content?.removeSuffix(RECOVERY_TRUNCATION_NOTICE)
                val recoveredRemoteId = history.singleOrNull {
                    !recoveredPrefix.isNullOrBlank() && it.role == ChatRole.Assistant && it.text.startsWith(recoveredPrefix)
                }?.id
                val receiptMessages = cachedMessageList.filter { it.awaitingDesktopHistory }
                val receiptMatches = receiptMessages.mapNotNull { message ->
                    findReceiptHistoryMessage(history, cachedMessageList, message, remoteSessionId)?.let { it to message }
                }.groupBy({ it.first }, { it.second }).mapValues { it.value.singleOrNull() }
                val matchedReceiptIds = receiptMatches.values.mapNotNull { it?.id }.toSet()
                if (container.sessionStore.getSession(localSessionId)?.pendingRemoteTurn?.turnId != receiptTurnId) return@launch
                if (receiptTurnId != null && recoveredMessageId !in matchedReceiptIds) {
                    // A successful history read can omit an aborted, failed, or tool-only reply.
                    clearPendingRemoteTurn(localSessionId, receiptTurnId)
                    return@launch
                }
                // An identical question can be sent with different files. Only adopt unmatched
                // local file metadata for a unique exact echo on both sides of the pairing.
                val localUserTexts = cachedMessageList.filter { it.role == ChatRole.User }.groupingBy { it.content }.eachCount()
                val remoteUserTexts = history.filter { it.role == ChatRole.User }.groupingBy { it.text }.eachCount()
                val remoteMessages = history.map { item ->
                    val messageId = "desktop-${remoteSessionId}-${item.id}"
                    val receiptMessage = receiptMatches[item.id]
                    val cached = receiptMessage ?: cachedMessages[messageId]
                        ?: recovered?.takeIf { item.id == recoveredRemoteId }
                        ?: cachedMessageList.asSequence()
                            .filter { !it.awaitingDesktopHistory && it.id !in matchedCachedMessageIds && it.role == item.role }
                            .filter {
                                (item.text.isNotBlank() && it.content == item.text) ||
                                    (it.role == ChatRole.User && it.images.isNotEmpty() && item.text.contains("[图片附件]"))
                            }
                            .sortedWith(
                                compareBy<LocalMessage> { kotlin.math.abs(it.createdAtEpochMs - item.timestamp) },
                            )
                            .firstOrNull()
                    cached?.let { matchedCachedMessageIds += it.id }
                    LocalMessage(
                        id = messageId,
                        sessionId = localSessionId,
                        role = item.role,
                        content = item.text,
                        status = receiptMessage?.status ?: item.status,
                        errorMessage = receiptMessage?.errorMessage,
                        createdAtEpochMs = item.timestamp,
                        processingDurationMs = cached?.processingDurationMs,
                        // Preserve cached details when an older desktop omits display fields.
                        sources = item.sources.orEmpty().ifEmpty { receiptMessage?.sources.orEmpty() },
                        images = cached?.images.orEmpty(),
                        files = cached?.takeIf { it.id == messageId || (it.role == ChatRole.User && it.content == item.text &&
                            localUserTexts[item.text] == 1 && remoteUserTexts[item.text] == 1) }?.files.orEmpty(),
                        thinking = item.thinking ?: cached?.thinking.orEmpty(),
                        toolEvents = item.tools?.map { tool ->
                            ToolTrace(tool.phase, tool.toolCallId, tool.toolName, tool.detail?.take(1200), tool.durationMs,
                                tool.arguments?.take(1200), tool.result?.take(1200), tool.phaseLabel,
                                textOffset = cached?.toolEvents?.firstOrNull { it.toolCallId == tool.toolCallId }?.textOffset)
                        }?.takeIf { it.isNotEmpty() } ?: cached?.toolEvents.orEmpty(),
                        usage = cached?.usage,
                        contextPercent = cached?.contextPercent,
                    )
                }
                val remoteMessageIds = remoteMessages.mapTo(mutableSetOf()) { it.id }
                // User messages stay Complete locally even when the paired Desktop
                // request fails. Detect the failed turn from its following assistant
                // message, and avoid duplicating a prompt that Desktop did receive.
                val unsyncedFailedTurnMessages = cachedMessageList.mapIndexedNotNull { index, userMessage ->
                    val assistantMessage = cachedMessageList.getOrNull(index + 1)
                    if (
                        userMessage.role != ChatRole.User ||
                        assistantMessage?.role != ChatRole.Assistant ||
                        assistantMessage.status !in setOf(MessageStatus.Error, MessageStatus.Aborted) ||
                        userMessage.id in remoteMessageIds ||
                        assistantMessage.id in matchedReceiptIds
                    ) {
                        return@mapIndexedNotNull null
                    }
                    val echoedByDesktop = remoteMessages.any { remote ->
                        remote.role == ChatRole.User &&
                            kotlin.math.abs(remote.createdAtEpochMs - userMessage.createdAtEpochMs) <= 60_000L &&
                            (
                                userMessage.content.isNotBlank() && remote.content == userMessage.content ||
                                    userMessage.images.isNotEmpty() && remote.content.contains("[图片附件]")
                                )
                    }
                    if (echoedByDesktop) null else listOf(userMessage, assistantMessage)
                }
                val inFlightMessages = cachedMessageList.filter { message ->
                    message.status == MessageStatus.Streaming || message.status == MessageStatus.Pending
                }.flatMap { activeMessage ->
                    val index = cachedMessageList.indexOfFirst { it.id == activeMessage.id }
                    listOfNotNull(cachedMessageList.getOrNull(index - 1), activeMessage)
                }.distinctBy { it.id }.filter { local ->
                    remoteMessages.none { remote ->
                        remote.role == local.role &&
                            remote.content == local.content &&
                            kotlin.math.abs(remote.createdAtEpochMs - local.createdAtEpochMs) <= 60_000L
                    }
                }
                val unmatchedReceiptMessages = receiptMessages.filter { it.id !in matchedReceiptIds }.flatMap { message ->
                    val prompt = cachedMessageList.getOrNull(cachedMessageList.indexOf(message) - 1)
                        ?.takeIf { it.role == ChatRole.User && it.id !in matchedCachedMessageIds }
                    listOfNotNull(prompt, message)
                }
                val messages = (remoteMessages + unsyncedFailedTurnMessages.flatten() + inFlightMessages + unmatchedReceiptMessages)
                    .distinctBy { it.id }
                    .sortedBy { it.createdAtEpochMs }
                container.sessionStore.replaceMessages(localSessionId, messages)
                clearPendingRemoteTurn(localSessionId, receiptTurnId)
                if (recoveredMessageId == null) refreshDesktopSessionModels(localSessionId)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Throwable) {
                if (receiptTurnId != null && container.sessionStore.getSession(localSessionId)?.pendingRemoteTurn?.turnId == receiptTurnId) {
                    updateVisibleSession(localSessionId) {
                        it.copy(chatError = UiError(Str.remoteTurnHistoryUnavailable, error.message ?: Str.remoteTurnUnconfirmedMessage, UiErrorAction.ResumeRemoteTurn))
                    }
                } else if (recoveredMessageId == null) {
                    setSessionError(localSessionId, error, desktopOnly = true)
                }
            } finally {
                updateVisibleSession(localSessionId) { it.copy(desktopHistoryLoading = false) }
            }
        }
    }

    private fun findReceiptHistoryMessage(
        history: List<RemoteDesktopHistoryMessage>,
        cached: List<LocalMessage>,
        recovered: LocalMessage,
        remoteSessionId: String,
    ): String? {
        history.singleOrNull { recovered.id == "desktop-${remoteSessionId}-${it.id}" }?.let { return it.id }
        val prefix = recovered.content
        val prompt = cached.getOrNull(cached.indexOf(recovered) - 1)?.takeIf { it.role == ChatRole.User }
        if (prompt != null && prompt.content.isNotBlank() && cached.count { it.role == ChatRole.User && it.content == prompt.content } == 1) {
            val promptIndex = history.indices.singleOrNull { index ->
                val item = history[index]
                item.role == ChatRole.User && item.text == prompt.content &&
                    kotlin.math.abs(item.timestamp - prompt.createdAtEpochMs) <= 60_000L
            }
            if (promptIndex != null) {
                val replies = history.asSequence().drop(promptIndex + 1).takeWhile { it.role != ChatRole.User }
                    .filter { it.role == ChatRole.Assistant }.toList()
                return replies.singleOrNull()?.id
                    ?: replies.singleOrNull { prefix.isNotBlank() && it.text.startsWith(prefix) }?.id
            }
        }
        return history.singleOrNull {
            prefix.isNotBlank() && it.role == ChatRole.Assistant && it.text.startsWith(prefix) &&
                it.timestamp >= recovered.createdAtEpochMs - 60_000L && cached.none { message -> message.id == "desktop-${remoteSessionId}-${it.id}" }
        }?.id
    }

    fun openCloudChat(sessionId: String? = null) {
        openChat(sessionId = sessionId, surface = ChatSurface.Cloud, title = Str.channelCloud)
    }

    fun navigateBackFromSecondary() {
        val state = _state.value
        if (!state.canNavigateBack || !state.mainAccessGranted) return
        if (state.route == AppRoute.Login) {
            pendingLoginAction = null
            pendingNewChatDraft = ""
        }
        val exitingSessionId = (state.route as? AppRoute.Chat)?.sessionId
        val destination = state.backStack.lastOrNull() ?: AppRoute.NewChat
        if (destination is AppRoute.Chat && (destination.sessionId != state.currentSessionId ||
                destination == AppRoute.NewChat && state.route is AppRoute.Chat)) {
            openChat(destination.sessionId, destination.surface, destination.title, destination.deviceId, destination.isEntry)
        } else {
            navigate(destination, parents = state.backStack.dropLast(1))
            if (destination is AppRoute.Chat && destination.surface == ChatSurface.Desktop &&
                desktopQuestionJob?.isActive != true) resumeDesktopQuestions()
        }
        if (exitingSessionId != null) deleteEmptyDraftSessionOnExit(exitingSessionId)
    }

    private fun deleteEmptyDraftSessionOnExit(sessionId: String) {
        if (container.sessionStore.sessions.value.any { it.id == sessionId && it.assistantOwnerId != null }) return
        if (streamJobs[sessionId]?.isActive == true ||
            (_state.value.currentSessionId == sessionId &&
                (_state.value.draft.isNotBlank() || _state.value.pendingImages.isNotEmpty() || _state.value.pendingFiles.isNotEmpty()))
        ) return
        viewModelScope.launch {
            val session = container.sessionStore.getSession(sessionId) ?: return@launch
            // A remote Desktop session is owned by the computer. Only remove an
            // empty draft created from mobile, and delete its remote counterpart
            // before removing the local mirror. Existing Desktop sessions are
            // never inferred to be disposable from an empty local mirror.
            if (!isEmptyRemoteDraftStillDisposable(sessionId)) return@launch
            if (container.sessionStore.getMessages(sessionId).isNotEmpty()) return@launch
            if (session.origin == ConversationOrigin.Desktop && session.remoteSessionId != null) {
                if (!session.remoteSessionCreatedOnMobile) return@launch
                val deviceId = session.remoteDeviceId ?: return@launch
                val deviceOnline = container.remoteConversationGateway.devices.value.any {
                    it.id == deviceId && it.status == org.agent567.android.domain.device.DeviceStatus.Online
                }
                if (deviceOnline) {
                    val deleted = runCatching {
                        container.remoteConversationGateway.deleteEmptyDesktopSession(deviceId, session.remoteSessionId)
                    }.getOrNull()
                    if (deleted != true) return@launch
                    // The user may have reopened this chat while the remote delete
                    // was in flight. Preserve its local state and detach the deleted
                    // remote identity instead of erasing the user's new draft.
                    if (!isEmptyRemoteDraftStillDisposable(sessionId)) {
                        container.sessionStore.getSession(sessionId)?.let { latest ->
                            container.sessionStore.updateSession(latest.copy(remoteSessionId = null))
                        }
                        return@launch
                    }
                } else {
                    // Keep the empty mirror as a deletion tombstone. The next time
                    // the Desktop session list loads, it retries deleting the remote draft.
                    return@launch
                }
            } else if (session.remoteSessionId != null) {
                return@launch
            }
            if (!isEmptyRemoteDraftStillDisposable(sessionId)) return@launch
            draftWriter.forget(sessionId)
            container.sessionStore.deleteSession(sessionId)
            resultInboxCoordinator.removeSession(null, sessionId)
            drafts.remove(sessionId)
            composerDrafts.remove(sessionId)
            cancelInputPredictionsForSession(sessionId)
            val discarded = newPhoneDraft?.takeIf { it.id == sessionId }
            if (discarded != null) newPhoneDraft = null
            if (container.preferences.lastSessionId == sessionId) {
                container.preferences.lastSessionId = discarded?.previousSessionId?.takeIf { previous ->
                    container.sessionStore.sessions.value.any { it.id == previous && it.assistantOwnerId == null }
                }
            }
        }
    }

    private suspend fun isEmptyRemoteDraftStillDisposable(sessionId: String): Boolean {
        // A write can finish and evict the in-memory copy while storage checks suspend.
        if (composerDrafts[sessionId]?.hasContent() == true) return false
        if (container.sessionStore.getSession(sessionId)?.pendingRemoteTurn != null) return false
        if (runCatching { container.sessionStore.hasDraft(sessionId) }.getOrDefault(true)) return false
        val current = _state.value
        return !isSessionBusy(sessionId) &&
            composerDrafts[sessionId]?.hasContent() != true &&
            drafts[sessionId].isNullOrBlank() &&
            (current.currentSessionId != sessionId || (current.pendingImages.isEmpty() && current.pendingFiles.isEmpty())) &&
            (current.route as? AppRoute.Chat)?.sessionId != sessionId
    }

    private fun cancelInputPredictionsForSession(sessionId: String) {
        inputPredictionJobs.remove(sessionId)?.cancel()
        inputPredictionsBySession.remove(sessionId)
        inputPredictionLoadingSessions.remove(sessionId)
    }

    fun handleSystemBack() {
        val state = _state.value
        when {
            state.imagePickerOpen -> setImagePickerOpen(false)
            state.groupPickerOpen -> setGroupPickerOpen(false)
            state.modelPickerOpen -> setModelPicker(false)
            state.workbenchOpen -> setWorkbenchOpen(false)
            state.contextPanelOpen -> setContextPanelOpen(false)
            state.draftHandoff.selectionMode && state.route is AppRoute.Chat -> exitDraftHandoff()
            state.workspacePreviewOpen && state.route == AppRoute.Workspace -> setWorkspacePreviewOpen(false)
            else -> navigateBackFromSecondary()
        }
    }

    private fun navigate(route: AppRoute, parents: List<AppRoute>? = null) {
        if (!_state.value.mainAccessGranted) return
        if (route is AppRoute.NewConversation || route is AppRoute.Chat && route.surface == ChatSurface.Cloud ||
            route == AppRoute.Plan || route == AppRoute.Settings || route == AppRoute.Account) refreshGroupCatalog()
        if (_state.value.route is AppRoute.Chat && _state.value.route != route) flushComposerDrafts()
        _state.update {
            it.copy(
                route = route,
                backStack = parents ?: it.backStack.pushPage(it.route, route),
                authError = null,
                modelPickerOpen = false,
                groupPickerOpen = false,
                imagePickerOpen = false,
            )
        }
        if (route == AppRoute.Workspace) refreshWorkspace()
    }

    fun setModelPicker(open: Boolean) {
        _state.update { it.copy(modelPickerOpen = open, modelPickerNotice = null) }
        if (!open) return
        if ((_state.value.route as? AppRoute.Chat)?.surface == ChatSurface.Desktop) refreshDesktopSessionModels()
        else syncModelCatalog(force = false)
    }

    fun refreshDesktopSessionModels(sessionId: String? = _state.value.currentSessionId) {
        val localSessionId = sessionId ?: return
        viewModelScope.launch {
            updateVisibleSession(localSessionId) { it.copy(desktopCatalogLoading = true) }
            try {
                ensureDesktopSessionModels(localSessionId)
            } catch (error: Throwable) {
                setSessionError(localSessionId, error, desktopOnly = true)
            } finally {
                updateVisibleSession(localSessionId) { it.copy(desktopCatalogLoading = false) }
            }
        }
    }

    private suspend fun ensureDesktopSessionModels(localSessionId: String): Pair<String, RemoteSessionModelCatalog>? {
        val job = desktopSessionModelJobs[localSessionId] ?: viewModelScope.async {
            val session = container.sessionStore.getSession(localSessionId)
                ?: throw RemoteConversationException("找不到当前桌面会话")
            if (session.origin != ConversationOrigin.Desktop) return@async null
            val result = if (session.remoteSessionId != null) {
                val catalog = container.remoteConversationGateway.readDesktopSessionModels(
                    localSessionId,
                    session.remoteSessionId,
                ) ?: throw RemoteConversationException("无法读取电脑端模型列表")
                session.remoteSessionId to catalog
            } else {
                // A missing ID for an unresolved send cannot identify a new Desktop session.
                if (session.pendingRemoteTurn != null) return@async null
                val deviceId = session.remoteDeviceId
                    ?: throw RemoteConversationException("此会话没有关联电脑设备")
                container.remoteConversationGateway.createDesktopSession(localSessionId, deviceId)
                    ?: return@async null
            }
            val (remoteSessionId, rawCatalog) = result
            if (session.remoteSessionId == null && _state.value.currentSessionId == localSessionId) {
                watchDesktopQuestions(localSessionId, remoteSessionId)
            }
            val catalog = rawCatalog.forConversation()
            val current = catalog.models.firstOrNull { it.id == catalog.currentModelId }
            val latestSession = container.sessionStore.getSession(localSessionId) ?: return@async null
            if (latestSession.remoteSessionId != session.remoteSessionId) return@async null
            container.sessionStore.updateSession(
                latestSession.copy(
                    remoteSessionId = remoteSessionId,
                    modelId = current?.id ?: latestSession.modelId,
                    modelName = current?.name ?: latestSession.modelName,
                ),
            )
            updateVisibleSession(localSessionId) {
                it.copy(desktopModels = catalog.models, desktopSelectedModelId = catalog.currentModelId,
                    desktopModelUnavailable = catalog.currentModelUnavailable,
                    desktopReasoningSupported = catalog.supportsReasoningSelection,
                    desktopServiceRoute = catalog.serviceRoute, desktopServiceRouteSessionId = localSessionId)
            }
            remoteSessionId to catalog
        }.also { created ->
            desktopSessionModelJobs[localSessionId] = created
            created.invokeOnCompletion {
                if (desktopSessionModelJobs[localSessionId] === created) desktopSessionModelJobs.remove(localSessionId)
            }
        }
        return job.await()
    }

    private data class SessionListContext(
        val devices: List<DesktopDevice>,
        val remoteDesktopSessions: List<DeviceSession>,
        val projects: List<LocalWorkspaceProject>,
        val owner: String?,
    )

    // Typing, search input and streaming tokens do not change the list's data sources.
    private val sessionListContext = _state.map {
        SessionListContext(it.devices, it.remoteDesktopSessions, it.workspaceProjects, if (it.loggingOut) null else composerOwner())
    }.distinctUntilChanged()

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    private val draftPreviews = sessionListContext.map { it.owner }.distinctUntilChanged().flatMapLatest { owner ->
        val previews = owner?.let(container.sessionStore::observeDraftPreviews) ?: flowOf(emptyMap())
        previews.onStart { emit(emptyMap()) }.map { owner to it }
    }

    val sessionListItems: StateFlow<List<SessionListItem>> =
        combine(container.sessionStore.sessions, sessionListContext, draftPreviews) { sessionList, s, (owner, previews) ->
            val projects = s.projects.associate { it.id to it.name }
            val onlineById = s.devices.withDistinctDeviceNames().filter { it.status == DeviceStatus.Online }.associateBy { it.id }
            val remoteUpdatedAt = s.remoteDesktopSessions.associate { (it.deviceId to it.summary.id) to it.summary.updatedAtEpochMs }
            val now = nowEpochMs()
            val knownRemoteIds = mutableSetOf<Pair<String, String>>()
            val localItems = sessionList.mapNotNull { session ->
                if (session.assistantOwnerId != null) return@mapNotNull null
                val remoteDevice = onlineById[session.remoteDeviceId]
                if (session.origin == ConversationOrigin.Desktop) {
                    if (remoteDevice == null) return@mapNotNull null
                    val remoteId = session.remoteSessionId
                    if (remoteId != null && !knownRemoteIds.add(remoteDevice.id to remoteId)) return@mapNotNull null
                }
                val updated = maxOf(session.updatedAtEpochMs, remoteUpdatedAt[session.remoteDeviceId to session.remoteSessionId] ?: 0L)
                SessionListItem(
                    updatedAtEpochMs = updated,
                    id = session.id,
                    title = session.title,
                    subtitle =
                        if (session.origin == ConversationOrigin.Desktop) {
                            remoteDevice?.osLabel.orEmpty()
                        } else {
                            session.modelName.orEmpty()
                        },
                    sourceLabel =
                        if (session.origin == ConversationOrigin.Desktop) {
                            remoteDevice?.name ?: Str.desktopDevice
                        } else {
                            session.modelName?.takeIf { it.isNotBlank() } ?: Str.filterCloud
                        },
                    timeLabel = org.agent567.android.ui.formatting.formatRelativeTime(updated, now),
                    isCloud = session.origin == ConversationOrigin.Cloud,
                    remoteSessionId = session.remoteSessionId,
                    remoteDeviceId = session.remoteDeviceId,
                    workspaceProjectId = session.workspaceProjectId,
                    workspaceProjectName = projects[session.workspaceProjectId],
                    draftPreview = if (owner == s.owner && session.origin == ConversationOrigin.Cloud) {
                        previews[session.id]?.previewLabel()
                    } else null,
                    titleManuallyEdited = session.titleManuallyEdited,
                )
            }
            val remoteItems = s.remoteDesktopSessions
                .mapNotNull { entry ->
                    val device = onlineById[entry.deviceId] ?: return@mapNotNull null
                    val summary = entry.summary
                    if ((device.id to summary.id) in knownRemoteIds) return@mapNotNull null
                    SessionListItem(
                        id = entry.listId,
                        title = summary.title,
                        subtitle = device.osLabel,
                        sourceLabel = device.name,
                        updatedAtEpochMs = summary.updatedAtEpochMs,
                        timeLabel = org.agent567.android.ui.formatting.formatRelativeTime(summary.updatedAtEpochMs, now),
                        isCloud = false,
                        remoteSessionId = summary.id,
                        remoteDeviceId = entry.deviceId,
                    )
                }
            (localItems + remoteItems).sortedByDescending { it.updatedAtEpochMs }
        }.stateIn(viewModelScope, SharingStarted.Eagerly, emptyList())

    fun sessionListItems(): List<SessionListItem> = sessionListItems.value


    fun setLoginModeEmail(email: Boolean) {
        _state.update { it.copy(loginModeEmail = email, passwordVisible = false) }
    }

    fun setPasswordVisible(visible: Boolean) {
        _state.update { it.copy(passwordVisible = visible) }
    }

    fun clearAuthError() {
        _state.update { it.copy(authError = null) }
    }

    private var failedSessionDeletion: String? = null

    fun retryFailedSessionDeletion() { failedSessionDeletion?.let(::deleteSession) }

    fun clearSessionDeletionError() {
        failedSessionDeletion = null
        _state.update { it.copy(sessionDeletionError = null) }
    }

    fun clearRemoteError() {
        _state.update { it.copy(remoteIssue = null) }
    }

    fun clearChatError() {
        _state.update { it.copy(chatError = null) }
    }

    fun appendDictation(
        route: AppRoute.Chat,
        snapshot: org.agent567.android.ui.chat.DictationDraftSnapshot,
        currentVersion: Long,
        text: String,
    ): org.agent567.android.ui.chat.DictationApplyResult {
        val state = _state.value
        if (state.route != route || state.currentSessionId != snapshot.sessionId || state.isStreaming || state.contextBusy || state.loggingOut)
            return org.agent567.android.ui.chat.DictationApplyResult.Ignored
        val result = org.agent567.android.ui.chat.DraftDictationApplier.applyDictation(
            state.currentSessionId, state.draft, currentVersion, snapshot, text,
        )
        if (result is org.agent567.android.ui.chat.DictationApplyResult.Success) onDraftChange(result.newDraft)
        return result
    }

    fun onDraftChange(value: String) {
        val sid = _state.value.currentSessionId
        if (sid != null) {
            drafts[sid] = value
            if (value.isNotBlank()) {
                inputPredictionJobs.remove(sid)?.cancel()
                inputPredictionsBySession.remove(sid)
                inputPredictionLoadingSessions.remove(sid)
            }
        }
        _state.update {
            it.copy(
                draft = value,
                inputPredictions = if (value.isNotBlank()) emptyList() else sid?.let(inputPredictionsBySession::get).orEmpty(),
                inputPredictionLoading = sid != null && sid in inputPredictionLoadingSessions,
            )
        }
        persistCurrentDraft(immediate = false)
    }

    fun selectInputPrediction(value: String) {
        onDraftChange(value)
        _state.update { it.copy(inputPredictions = emptyList()) }
    }

    fun addPendingImages(images: List<MessageImage>) {
        if (images.isEmpty()) return
        _state.update { state ->
            val accepted = state.pendingImages.toMutableList()
            val existingIds = accepted.mapTo(mutableSetOf()) { it.id }
            var remainingBytes = (MAX_MESSAGE_IMAGE_TOTAL_BYTES - accepted.sumOf { it.pickedByteSize() }).coerceAtLeast(0)
            for (image in images) {
                if (accepted.size >= MAX_PICKED_IMAGE_COUNT || !existingIds.add(image.id)) continue
                val size = image.pickedByteSize()
                if (size > remainingBytes) continue
                accepted += image
                remainingBytes -= size
            }
            state.copy(pendingImages = accepted)
        }
        persistCurrentDraft()
    }

    fun removePendingImage(id: String) {
        _state.update { it.copy(pendingImages = it.pendingImages.filterNot { img -> img.id == id }) }
        persistCurrentDraft()
    }

    fun addPendingDocument(document: PendingFileAttachment) {
        _state.update { current ->
            if (
                current.pendingFiles.any { it.id == document.id } ||
                document.byteSize() !in 1..org.agent567.android.ui.media.MAX_MESSAGE_FILE_BYTES ||
                current.pendingFiles.size >= MAX_MESSAGE_FILE_COUNT ||
                current.pendingFiles.sumOf { it.byteSize() } + document.byteSize() > MAX_MESSAGE_FILE_TOTAL_BYTES
            ) current
            else current.copy(pendingFiles = current.pendingFiles + document)
        }
        persistCurrentDraft()
    }

    fun setPendingDocumentScope(id: String, scope: String) {
        if (scope.length > 300) return
        _state.update { it.copy(pendingFiles = it.pendingFiles.map { file -> if (file.id == id) file.copy(readScope = scope) else file }) }
        persistCurrentDraft()
    }

    fun removePendingDocument(id: String) {
        _state.update { it.copy(pendingFiles = it.pendingFiles.filterNot { document -> document.id == id }) }
        persistCurrentDraft()
    }

    fun setGroupPickerOpen(open: Boolean) {
        _state.update { it.copy(groupPickerOpen = open) }
        if (open) refreshGroupCatalog()
    }

    fun openModelGroups() {
        navigate(AppRoute.ModelGroups)
        if (container.tokenStore.accessToken != null) refreshGroupCatalog()
    }

    fun applyGroupWizard(chatGroup: String?, imageGroup: String?, enableImageGen: Boolean) {
        val current = _state.value
        if (container.tokenStore.accessToken == null || current.loggingOut) return
        val chatSelection = chatGroup?.takeUnless(::isImageOnlyGroup)?.takeIf { it != current.active567Group && it in current.available567Groups }
        val imageSelection = imageGroup?.takeIf { it != current.activeImageGroup && it in current.available567Groups }
        if (chatSelection != null) updateChatGroupSelection(chatSelection)
        if (imageSelection != null) updateImageGroupSelection(imageSelection)
        setImageGenEnabled(enableImageGen)
        if (current.route == AppRoute.ModelGroups) navigateBackFromSecondary()
        val selected = setOfNotNull(chatSelection, imageSelection)
        if (selected.isNotEmpty()) refreshGroupCatalog(restart = true, explicitGroups = selected)
    }

    fun setActive567Group(group: String?) {
        if (isImageOnlyGroup(group)) return
        updateChatGroupSelection(group)
        refreshGroupCatalog(restart = true, explicitGroups = setOfNotNull(group))
    }

    private fun updateChatGroupSelection(group: String?) {
        val oldGroup = _state.value.active567Group
        container.preferences.active567Group = group
        container.preferences.setCatalogChange(false, null)
        val cached = if (oldGroup != group) cachedModels(group) else _state.value.models
        _state.update { it.copy(active567Group = group, catalogLoading = cached.isEmpty(), models = cached, chatSelectionRemoved = null, chatCatalogUnavailable = false,
            selectedModelId = resolveModelId(container.preferences.lastModelId, cached)) }
    }

    fun setImagePickerOpen(open: Boolean) {
        _state.update {
            it.copy(
                imagePickerOpen = open,
                imageGroupExpanded = if (open && it.activeImageGroup == null) true else it.imageGroupExpanded,
            )
        }
        if (open) refreshGroupCatalog()
    }

    fun setImageGroupExpanded(expanded: Boolean) {
        _state.update { it.copy(imageGroupExpanded = expanded) }
        if (expanded) refreshGroupCatalog()
    }

    fun setImageGenEnabled(enabled: Boolean) {
        container.preferences.imageGenEnabled = enabled
        _state.update { it.copy(imageGenEnabled = enabled) }
    }

    fun setActiveImageGroup(group: String?) {
        updateImageGroupSelection(group)
        refreshGroupCatalog(restart = true, explicitGroups = setOfNotNull(group))
    }

    private fun updateImageGroupSelection(group: String?) {
        val oldGroup = _state.value.activeImageGroup
        container.preferences.activeImageGroup = group
        container.preferences.setCatalogChange(true, null)
        val changedGroup = if (group == oldGroup) null else cachedImageGroup(group)
        val allIds = changedGroup?.map { it.id } ?: _state.value.imageGroupModelIds
        val ids = changedGroup?.let(container.client.models::drawingModels) ?: _state.value.availableImageModels
        val chosen = chooseImage(_state.value.activeImageModel.takeIf { oldGroup == group }, ids, allIds)
        container.preferences.activeImageModel = chosen
        _state.update { it.copy(activeImageGroup = group, imageGroupExpanded = false, imageModelsLoading = true, imageSelectionRemoved = null, imageCatalogUnavailable = false,
            imageGroupModelIds = allIds, availableImageModels = ids, activeImageModel = chosen) }
    }

    fun setActiveImageModel(model: String?) {
        if (model != null && (_state.value.activeImageGroup == null || model !in _state.value.imageGroupModelIds)) return
        container.preferences.setCatalogChange(true, null)
        container.preferences.activeImageModel = model
        _state.update {
            it.copy(
                activeImageModel = model,
                imageSelectionRemoved = null,
                imagePickerOpen = false,
            )
        }
    }

    private fun RemoteSessionModelCatalog.forConversation(): RemoteSessionModelCatalog {
        val allowed = container.client.models.conversationModels(models).map { model ->
            val level = currentReasoningLevel?.takeIf { currentModelId == model.id && it in model.reasoningLevels }
            model.copy(selectedReasoningLevel = level)
        }
        val selected = currentModelId?.takeIf { key -> allowed.any { it.id == key } }
        return copy(models = allowed, currentModelId = selected,
            currentModelUnavailable = currentModelUnavailable || (currentModelId != null && selected == null))
    }

    fun selectReasoningLevel(model: LlmModel, level: String?) {
        val state = _state.value
        val route = state.route as? AppRoute.Chat ?: return
        if (state.isStreaming || state.contextBusy || state.reasoningSaving || state.loggingOut) return
        val desktop = route.surface == ChatSurface.Desktop
        val selected = if (desktop) state.desktopModels.firstOrNull { it.id == state.desktopSelectedModelId } else state.selectedConversationModel()
        if (selected == null || selected.id != model.id || selected.groupName != model.groupName || !selected.reasoning ||
            selected.reasoningLevels.isEmpty() || (level != null && level !in selected.reasoningLevels)) return
        if (!desktop) {
            val group = state.active567Group ?: return
            if (selected.groupName != null && selected.groupName != group) return
            container.preferences.setReasoningLevel(group, selected.id, level)
            _state.update { current ->
                current.copy(models = current.models.map { if (it.id == selected.id) it.copy(selectedReasoningLevel = level) else it })
            }
            return
        }
        val sid = state.currentSessionId ?: return
        if (!state.desktopReasoningSupported || state.desktopModelUnavailable || state.desktopCatalogLoading) return
        updateVisibleSession(sid) { it.copy(reasoningSaving = true, modelPickerNotice = null) }
        viewModelScope.launch {
            try {
                val session = container.sessionStore.getSession(sid) ?: return@launch
                val remoteId = session.remoteSessionId ?: return@launch
                val catalog = container.remoteConversationGateway.selectDesktopReasoning(sid, remoteId, selected.id, level)
                    ?.forConversation() ?: throw RemoteConversationException("电脑未确认思考强度，请刷新后重试。")
                if (catalog.currentModelId != selected.id || !catalog.supportsReasoningSelection || catalog.currentModelUnavailable ||
                    (level != null && catalog.currentReasoningLevel != level)) {
                    throw RemoteConversationException("电脑上的模型设置已改变，请刷新后重试。")
                }
                if (container.sessionStore.getSession(sid)?.remoteSessionId != remoteId) return@launch
                updateVisibleSession(sid) { current ->
                    if (current.desktopSelectedModelId != selected.id) current else current.copy(desktopModels = catalog.models)
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                updateVisibleSession(sid) { it.copy(modelPickerNotice = "电脑未确认思考强度，请刷新后重试。") }
            } finally {
                updateVisibleSession(sid) { it.copy(reasoningSaving = false) }
            }
        }
    }

    fun selectModel(model: LlmModel) {
        if (_state.value.reasoningSaving || !model.outputKind().supportsChat) return
        val sid = _state.value.currentSessionId
        if (sid != null) {
            viewModelScope.launch {
                val session = container.sessionStore.getSession(sid) ?: return@launch
                if (session.origin == ConversationOrigin.Desktop) {
                    try {
                        val ready = ensureDesktopSessionModels(sid)
                            ?: throw RemoteConversationException("电脑会话尚未准备好，请稍后重试")
                        if (ready.second.models.none { it.id == model.id }) throw RemoteConversationException("该模型已不可用，请刷新电脑端模型列表")
                        val catalog = container.remoteConversationGateway.selectDesktopSessionModel(
                            sid,
                            ready.first,
                            model.id,
                        )?.forConversation() ?: throw RemoteConversationException("无法切换电脑端模型，请确认电脑仍在线")
                        val selected = catalog.models.firstOrNull { it.id == catalog.currentModelId && it.id == model.id }
                            ?: throw RemoteConversationException("电脑端未确认所选模型，请刷新后重试")
                        // ensureDesktopSessionModels may have just persisted the remote session id.
                        // Re-read before updating model metadata so this copy does not overwrite it.
                        val latestSession = container.sessionStore.getSession(sid) ?: session
                        container.sessionStore.updateSession(latestSession.copy(modelId = selected.id, modelName = selected.name))
                        updateVisibleSession(sid) {
                            it.copy(
                                desktopModels = catalog.models,
                                desktopSelectedModelId = selected.id,
                                desktopModelUnavailable = false,
                                desktopReasoningSupported = catalog.supportsReasoningSelection,
                                desktopServiceRoute = catalog.serviceRoute,
                                desktopServiceRouteSessionId = sid,
                                modelPickerOpen = false,
                            )
                        }
                    } catch (error: Throwable) {
                        setSessionError(sid, error, desktopOnly = true)
                    }
                    return@launch
                }
                if (_state.value.currentSessionId != sid || _state.value.models.none { it.id == model.id }) return@launch
                container.preferences.lastModelId = model.id
                container.preferences.setCatalogChange(false, null)
                _state.update { it.copy(selectedModelId = model.id, modelPickerOpen = false, chatSelectionRemoved = null) }
                container.sessionStore.updateSession(session.copy(modelId = model.id, modelName = model.name))
            }
            return
        }
        if (_state.value.models.none { it.id == model.id }) return
        container.preferences.lastModelId = model.id
        container.preferences.setCatalogChange(false, null)
        _state.update { it.copy(selectedModelId = model.id, modelPickerOpen = false, chatSelectionRemoved = null) }
    }

    fun setThemeMode(mode: ThemeMode) {
        container.preferences.setThemeMode(mode)
    }

    fun setStartupPage(page: StartupPage) {
        container.preferences.setStartupPage(page)
    }

    fun setMotionEnabled(enabled: Boolean) {
        container.preferences.setMotionEnabled(enabled)
    }

    fun setToolRoundLimit(rounds: Int?) {
        container.preferences.setToolRoundLimit(rounds)
        _state.update { it.copy(toolRoundLimit = rounds, suggestedToolRounds = container.preferences.suggestedToolRounds) }
    }

    fun setInputPredictionEnabled(enabled: Boolean) {
        container.preferences.setInputPredictionEnabled(enabled)
        if (!enabled) {
            inputPredictionJobs.values.forEach(Job::cancel)
            inputPredictionJobs.clear()
            inputPredictionsBySession.clear()
            inputPredictionLoadingSessions.clear()
            _state.update { it.copy(inputPredictions = emptyList(), inputPredictionLoading = false) }
        }
    }

    fun setAutoRequestDesktopScreen(enabled: Boolean) {
        container.preferences.setAutoRequestDesktopScreen(enabled)
    }

    fun setShowBottomNavLabels(enabled: Boolean) {
        container.preferences.setShowBottomNavLabels(enabled)
    }

    fun setConfirmBeforeDelete(enabled: Boolean) {
        container.preferences.setConfirmBeforeDelete(enabled)
    }

    fun setMigrationBackupLimitMb(limitMb: Int) {
        container.preferences.setMigrationBackupLimitMb(limitMb)
    }

    fun setGitHubDownloadSource(source: String, customPrefix: String): Boolean {
        return runCatching {
            if (source == org.agent567.android.app.AppPreferences.DOWNLOAD_SOURCE_CUSTOM) {
                container.preferences.customPrefix = customPrefix
            }
            container.preferences.downloadSource = source
            _state.update { it.copy(downloadSource = source, customDownloadPrefix = container.preferences.customPrefix) }
        }.isSuccess
    }

    fun clearLocalSessions() {
        viewModelScope.launch {
            cancelAllStreams()
            messagesCollectJob?.cancel()
            messagesCollectJob = null
            draftWriter.forget(SessionStore.NEW_CHAT_DRAFT)
            container.sessionStore.deleteSession(SessionStore.NEW_CHAT_DRAFT)
            container.sessionStore.sessions.value.map { it.id }.forEach { id ->
                draftWriter.forget(id)
                container.sessionStore.deleteSession(id)
            }
            drafts.clear()
            composerDrafts.clear()
            newPhoneDraft = null
            draftReadJob?.cancel()
            container.preferences.lastSessionId = null
            _state.update {
                it.copy(
                    currentSessionId = null,
                    queuedInputs = emptyList(),
                    backStack = it.backStack.filterNot { page -> page is AppRoute.Chat },
                    messages = emptyList(),
                    draft = "",
                    pendingImages = emptyList(),
                    pendingFiles = emptyList(),
                    pendingQuestion = null,
                    isStreaming = false,
                    streamingStatus = null,
                    modelPickerOpen = false,
                )
            }
        }
    }

    fun exportSessionMigration(
        passphrase: String,
        onProgress: (String) -> Unit = {},
        onComplete: (ByteArray?, String?) -> Unit,
    ) {
        viewModelScope.launch {
            val limitMb = container.preferences.migrationBackupLimitMb.value
            val result = runCatching {
                withContext(Dispatchers.Default) {
                    SessionMigrationBackup(container.sessionStore).export(passphrase, limitMb) { progress ->
                        val message = when (progress.stage) {
                            org.agent567.android.data.session.MigrationBackupProgress.Stage.Collecting ->
                                if (progress.total > 0) "正在读取会话 ${progress.completed}/${progress.total}…" else Str.migrationProgressCollecting
                            org.agent567.android.data.session.MigrationBackupProgress.Stage.Encrypting -> Str.migrationProgressEncrypting
                            else -> Str.migrationProgressCollecting
                        }
                        viewModelScope.launch { onProgress(message) }
                    }
                }
            }
            val error = result.exceptionOrNull()
            val message = when (error) {
                is MigrationBackupTooLargeException ->
                    Str.migrationBackupTooLarge
                        .replace("{actual}", formatBackupSizeMb(error.actualBytes))
                        .replace("{limit}", formatBackupSizeMb(error.limitBytes))
                null -> null
                else -> Str.migrationExportFailure
            }
            onComplete(result.getOrNull(), message)
        }
    }

    fun sendSessionMigrationToDesktop(
        deviceId: String,
        passphrase: String,
        onProgress: (String) -> Unit = {},
        onComplete: (Boolean, String?) -> Unit,
    ) {
        viewModelScope.launch {
            val device = container.remoteConversationGateway.devices.value.firstOrNull {
                it.id == deviceId && it.status == DeviceStatus.Online
            }
            if (device == null) {
                onComplete(false, Str.migrationSendNoDevice)
                return@launch
            }
            val limitMb = container.preferences.migrationBackupLimitMb.value
            val result = runCatching {
                val archive = withContext(Dispatchers.Default) {
                    SessionMigrationBackup(container.sessionStore).export(passphrase, limitMb)
                }
                try {
                    val sent = container.remoteConversationGateway.sendEncryptedSessionMigrationArchive(
                        device.id,
                        archive,
                        passphrase,
                        onAwaitingApproval = { onProgress(Str.migrationSendAwaitingApproval) },
                    ) { completed, total ->
                        onProgress("${Str.migrationSendProgress} $completed/$total")
                    }
                    when (sent) {
                        true -> true
                        false -> throw IllegalStateException(Str.migrationSendUnsupported)
                        null -> throw IllegalStateException(Str.migrationSendNoDevice)
                    }
                } finally {
                    archive.fill(0)
                }
            }
            val error = result.exceptionOrNull()
            onComplete(result.getOrDefault(false), error?.message)
        }
    }

    private companion object {
        const val DEFAULT_IMAGE_MODEL = "gemini-3.1-flash-image"
    }

    fun importSessionMigration(
        archive: ByteArray,
        passphrase: String,
        onProgress: (String) -> Unit = {},
        onComplete: (Int?, String?) -> Unit,
    ) {
        viewModelScope.launch {
            val result = runCatching {
                withContext(Dispatchers.Default) {
                    SessionMigrationBackup(container.sessionStore).import(archive, passphrase) { progress ->
                        val message = when (progress.stage) {
                            org.agent567.android.data.session.MigrationBackupProgress.Stage.Decrypting -> Str.migrationProgressDecrypting
                            org.agent567.android.data.session.MigrationBackupProgress.Stage.Importing -> Str.migrationProgressImporting
                            else -> Str.migrationProgressImporting
                        }
                        viewModelScope.launch { onProgress(message) }
                    }
                }
            }
            val error = result.exceptionOrNull()
            onComplete(
                result.getOrNull(),
                when (error) {
                    is MigrationBackupTooLargeException -> Str.migrationImportTooLarge
                        .replace("{limit}", formatBackupSizeMb(error.limitBytes))
                    else -> error?.message
                },
            )
        }
    }

    fun login(accountOrEmail: String, password: String) {
        if (_state.value.authLoading) return
        _state.update { it.copy(authLoading = true, authError = null) }
        val revision = ++authRevision
        publicCatalogJob?.cancel()
        groupCatalogJob?.cancel()
        workspaceJob?.cancel()
        authJob = viewModelScope.launch {
            try {
                val session = withContext(Dispatchers.IO) { if (password.isBlank()) {
                    container.client.auth.loginWithAccessToken(accountOrEmail.trim())
                } else if (_state.value.loginModeEmail) {
                    container.client.auth.loginWithEmailPassword(accountOrEmail.trim(), password)
                } else {
                    container.client.auth.loginWithAccount(accountOrEmail.trim(), password)
                } }
                if (revision != authRevision) return@launch
                withContext(Dispatchers.IO) { authPersistence.withLock {
                if (revision != authRevision) return@withLock
                container.preferences.authLoginType = if (password.isBlank()) "token" else "account"
                container.preferences.authAccount = accountOrEmail.trim().takeIf { password.isNotBlank() }
                container.preferences.authPassword = if (password.isBlank()) null else password
                container.preferences.authToken = session.accessToken
                container.preferences.authRefreshToken = session.refreshToken
                container.preferences.authUsername = session.user.nickname.ifBlank { session.user.username }
                container.preferences.authQuota = session.user.quota
                container.preferences.authUserId = session.user.id
                } }
                if (revision != authRevision) return@launch
                _state.update { it.copy(user = session.user, authLoading = false) }

                val pendingAction = pendingLoginAction
                pendingLoginAction = null
                loadWorkspace(
                    if (pendingAction == null) container.preferences.startupPage.value else StartupPage.NewChat,
                    verifiedUser = session.user.takeIf { it.id > 0 },
                )
                when (pendingAction) {
                    PendingLoginAction.CloudConversation -> newChat()
                    PendingLoginAction.GroupSelection -> openModelGroups()
                    null -> Unit
                }
            } catch (error: CancellationException) { throw error }
            catch (t: Throwable) {
                if (revision != authRevision) return@launch
                _state.update {
                    it.copy(authLoading = false, authError = ErrorMapper.from(t))
                }
                return@launch
            }
            _state.update { it.copy(authLoading = false) }
        }
    }

    private enum class PendingLoginAction {
        CloudConversation, GroupSelection,
    }

    fun sendVerificationCode(email: String, onResult: (Boolean, String) -> Unit) {
        viewModelScope.launch {
            try {
                val msg = container.client.auth.sendVerificationCode(email)
                onResult(true, msg)
            } catch (t: Throwable) {
                onResult(false, t.message ?: "发送验证码失败")
            }
        }
    }

    fun register(
        username: String,
        password: String,
        email: String,
        code: String,
        affCode: String?,
        onResult: (Boolean, String?) -> Unit,
    ) {
        if (_state.value.authLoading) return
        _state.update { it.copy(authLoading = true, authError = null) }
        val revision = ++authRevision
        publicCatalogJob?.cancel()
        groupCatalogJob?.cancel()
        workspaceJob?.cancel()
        authJob = viewModelScope.launch {
            try {
                val session = withContext(Dispatchers.IO) { container.client.auth.register(username, password, email, code, affCode) }
                if (revision != authRevision) return@launch
                withContext(Dispatchers.IO) { authPersistence.withLock {
                if (revision != authRevision) return@withLock
                container.preferences.authLoginType = "account"
                container.preferences.authAccount = username.trim()
                container.preferences.authPassword = password
                container.preferences.authToken = session.accessToken
                container.preferences.authRefreshToken = session.refreshToken
                container.preferences.authUsername = session.user.nickname.ifBlank { session.user.username }
                container.preferences.authQuota = session.user.quota
                container.preferences.authUserId = session.user.id
                } }
                if (revision != authRevision) return@launch

                _state.update { it.copy(user = session.user, authLoading = false) }
                val pendingAction = pendingLoginAction
                pendingLoginAction = null
                loadWorkspace(
                    if (pendingAction == null) container.preferences.startupPage.value else StartupPage.NewChat,
                    verifiedUser = session.user.takeIf { it.id > 0 },
                )
                when (pendingAction) {
                    PendingLoginAction.CloudConversation -> newChat()
                    PendingLoginAction.GroupSelection -> openModelGroups()
                    null -> Unit
                }
                onResult(true, null)
            } catch (error: CancellationException) { throw error }
            catch (t: Throwable) {
                if (revision != authRevision) return@launch
                val err = ErrorMapper.from(t)
                _state.update {
                    it.copy(authLoading = false, authError = err)
                }
                onResult(false, err.message)
                return@launch
            }
            _state.update { it.copy(authLoading = false) }
        }
    }

    fun setTopupDialogOpen(open: Boolean) {
        _state.update { it.copy(topupDialogOpen = open, topupLoading = false, topupMessage = null) }
    }

    fun topupWithKey(key: String, onResult: (Boolean, String) -> Unit) {
        viewModelScope.launch {
            _state.update { it.copy(topupLoading = true, topupMessage = null) }
            try {
                val msg = container.client.subscription.topupWithKey(key)
                refreshCatalog()
                _state.update { it.copy(topupLoading = false, topupMessage = msg) }
                onResult(true, msg)
            } catch (t: Throwable) {
                val err = t.message ?: "兑换失败"
                _state.update { it.copy(topupLoading = false, topupMessage = err) }
                onResult(false, err)
            }
        }
    }

    fun createPayOrder(
        amount: Int,
        method: String,
        onUrlReady: (org.agent567.android.core.PayOrderResult, Long) -> Unit,
        onError: (String) -> Unit,
    ) {
        val client = container.client
        val revision = authRevision
        viewModelScope.launch {
            _state.update { it.copy(topupLoading = true, topupMessage = null) }
            try {
                val freshUser = client.auth.me()
                if (!isCurrentAccount(client, revision)) return@launch
                check(freshUser.id == _state.value.user?.id) { Str.topupCreateFailed }
                container.preferences.authUsername = freshUser.nickname.ifBlank { freshUser.username }
                container.preferences.authQuota = freshUser.quota
                container.preferences.authUserId = freshUser.id
                _state.update { it.copy(user = freshUser) }
                val payResult = client.subscription.createPayOrder(amount, method)
                if (!isCurrentAccount(client, revision)) return@launch
                onUrlReady(payResult, freshUser.quota)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                if (!isCurrentAccount(client, revision)) return@launch
                val err = error.message ?: Str.topupCreateFailed
                _state.update { it.copy(topupMessage = err) }
                onError(err)
            } finally {
                if (authRevision == revision) _state.update { it.copy(topupLoading = false) }
            }
        }
    }

    fun logout(clearLocalSessions: Boolean) {
        if (_state.value.authLoading) return
        _state.update { it.copy(authLoading = true) }
        viewModelScope.launch { forceLogout(keepLocalSessions = !clearLocalSessions) }
    }

    private suspend fun forceLogout(keepLocalSessions: Boolean, message: String? = null) {
        val revision = ++authRevision
        publicCatalogJob?.cancel()
        stopQuestionObservation()
        answeredQuestionRequests.clear()
        groupCatalogJob?.cancel()
        container.invalidateSharedContent()
        failedSessionDeletion = null
        pendingLoginAction = null
        pendingNewChatDraft = ""
        val connections = listOfNotNull(pairingConnectJob) + restoringDesktops.values.toList()
        connections.forEach(Job::cancel)
        catalogJobs.values.toList().forEach(Job::cancel)
        desktopHistoryJob?.cancel()
        messagesCollectJob?.cancel()
        toolboxJob?.cancel()
        sharedContentQueue.clear()
        _state.update { it.copy(sessionDeletionError = null) }
        authJob?.cancel()
        workspaceJob?.cancel()
        localWorkspaceJob?.cancel()
        projectCreationJob?.cancel()
        cancelTermuxPolling()
        cancelAllStreams()
        _state.update {
            it.copy(
                mainAccessGranted = false,
                workspaceProjects = emptyList(),
                workspaceProjectId = null,
                workspaceFiles = emptyList(),
                workspaceFilePath = null,
                workspaceEditor = null,
                workspacePreviewOpen = false,
                workspaceLoaded = false,
                workspaceLoading = false,
                workspaceError = null,
                devices = emptyList(),
                remoteDesktopSessions = emptyList(),
                remoteIssue = null,
                remoteConnecting = false,
                authLoading = true,
                loggingOut = true,
                retryFileSelection = null,
                sharedContentToPlace = null,
                sharedContentBusy = false,
                sharedContentQueued = 0,
                sharedContentError = null,
                catalogLoading = false,
                quotaRefreshing = false,
                accountVerifying = false,
                accountVerificationMessage = null,
                user = null,
                subscription = null,
                subscriptionLoadFailed = false,
                available567Groups = emptyMap(), active567Group = null, activeImageGroup = null,
                chatSelectionRemoved = null, imageSelectionRemoved = null, groupDirectoryUnavailable = false,
                chatCatalogUnavailable = false, imageCatalogUnavailable = false, desktopCatalogLoading = false,
                imageGroupModelIds = emptyList(), availableImageModels = emptyList(), activeImageModel = null, imageModelsLoading = false,
                models = emptyList(),
                selectedModelId = null,
                currentSessionId = null,
                queuedInputs = emptyList(),
                draftHandoff = DraftHandoffState(),
                messages = emptyList(),
                draft = "",
                pendingImages = emptyList(),
                pendingFiles = emptyList(),
                isStreaming = false,
                streamingStatus = null,
                pendingQuestion = null,
                route = AppRoute.Login,
                loginModeEmail = false,
                passwordVisible = false,
                backStack = emptyList(),
                modelPickerOpen = false,
                authError =
                    message?.let {
                        UiError(title = "已退出", message = it, action = UiErrorAction.None)
                    },
            )
        }
        try {
            draftWriter.flush().forEach { it.join() }
            if (draftWriter.discardAfterLogout() && keepLocalSessions) _state.update {
                it.copy(authError = UiError(Str.draftSaveFailed, listOfNotNull(message, Str.logoutDraftWriteFailed).joinToString("\n"), UiErrorAction.None))
            }
            resultInboxCoordinator.clear()
            withContext(Dispatchers.IO) { authPersistence.withLock {
                container.client.auth.clearLocalSession()
                container.preferences.clearAuthSnapshot()
                if (!keepLocalSessions) {
                    container.sessionStore.deleteSession(SessionStore.NEW_CHAT_DRAFT)
                    container.sessionStore.sessions.value.map { it.id }.forEach { container.sessionStore.deleteSession(it) }
                }
                container.preferences.lastSessionId = null
            } }
            drafts.clear()
            composerDrafts.clear()
            newPhoneDraft = null
            draftReadJob?.cancel()
            connections.forEach { it.join() }
            val gateway = container.remoteConversationGateway
            for (device in gateway.devices.value) {
                try {
                    gateway.disconnect(device.id)
                } catch (error: CancellationException) {
                    throw error
                } catch (_: Exception) {
                    org.agent567.android.domain.remote.connection.PlatformRemoteLogger.warn("desktop disconnect failed during logout", emptyMap())
                }
            }
        } finally {
            if (authRevision == revision) _state.update { it.copy(authLoading = false, loggingOut = false) }
        }
    }

    fun refreshCatalog() {
        val client = container.client
        val revision = authRevision
        refreshGroupCatalog()
        viewModelScope.launch(org.agent567.android.app.RequestClientContext(client)) {
            val sub = catalogOrNull { client.subscription.me() }
            if (isCurrentAccount(client, revision)) _state.update { it.copy(subscription = sub, subscriptionLoadFailed = sub == null) }
        }
    }

    fun refreshQuota() {
        if (_state.value.quotaRefreshing || _state.value.accountVerifying || _state.value.user == null) return
        val client = container.client
        val revision = authRevision
        _state.update { it.copy(quotaRefreshing = true) }
        viewModelScope.launch(org.agent567.android.app.RequestClientContext(client)) {
            try {
                refreshWorkspaceSnapshot(client, revision)
                if (isCurrentAccount(client, revision) && _state.value.accountVerificationMessage == null) refreshGroupCatalog()
            } finally {
                if (authRevision == revision) _state.update { it.copy(quotaRefreshing = false) }
            }
        }
    }

    fun newChat(initialDraft: String = pendingNewChatDraft.also { pendingNewChatDraft = "" }) {
        if (!_state.value.mainAccessGranted || container.tokenStore.accessToken.isNullOrBlank()) {
            openLogin()
            return
        }
        viewModelScope.launch {
            val session = createPhoneSession()
            if (_state.value.selectedModelId == null && session.modelId != null) {
                _state.update { it.copy(selectedModelId = session.modelId) }
            }
            if (initialDraft.isEmpty()) newPhoneDraft = NewPhoneDraft(session.id, container.preferences.lastSessionId)
            saveComposerDraft(session.id, SessionDraft(initialDraft))
            openChat(
                sessionId = session.id,
                surface = ChatSurface.Cloud,
                title = session.title,
            )
            if (_state.value.active567Group == null) openModelGroups()
        }
    }

    fun startDesktopConversation(deviceId: String) {
        if (!_state.value.mainAccessGranted) return
        viewModelScope.launch {
            val device = _state.value.devices.firstOrNull { it.id == deviceId && it.status == DeviceStatus.Online }
            if (device == null) {
                _state.update {
                    it.copy(
                        remoteIssue = RemoteConnectionIssue(UiError(Str.desktopUnavailable, Str.desktopUnavailableHint), deviceId),
                    )
                }
                return@launch
            }
            val session =
                container.sessionStore.createSession(
                    title = Str.conversationWith.replace("%s", device.name),
                    origin = ConversationOrigin.Desktop,
                    remoteDeviceId = deviceId,
                    remoteSessionCreatedOnMobile = true,
                )
            openChat(
                sessionId = session.id,
                surface = ChatSurface.Desktop,
                title = session.title,
                deviceId = deviceId,
            )
        }
    }

    fun deleteSession(sessionId: String) {
        failedSessionDeletion = sessionId
        _state.update { it.copy(sessionDeletionError = null) }
        viewModelScope.launch {
            val session = container.sessionStore.sessions.value.firstOrNull { it.id == sessionId }
            val entry = _state.value.remoteDesktopSessions.firstOrNull { it.listId == sessionId }
            if (session == null && entry == null) {
                _state.update { it.copy(sessionDeletionError = ErrorMapper.from(RemoteConversationException(Str.deleteRemoteUnavailable))) }
                return@launch
            }
            val remoteSessionId = session?.remoteSessionId ?: entry?.summary?.id
            if (remoteSessionId != null) {
                val deviceId = session?.remoteDeviceId ?: entry?.deviceId
                if (deviceId == null) {
                    _state.update { it.copy(sessionDeletionError = ErrorMapper.from(RemoteConversationException(Str.deleteRemoteConnectFirst))) }
                    return@launch
                }
                try {
                    val deleted = container.remoteConversationGateway.deleteDesktopSession(deviceId, remoteSessionId)
                    if (deleted != true) throw RemoteConversationException(Str.deleteRemoteUnavailable)
                } catch (error: Throwable) {
                    if (error !is CancellationException) {
                        _state.update { it.copy(sessionDeletionError = ErrorMapper.from(error)) }
                    }
                    return@launch
                }
                session?.let {
                    cancelStream(it.id)
                    draftWriter.forget(it.id)
                    container.sessionStore.deleteSession(it.id)
                    drafts.remove(it.id)
                    composerDrafts.remove(it.id)
                    if (container.preferences.lastSessionId == it.id) {
                        container.preferences.lastSessionId = null
                    }
                }
                if (_state.value.currentSessionId == sessionId) {
                    if ((_state.value.route as? AppRoute.Chat)?.sessionId == sessionId) navigateBackFromSecondary()
                    clearDeletedCurrentSession(sessionId, session?.origin)
                }
                // Remove the local inbox entry after the session deletion succeeds. This
                // preserves the retryable deletion behavior if inbox cleanup is busy.
                resultInboxCoordinator.removeSession(deviceId, remoteSessionId)
                _state.update { state ->
                    state.copy(
                        remoteDesktopSessions = state.remoteDesktopSessions.filterNot { it.deviceId == deviceId && it.summary.id == remoteSessionId },
                        sessionDeletionError = null,
                        pendingQuestion = state.pendingQuestion?.takeIf { it.sessionId != sessionId },
                    )
                }
                return@launch
            }
            cancelStream(sessionId)
            try {
                container.sessionStore.deleteSession(sessionId)
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                if (failedSessionDeletion == sessionId) _state.update { it.copy(sessionDeletionError = ErrorMapper.from(error)) }
                return@launch
            }
            draftWriter.forget(sessionId)
            resultInboxCoordinator.removeSession(null, sessionId)
            drafts.remove(sessionId)
            composerDrafts.remove(sessionId)
            if (container.preferences.lastSessionId == sessionId) {
                container.preferences.lastSessionId = null
            }
            if ((_state.value.route as? AppRoute.Chat)?.sessionId == sessionId) navigateBackFromSecondary()
            clearDeletedCurrentSession(sessionId, session?.origin)
            _state.update { state ->
                state.copy(pendingQuestion = state.pendingQuestion?.takeIf { it.sessionId != sessionId })
            }
        }
    }

    private fun clearDeletedCurrentSession(sessionId: String, origin: ConversationOrigin?) {
        _state.update { state ->
            if (state.currentSessionId != sessionId) return@update state
            state.copy(
                currentSessionId = null,
                queuedInputs = emptyList(),
                backStack = state.backStack.filterNot { it is AppRoute.Chat && it.sessionId == sessionId },
                workspaceProjectId = if (origin == ConversationOrigin.Cloud) container.preferences.workspaceProjectId.value else state.workspaceProjectId,
                workspaceFiles = emptyList(),
                workspaceFilePath = null,
                workspaceEditor = null, workspacePreviewOpen = false,
                messages = emptyList(),
                draft = "",
                pendingImages = emptyList(),
                pendingFiles = emptyList(),
                pendingQuestion = null,
            )
        }
    }

    fun renameSession(sessionId: String, title: String) {
        if (container.sessionStore.sessions.value.any { it.id == sessionId && it.assistantOwnerId != null }) {
            renameAssistant(sessionId, title)
            return
        }
        viewModelScope.launch {
            val session = container.sessionStore.getSession(sessionId) ?: return@launch
            val cleaned = title.trim().ifBlank { SessionStore.DEFAULT_TITLE }
            container.sessionStore.updateSession(session.copy(title = cleaned, titleManuallyEdited = true))
        }
    }

    private suspend fun generatePhoneSessionTitle(
        sessionId: String,
        firstMessage: String,
        modelId: String,
        groupName: String?,
    ) {
        if (groupName == null) return
        val session = container.sessionStore.getSession(sessionId) ?: return
        if (session.titleManuallyEdited || session.title != SessionStore.DEFAULT_TITLE) return
        try {
            val title = buildString {
                container.client.chat.stream(
                    model = modelId,
                    messages = listOf(
                        ChatMessage(
                            ChatRole.System,
                            "为这段对话起一个简短、具体的标题，遵循电脑端对话列表的命名风格。使用用户消息的语言；中文控制在 2 到 12 个字，其他语言不超过 8 个词。只输出标题，不要引号、解释或 Markdown。",
                        ),
                        ChatMessage(ChatRole.User, firstMessage),
                    ),
                    temperature = 0.2,
                    groupName = groupName,
                ).collect { event ->
                    if (event is ChatStreamEvent.Delta && length < 160) append(event.text.take(160 - length))
                    if (event is ChatStreamEvent.Error) throw event.exception
                }
            }.trim().trim('"', '\'', '`', '“', '”', '「', '」').replace(Regex("\\s+"), " ")
                .removePrefix("标题：")
                .removePrefix("标题:")
                .take(80)
                .trim()
            updatePhoneAutoTitle(sessionId, title.ifBlank { firstMessage.take(40) })
        } catch (error: Throwable) {
            if (error is CancellationException) throw error
            updatePhoneAutoTitle(sessionId, firstMessage.take(40))
        }
    }

    private suspend fun updatePhoneAutoTitle(sessionId: String, title: String) {
        if (title.isBlank()) return
        val latest = container.sessionStore.getSession(sessionId) ?: return
        if (!latest.titleManuallyEdited && latest.title == SessionStore.DEFAULT_TITLE) {
            container.sessionStore.updateSession(latest.copy(title = title.trim()))
        }
    }

    private suspend fun generateInputPredictions(
        modelId: String,
        groupName: String?,
        conversation: String,
    ): List<String> {
        if (groupName == null || conversation.isBlank()) return emptyList()
        return try {
            val output = buildString {
                container.client.chat.stream(
                    model = modelId,
                    messages = listOf(
                        ChatMessage(
                            ChatRole.System,
                            "根据最近对话，预测用户接下来最可能发送的 0 到 3 条短消息。使用用户的第一人称和对话语言，只输出建议内容，每条单独一行，不要解释。没有自然后续时不输出内容。",
                        ),
                        ChatMessage(ChatRole.User, conversation),
                    ),
                    temperature = 0.5,
                    groupName = groupName,
                ).collect { event ->
                    if (event is ChatStreamEvent.Delta && length < 1200) append(event.text.take(1200 - length))
                    if (event is ChatStreamEvent.Error) throw event.exception
                }
            }
            output.lineSequence()
                .map { it.trim().replace(Regex("^(?:[-*•]|\\d+[.、)])\\s*"), "").trim('"', '\'', '`') }
                .filter { it.length in 2..120 }
                .distinct()
                .take(3)
                .toList()
        } catch (error: Throwable) {
            if (error is CancellationException) throw error
            emptyList()
        }
    }

    fun sendMessage() = sendMessage(retryPreviousTurn = false)

    internal fun canQueueMessage(): Boolean {
        val state = _state.value
        val sid = state.currentSessionId ?: return false
        return state.route is AppRoute.Chat && state.isStreaming && !state.contextBusy && streamJobs[sid]?.isActive == true
    }

    fun queueMessage(insert: Boolean) {
        val state = _state.value
        val sid = state.currentSessionId ?: return
        if (!canQueueMessage() || state.draft.isBlank() || state.pendingImages.isNotEmpty() || state.pendingFiles.isNotEmpty()) return
        val phone = (state.route as? AppRoute.Chat)?.surface == ChatSurface.Cloud
        if (phone && parseMobileSlashRequest(state.draft)?.command != null) return
        if (insert && (!phone || state.streamingStatus == "tool:generate_image")) return
        val item = QueuedInput(newMessageId(), state.draft, insert)
        activeQueueIds.add(item.id)
        // Explicitly queued messages go before paused drafts from a previous run.
        val (active, paused) = state.queuedInputs.partition { it.id in activeQueueIds }
        val queue = (active + item).sortedByDescending { it.insert } + paused
        updateVisibleSession(sid) { it.copy(queuedInputs = queue, draft = "") }
        persistCurrentDraft()
    }

    fun removeQueuedInput(id: String) {
        val sid = _state.value.currentSessionId ?: return
        if (sid in pendingSendReservations) return
        consumeQueuedInputs(sid, setOf(id))
    }

    private fun consumeQueuedInputs(sid: String, ids: Set<String>) {
        activeQueueIds.removeAll(ids)
        if (_state.value.currentSessionId == sid) {
            updateVisibleSession(sid) { it.copy(queuedInputs = it.queuedInputs.filterNot { item -> item.id in ids }) }
            persistCurrentDraft()
        } else {
            val draft = composerDrafts[sid] ?: return
            val updated = draft.copy(queue = draft.queue.filterNot { it.id in ids })
            composerDrafts[sid] = updated
            saveComposerDraft(sid, updated)
        }
    }

    fun resumeQueuedInputs() {
        val sid = _state.value.currentSessionId ?: return
        if (isSessionBusy(sid) || sid in pendingSendReservations) return
        _state.value.queuedInputs.mapTo(activeQueueIds) { it.id }
        advanceQueue(sid, true)
    }

    private fun advanceQueue(sid: String, completed: Boolean) {
        val state = _state.value
        if (state.currentSessionId != sid) return
        val next = state.queuedInputs.firstOrNull()
        if (!completed || state.route !is AppRoute.Chat || next == null || next.id !in activeQueueIds ||
            state.pendingQuestion != null || state.contextBusy || state.desktopHistoryLoading) {
            activeQueueIds.clear()
            return
        }
        // Disarm before preflight. A failed login, route check or connection must not let a
        // later, unrelated turn restart the queue.
        val following = activeQueueIds - next.id
        activeQueueIds.clear()
        sendMessage(retryPreviousTurn = false, queued = next, following = following)
    }

    /**
     * Executes the mobile drawing command locally through the selected image route.
     * It deliberately bypasses the conversation model, while using the same durable
     * message and image-file boundaries as a normal mobile turn.
     */
    private fun sendDirectImage(request: MobileSlashRequest, stateAtSend: AppUiState) {
        val route = stateAtSend.route as? AppRoute.Chat ?: return
        if (route.surface != ChatSurface.Cloud) return
        if (stateAtSend.imageSelectionRemoved != null) {
            setImagePickerOpen(true)
            return
        }
        val prompt = request.prompt.trim()
        if (prompt.isBlank()) {
            _state.update { current ->
                if (current.route == route) current.copy(chatError = UiError(Str.toolImageFailed, "请在 /image 后输入绘图描述。", UiErrorAction.None)) else current
            }
            return
        }
        val imageGroup = stateAtSend.activeImageGroup
        val imageModel = stateAtSend.activeImageModel
        if (imageGroup == null || imageModel.isNullOrBlank()) {
            _state.update { current ->
                if (current.route == route) current.copy(chatError = UiError(Str.toolImageFailed, "请先在绘图设置中选择画图分组和模型。", UiErrorAction.None)) else current
            }
            return
        }
        if (container.tokenStore.accessToken.isNullOrBlank()) {
            openLogin()
            return
        }
        if (container.networkAvailability.value == NetworkAvailability.Unavailable) {
            _state.update { current ->
                if (current.route == route) current.copy(chatError = UiError(Str.toolImageFailed, "网络已断开，绘图请求尚未发送。", UiErrorAction.None)) else current
            }
            return
        }
        val activeSessionId = stateAtSend.currentSessionId
        if (activeSessionId?.let(::isSessionBusy) == true) return
        val reservation = activeSessionId ?: NEW_SESSION_SEND_RESERVATION
        if (NEW_SESSION_SEND_RESERVATION in pendingSendReservations || !pendingSendReservations.add(reservation)) return
        val requestClient = container.client
        val pendingImages = stateAtSend.pendingImages
        val revision = authRevision
        viewModelScope.launch(org.agent567.android.app.RequestClientContext(requestClient)) {
            var sessionId: String? = activeSessionId
            var assistantId: String? = null
            var preparing = true
            var completed = false
            try {
                if (_state.value.route != route || _state.value.currentSessionId != activeSessionId) return@launch
                if (sessionId == null) {
                    val session = saveBeforeSending(null, route, revision) {
                        container.sessionStore.createSession(
                            title = prompt.take(80),
                            modelId = imageModel,
                            modelName = imageModel,
                            origin = ConversationOrigin.Cloud,
                            workspaceProjectId = stateAtSend.workspaceProjectId,
                        )
                    } ?: return@launch
                    sessionId = session.id
                    if (!attachFirstTurn(stateAtSend, session.id, revision)) return@launch
                }
                val sid = requireNotNull(sessionId)
                val userMessage = LocalMessage(
                    id = newMessageId(),
                    sessionId = sid,
                    role = ChatRole.User,
                    content = prompt,
                    status = MessageStatus.Complete,
                    createdAtEpochMs = nowEpochMs(),
                    images = pendingImages,
                )
                val turnId = newMessageId()
                val assistantMessage = LocalMessage(
                    id = turnId,
                    sessionId = sid,
                    role = ChatRole.Assistant,
                    content = Str.toolImageGenerating,
                    status = MessageStatus.Streaming,
                    createdAtEpochMs = nowEpochMs() + 1,
                    toolEvents = listOf(
                        ToolTrace(
                            phase = "call",
                            toolCallId = turnId,
                            toolName = "generate_image",
                            arguments = prompt,
                            phaseLabel = Str.toolImageGenerating,
                        ),
                    ),
                )
                val savedUser = saveBeforeSending(sid, route, revision) {
                    container.sessionStore.appendTurn(userMessage, assistantMessage)
                } ?: return@launch
                assistantId = turnId
                clearSentEntryDraft(sid)
                val consumeDraft = matchesSentDraft(sid, stateAtSend)
                if (consumeDraft) saveComposerDraft(sid, SessionDraft())
                streamJobs[sid] = requireNotNull(currentCoroutineContext()[Job])
                pendingSendReservations.remove(reservation)
                preparing = false
                updateRunningSessions()
                updateVisibleSession(sid) {
                    it.copy(
                        draft = if (consumeDraft) "" else it.draft,
                        pendingImages = if (consumeDraft) emptyList() else it.pendingImages,
                        pendingFiles = if (consumeDraft) emptyList() else it.pendingFiles,
                        isStreaming = true,
                        streamingStatus = "tool:generate_image",
                        chatError = null,
                    )
                }
                taskNotifications.started(sid, turnId)
                val references = loadImageBase64WithinBudget(savedUser.images)
                val result = requestClient.models.generateImage(
                    prompt = prompt,
                    model = imageModel,
                    groupName = imageGroup,
                    referenceImages = references,
                )
                val image = org.agent567.android.core.api.resolveGeneratedImage(result) { url ->
                    requestClient.models.downloadImageBytesDirect(url)
                } ?: throw org.agent567.android.core.error.ImagePayloadException(
                    if (result.url.isNullOrBlank() && result.b64Json.isNullOrBlank()) org.agent567.android.core.error.ImagePayloadProblem.Missing
                    else org.agent567.android.core.error.ImagePayloadProblem.Invalid,
                    Str.toolImageMissing,
                )
                val generated = MessageImage(
                    id = "gen-${newMessageId()}",
                    mimeType = image.mimeType,
                    fileName = "generated.${image.extension}",
                    base64Data = image.base64,
                )
                val persistedGenerated = container.sessionStore.persistMessageImages(listOf(generated))
                val completion = if (references.isEmpty()) Str.toolImageComplete else Str.toolImageEditComplete
                val description = result.textContent?.trim()?.takeIf { it.isNotBlank() && !it.equals("null", ignoreCase = true) }
                val assistantComplete = assistantMessage.copy(
                    content = completion + (description?.let { "\n\n$it" } ?: ""),
                    status = MessageStatus.Complete,
                    images = persistedGenerated,
                    processingDurationMs = elapsedSince(assistantMessage.createdAtEpochMs),
                    toolEvents = listOf(
                        ToolTrace(
                            phase = "completed",
                            toolCallId = turnId,
                            toolName = "generate_image",
                            arguments = prompt,
                            result = completion,
                            phaseLabel = completion,
                        ),
                    ),
                )
                container.sessionStore.finishStreamingMessage(assistantComplete)
                completed = true
                taskNotifications.finished(sid, imageGenerated = true)
            } catch (error: Throwable) {
                if (error is CancellationException && !error.isChatNetworkLoss()) throw error
                val sid = sessionId
                if (sid != null && assistantId != null) withContext(NonCancellable) {
                    val existing = container.sessionStore.getMessages(sid).lastOrNull { it.id == assistantId }
                    if (existing != null) {
                        container.sessionStore.finishStreamingMessage(
                            existing.copy(status = MessageStatus.Error, errorMessage = error.message ?: Str.toolImageFailed, processingDurationMs = elapsedSince(existing.createdAtEpochMs)),
                        )
                    }
                    taskNotifications.interrupted(sid)
                    updateVisibleSession(sid) { current ->
                        current.copy(chatError = UiError(Str.toolImageFailed, error.message ?: Str.toolImageFailed, UiErrorAction.None))
                    }
                } else {
                    _state.update { current ->
                        if (current.route == route) current.copy(chatError = UiError(Str.toolImageFailed, error.message ?: Str.toolImageFailed, UiErrorAction.None)) else current
                    }
                }
            } finally {
                if (preparing) pendingSendReservations.remove(reservation)
                sessionId?.let { sid ->
                    if (streamJobs[sid] === currentCoroutineContext()[Job]) {
                        streamJobs.remove(sid)
                        updateRunningSessions()
                        taskNotifications.stopped(sid)
                        updateVisibleSession(sid) { it.copy(isStreaming = false, streamingStatus = null) }
                        advanceQueue(sid, completed)
                    }
                }
            }
        }
    }

    fun continueLastResponse(assistantId: String) {
        sendMessage(retryPreviousTurn = false, continuationId = assistantId)
    }

    private fun sendMessage(
        retryPreviousTurn: Boolean,
        continuationId: String? = null,
        queued: QueuedInput? = null,
        following: Set<String> = emptySet(),
    ) {
        val stateAtSend = _state.value
        if (!stateAtSend.mainAccessGranted || stateAtSend.reasoningSaving) return
        if (stateAtSend.pendingQuestion?.sessionId == stateAtSend.currentSessionId && stateAtSend.pendingQuestion != null) return
        val continuing = continuationId != null
        if (queued != null && stateAtSend.queuedInputs.firstOrNull() != queued) return
        if (continuing && (stateAtSend.currentSessionId == null || (stateAtSend.route as? AppRoute.Chat)?.surface != ChatSurface.Cloud)) return
        if (queued == null && !continuing && !retryPreviousTurn && (stateAtSend.route as? AppRoute.Chat)?.surface == ChatSurface.Cloud) {
            val slash = parseMobileSlashRequest(stateAtSend.draft)
            if (slash?.command?.id == "image") {
                if (stateAtSend.pendingFiles.isNotEmpty()) {
                    _state.update { it.copy(chatError = UiError(Str.drawingFilesTitle, Str.drawingFilesHint)) }
                    return
                }
                sendDirectImage(slash, stateAtSend)
                return
            }
        }
        if ((stateAtSend.route as? AppRoute.Chat)?.surface == ChatSurface.Cloud) {
            if (stateAtSend.active567Group == null || isImageOnlyGroup(stateAtSend.active567Group)) { openModelGroups(); return }
            if (stateAtSend.chatSelectionRemoved != null) { setModelPicker(true); return }
            if (stateAtSend.imageGenEnabled && stateAtSend.imageSelectionRemoved != null) { setImagePickerOpen(true); return }
        }
        val requestClient = container.client
        val requestRouter = container.conversationRouterFor(requestClient)
        val abilityOwner = mobileAbilities.accountKey()
        val abilityRevision = authRevision
        val documents = if (continuing || queued != null) emptyList() else stateAtSend.pendingFiles
        val text = queued?.text ?: if (continuing) CONTINUE_PROMPT else stateAtSend.draft
        val images = if (continuing || queued != null) emptyList() else stateAtSend.pendingImages
        val activeSessionId = stateAtSend.currentSessionId
        if ((text.isEmpty() && images.isEmpty() && documents.isEmpty()) || activeSessionId?.let {
                isSessionBusy(it) || it in retryPreparingSessions || it in contextOperations
            } == true
        ) return
        val sendReservation = activeSessionId ?: NEW_SESSION_SEND_RESERVATION
        if (NEW_SESSION_SEND_RESERVATION in pendingSendReservations || !pendingSendReservations.add(sendReservation)) return
        activeSessionId?.let { inputPredictionJobs.remove(it)?.cancel() }

        viewModelScope.launch(org.agent567.android.app.RequestClientContext(requestClient)) {
            val route = stateAtSend.route as? AppRoute.Chat ?: return@launch
            if (_state.value.route != route || _state.value.currentSessionId != activeSessionId) return@launch
            val isDesktop = route.surface == ChatSurface.Desktop ||
                activeSessionId?.let { container.sessionStore.getSession(it)?.origin == ConversationOrigin.Desktop } == true
            val sessionBeforeSend = activeSessionId?.let { container.sessionStore.getSession(it) }
            if (continuing && (isDesktop || sessionBeforeSend == null || sessionBeforeSend.pendingRemoteTurn != null)) return@launch
            val needsWorkspaceLoad = route.surface == ChatSurface.Cloud && (
                activeSessionId == null ||
                    sessionBeforeSend == null ||
                    !sessionBeforeSend.workspaceBindingInitialized ||
                    sessionBeforeSend.workspaceProjectId != null
                )
            val workspaceReady = if (!isDesktop && needsWorkspaceLoad) ensureWorkspaceLoaded() else _state.value.workspaceLoaded
            if (_state.value.route != route || _state.value.currentSessionId != activeSessionId) return@launch
            if (!isDesktop && documents.sumOf { it.bytes.size.toLong() } > MAX_DIRECT_FILE_BYTES) {
                val error = UiError(Str.directFilesTooLarge, Str.directFilesLimit)
                if (activeSessionId == null) _state.update {
                    if (it.route == route && it.currentSessionId == null) it.copy(chatError = error) else it
                } else updateVisibleSession(activeSessionId) { it.copy(chatError = error) }
                return@launch
            }
            if (!isDesktop && container.tokenStore.accessToken.isNullOrBlank()) {
                openLogin()
                return@launch
            }
            val model = if (isDesktop) null else stateAtSend.selectedConversationModel()
                ?.let { requestClient.models.resolveContext(it, stateAtSend.active567Group) }
            if (!isDesktop && container.networkAvailability.value == NetworkAvailability.Unavailable) {
                val error = UiError("网络已断开", "网络恢复后再发送，草稿和附件已保留。")
                if (activeSessionId != null) updateVisibleSession(activeSessionId) { it.copy(chatError = error) }
                else _state.update { if (it.route == stateAtSend.route && it.currentSessionId == null) it.copy(chatError = error) else it }
                return@launch
            }
            var sessionId = activeSessionId
            if (sessionId == null) {
                val origin =
                    if (route.surface == ChatSurface.Desktop) {
                        ConversationOrigin.Desktop
                    } else {
                        ConversationOrigin.Cloud
                    }
                if (origin == ConversationOrigin.Cloud && model == null) {
                    showNoModelError()
                    return@launch
                }
                if (origin == ConversationOrigin.Desktop && route.deviceId == null) {
                    _state.update {
                        if (it.route != route || it.currentSessionId != null) it else it.copy(
                            chatError =
                                UiError(
                                    title = Str.desktopUnavailable,
                                    message = Str.desktopSessionMissingHint,
                                    action = UiErrorAction.None,
                                ),
                        )
                    }
                    return@launch
                }
                val session = saveBeforeSending(null, route, abilityRevision) {
                    container.sessionStore.createSession(
                        modelId = model?.id,
                        modelName = model?.name,
                        origin = origin,
                        remoteDeviceId = route.deviceId,
                        workspaceProjectId = stateAtSend.workspaceProjectId.takeIf { origin == ConversationOrigin.Cloud },
                    )
                } ?: return@launch
                sessionId = session.id
                if (!attachFirstTurn(stateAtSend, sessionId, abilityRevision)) return@launch
            }

            val sid = sessionId
            var session = container.sessionStore.getSession(sid) ?: return@launch
            if (session.pendingRemoteTurn != null) return@launch
            if (session.origin == ConversationOrigin.Cloud && !session.workspaceBindingInitialized && workspaceReady) {
                val projectId = session.workspaceProjectId
                    ?.takeIf { candidate -> container.localWorkspace.projects.value.any { it.id == candidate } }
                container.sessionStore.bindWorkspaceProject(sid, projectId)
                session = container.sessionStore.getSession(sid) ?: return@launch
            }
            if (session.origin == ConversationOrigin.Desktop &&
                (session.remoteSessionId == null || desktopSessionModelJobs.containsKey(sid))
            ) {
                try {
                    ensureDesktopSessionModels(sid)
                    session = container.sessionStore.getSession(sid) ?: return@launch
                } catch (error: Throwable) {
                    setSessionError(sid, error, desktopOnly = true)
                    return@launch
                }
            }
            if (session.origin == ConversationOrigin.Desktop) {
                val current = _state.value
                if (current.currentSessionId != sid) return@launch
                val key = current.desktopSelectedModelId ?: session.modelId
                if (current.desktopModelUnavailable || (key != null &&
                    (isImageOnlyGroup(key.substringBefore('/')) || !groupModelKind(key.substringAfter('/')).supportsChat))) {
                    setSessionError(sid, RemoteConversationException("请先切换可用的电脑对话模型，再发送。"))
                    setModelPicker(true)
                    return@launch
                }
            }
            if (session.origin == ConversationOrigin.Cloud && model == null) {
                showNoModelError()
                return@launch
            }
            suspend fun continuationIsCurrent(): Boolean {
                if (continuationId == null) return true
                val latest = container.sessionStore.getSession(sid) ?: return false
                val messages = container.sessionStore.getMessages(sid)
                if (_state.value.route != route || _state.value.currentSessionId != sid || latest.pendingRemoteTurn != null) return false
                if (latest.workspaceProjectId != stateAtSend.workspaceProjectId || latest.context != session.context ||
                    !mobileContext.canContinue(messages, latest.context, continuationId)
                ) {
                    updateVisibleSession(sid) { it.copy(chatError = UiError("无法继续", "项目、会话或上下文已更改，请核对后再发送。")) }
                    return false
                }
                return true
            }
            if (!continuationIsCurrent()) return@launch
            val modelWindow = model?.contextWindow?.takeIf { it > 0 }
            val attachmentReader = if (!isDesktop && model?.tools != false) ChatAttachmentReader(modelWindow) else null
            val preferOfficeOriginal = model?.officeInput
            val attachments = try {
                prepareAttachments(
                    documents, direct = !isDesktop, reader = attachmentReader, preferOfficeOriginal = preferOfficeOriginal,
                )
            } catch (_: org.agent567.android.domain.chat.UnsupportedOfficeDocument) {
                updateVisibleSession(sid) {
                    it.copy(chatError = UiError(Str.officeReadFailed, Str.officeChooseModel, UiErrorAction.None))
                }
                return@launch
            }
            if (authRevision != abilityRevision || _state.value.currentSessionId != sid) return@launch
            if (session.origin == ConversationOrigin.Cloud && session.context.autoCompactionEnabled && model != null && modelWindow != null) {
                val resumed = if (continuing) container.sessionStore.getMessages(sid).lastOrNull() else null
                val extraContext = resumed?.continuationContext()?.let {
                    val alreadyCounted = if (resumed.status == MessageStatus.Aborted) MobileContextManager.estimateText(resumed.conversationText) else 0L
                    MobileContextManager.estimateText(it.conversationText) - alreadyCounted
                } ?: 0L
                val newInputTokens = MobileContextManager.estimateText(text) + images.size * 2048L +
                    attachments.files.sumOf { it.textTokens } + 32L + extraContext
                val outputReserve = minOf(model.maxTokens ?: maxOf(1024L, modelWindow / 5), modelWindow / 4).coerceAtLeast(128L)
                val inputBudget = (modelWindow - outputReserve).coerceAtLeast(1L)
                try {
                    if (newInputTokens >= inputBudget) throw MobileContextException("本次输入已接近设置的上下文容量，请减少内容、附件或核对模型容量；草稿已保留。")
                    val messages = container.sessionStore.getMessages(sid)
                    val snapshot = withContext(Dispatchers.Default) { mobileContext.snapshot(session, messages, modelWindow) }
                    if ((snapshot.tokens ?: 0L) + newInputTokens >= minOf(modelWindow * 8 / 10, inputBudget)) {
                        contextOperations[sid] = requireNotNull(currentCoroutineContext()[Job])
                        updateVisibleSession(sid) { it.copy(contextBusy = true, streamingStatus = "compacting") }
                        mobileContext.compact(sid, model.id, modelWindow, stateAtSend.active567Group, newInputTokens)
                        session = container.sessionStore.getSession(sid) ?: return@launch
                        val compacted = withContext(Dispatchers.Default) { mobileContext.snapshot(session, container.sessionStore.getMessages(sid), modelWindow) }
                        if ((compacted.tokens ?: 0L) + newInputTokens >= inputBudget) throw MobileContextException("压缩后仍超出设置的上下文预算。请减少本次输入，核对容量或开始新上下文；聊天记录和草稿已保留。")
                    }
                } catch (error: Throwable) {
                    if (error is CancellationException && !error.isChatNetworkLoss()) throw error
                    withContext(NonCancellable) {
                        val cause = if (error.isChatNetworkLoss()) ChatNetworkLostException() else error
                        updateVisibleSession(sid) { it.copy(chatError = UiError(Str.contextManage, contextOperationError(cause))) }
                    }
                    return@launch
                } finally {
                    if (contextOperations[sid] === currentCoroutineContext()[Job]) contextOperations.remove(sid)
                    updateVisibleSession(sid) { it.copy(contextBusy = false, streamingStatus = null) }
                }
            }
            val outgoing =
                LocalMessage(
                    id = queued?.id ?: newMessageId(),
                    sessionId = sid,
                    role = ChatRole.User,
                    content = text,
                    status = MessageStatus.Complete,
                    createdAtEpochMs = nowEpochMs(),
                    images = images,
                    continuesAssistantId = continuationId,
                    files = attachments.files,
                )
            val isFirstUserMessage = !retryPreviousTurn && container.sessionStore.getMessages(sid).none { it.role == ChatRole.User }
            val titleModelId = model?.id ?: session.modelId
            val titleGroupName = stateAtSend.active567Group
            val titlePrompt = text.take(1200).ifBlank {
                when {
                    images.isNotEmpty() -> "用户发送了图片"
                    documents.isNotEmpty() -> "用户发送了文件：${documents.take(3).joinToString { it.fileName }}"
                    else -> ""
                }
            }
            val assistantId = newMessageId()
            val pendingTurnId = if (session.origin == ConversationOrigin.Desktop) newRemoteTurnId() else null
            val assistantMsg =
                LocalMessage(
                    id = assistantId,
                    sessionId = sid,
                    role = ChatRole.Assistant,
                    content = "",
                    status = MessageStatus.Streaming,
                    createdAtEpochMs = nowEpochMs() + 1,
                )
            if (!continuationIsCurrent()) return@launch
            if (queued != null) {
                val committed = container.sessionStore.getMessages(sid).any { it.id == queued.id || queued.id in it.insertedInputIds }
                if (authRevision != abilityRevision || _state.value.currentSessionId != sid ||
                    _state.value.queuedInputs.firstOrNull() != queued || _state.value.route != route) return@launch
                if (committed) {
                    consumeQueuedInputs(sid, setOf(queued.id))
                    return@launch
                }
            }
            val userMsg = saveBeforeSending(sid, route, abilityRevision) {
                container.sessionStore.appendTurn(outgoing, assistantMsg)
            } ?: return@launch
            clearSentEntryDraft(sid)
            if (queued != null && authRevision == abilityRevision) consumeQueuedInputs(sid, setOf(queued.id))
            if (pendingTurnId != null) {
                container.sessionStore.updateSession(
                    session.copy(
                        pendingRemoteTurn = PendingRemoteTurn(
                            turnId = pendingTurnId,
                            deviceId = requireNotNull(session.remoteDeviceId),
                            remoteSessionId = session.remoteSessionId,
                            assistantMessageId = assistantId,
                            createdAtEpochMs = assistantMsg.createdAtEpochMs,
                        ),
                    ),
                )
            }
            val consumeDraft = queued == null && !continuing && matchesSentDraft(sid, stateAtSend)
            if (consumeDraft) saveComposerDraft(sid, org.agent567.android.domain.session.SessionDraft())
            inputPredictionsBySession.remove(sid)
            inputPredictionLoadingSessions.remove(sid)
            streamStatuses[sid] = "waiting_response"
            updateVisibleSession(sid) {
                it.copy(
                    draft = if (consumeDraft) "" else it.draft,
                    pendingImages = if (consumeDraft) emptyList() else it.pendingImages,
                    pendingFiles = if (consumeDraft) emptyList() else it.pendingFiles,
                    isStreaming = true,
                    streamingStatus = "waiting_response",
                    inputPredictions = emptyList(),
                    inputPredictionLoading = false,
                    chatError = null,
                )
            }

            val context = container.sessionStore.getSession(sid)?.context ?: session.context
            answeredQuestionRequests.removeAll { it.first == sid }

            val streamJob = viewModelScope.launch(start = CoroutineStart.LAZY) {
                    taskNotifications.started(sid, assistantId)
                    val assembledBuilder = StringBuilder()
                    var thinking = ""
                    var toolEvents = emptyList<ToolTrace>()
                    fun toolPosition(id: String): Int? {
                        val existing = toolEvents.find { it.toolCallId == id }
                        if (existing != null) return existing.textOffset
                        return org.agent567.android.core.model.withoutInlineImageData(assembledBuilder.toString()).length
                    }
                    var assistantSources = assistantMsg.sources
                    var assistantImages = assistantMsg.images
                    var usage: TokenUsage? = null
                    var contextPercent: Int? = null
                    var pendingQuestion: PendingQuestion? = null
                    var hasPublishedDelta = false
                    var responseTruncated = false
                    var generationError: String? = null
                    var pauseReason: String? = null
                    var recoveryNeedsHistory = false
                    var historyRequired = false
                    var remoteSessionSynced = session.remoteSessionId != null
                    var latestReplayState: AssistantReplayState? = null
                    val handledLocalImageToolIds = mutableSetOf<String>()
                    val localToolResults = linkedMapOf<String, ChatStreamEvent.Tool>()
                    val persistedLocalToolCallIds = mutableSetOf<String>()

                    var terminalPublished = false
                    var queueCanAdvance = false
                    var supplementedPrompt = userMsg

                    fun makeSnapshot(status: MessageStatus = MessageStatus.Streaming): LocalMessage {
                        val contentStr = assembledBuilder.toString()
                        val finalStatus = if (generationError != null) MessageStatus.Error else status
                        val persistedReplayState = if (finalStatus == MessageStatus.Complete) {
                            latestReplayState?.let { state ->
                                val remainingToolCalls = if (handledLocalImageToolIds.isEmpty()) {
                                    state.toolCalls
                                } else {
                                    state.toolCalls.filterNot { call ->
                                        call.id.substringBefore('|') in handledLocalImageToolIds
                                    }
                                }
                                state.copy(toolCalls = remainingToolCalls).takeIf {
                                    it.reasoningItems.isNotEmpty() || it.toolCalls.isNotEmpty() || it.signedReasoningReset
                                }
                            }
                        } else null
                        return assistantMsg.copy(
                            content = contentStr,
                            status = finalStatus,
                            errorMessage = generationError ?: pauseReason,
                            processingDurationMs = if (status == MessageStatus.Streaming) null else elapsedSince(assistantMsg.createdAtEpochMs),
                            images = assistantImages,
                            sources = assistantSources,
                            toolEvents = toolEvents,
                            thinking = thinking,
                            usage = usage,
                            contextPercent = contextPercent,
                            pendingQuestion = pendingQuestion.forMessage(),
                            replayState = persistedReplayState,
                            awaitingDesktopHistory = historyRequired,
                        )
                    }

                    suspend fun collectAssistant(history: List<ChatMessage>) = coroutineScope {
                        val ui = ConflatedStreamPublisher(this, STREAMING_UI_THROTTLE_MS) {
                            container.sessionStore.updateInMemoryStreamingMessage(makeSnapshot())
                        }
                        val disk = ConflatedStreamPublisher(this, STREAMING_DISK_CHECKPOINT_MS) {
                            container.sessionStore.checkpointStreamingMessage(makeSnapshot())
                        }
                        suspend fun flushAllImmediate(status: MessageStatus = MessageStatus.Streaming) {
                            ui.stop()
                            disk.stop()
                            val snapshot = makeSnapshot(status)
                            if (snapshot.status == MessageStatus.Streaming) {
                                container.sessionStore.updateInMemoryStreamingMessage(snapshot)
                                container.sessionStore.checkpointStreamingMessage(snapshot)
                                reconcileQuestionWrite(snapshot.pendingQuestion)
                            } else {
                                container.sessionStore.finishStreamingMessage(snapshot)
                                if (snapshot.status == MessageStatus.Complete) {
                                    snapshot.replayState?.toolCalls.orEmpty().forEachIndexed { index, call ->
                                        val callId = call.id.substringBefore('|')
                                        val event = localToolResults[callId] ?: return@forEachIndexed
                                        if (!persistedLocalToolCallIds.add(callId)) return@forEachIndexed
                                        container.sessionStore.upsertMessage(
                                            LocalMessage(
                                                id = "tool-$callId",
                                                sessionId = sid,
                                                role = ChatRole.Tool,
                                                content = event.result.orEmpty(),
                                                status = MessageStatus.Complete,
                                                createdAtEpochMs = assistantMsg.createdAtEpochMs + index + 1,
                                                toolCallId = call.id,
                                            ),
                                        )
                                    }
                                }
                                queueCanAdvance = snapshot.status == MessageStatus.Complete && !historyRequired
                                terminalPublished = true
                            }
                        }
                        val localToolExecutor = if (session.origin == ConversationOrigin.Cloud) {
                            val workspace = LocalWorkspaceToolExecutor(
                                repository = container.localWorkspace,
                                projectId = session.workspaceProjectId
                                    ?.takeIf { workspaceReady }
                                    ?.takeIf { projectId -> container.localWorkspace.projects.value.any { it.id == projectId } },
                                allowWrites = stateAtSend.workspaceAiWriteEnabled,
                                allowExecution = stateAtSend.workspaceAiExecuteEnabled,
                                termuxBridge = container.termuxBridge,
                                externalRootUri = stateAtSend.workspaceExternalRootUri,
                                allowWritesProvider = { container.preferences.workspaceAiWriteEnabled.value },
                                allowExecutionProvider = { container.preferences.workspaceAiExecuteEnabled.value },
                                externalRootUriProvider = { container.localWorkspace.externalRootUri.value },
                                webSearch = if (stateAtSend.workspaceWebSearchEnabled) container::webSearch else null,
                                webSearchEnabledProvider = { container.preferences.workspaceWebSearchEnabled.value },
                                projectIdProvider = { container.sessionStore.getSession(sid)?.workspaceProjectId },
                                installSourceProvider = { container.preferences.termuxInstallSource.value },
                                confirmInstall = { packageName -> confirmTermuxInstall(sid, packageName, this) },
                                installations = termuxInstallations,
                            )
                            MobileAbilityTools(
                                workspace, mobileAbilities, abilityOwner,
                                isCurrent = {
                                    authRevision == abilityRevision && _state.value.currentSessionId == sid &&
                                        _state.value.route is AppRoute.Chat
                                },
                                confirm = { confirmAbility(sid, it) },
                                attachments = attachmentReader,
                                steering = {
                                    withContext(Dispatchers.Main.immediate) {
                                        if (_state.value.currentSessionId != sid || authRevision != abilityRevision ||
                                            _state.value.route !is AppRoute.Chat) return@withContext emptyList()
                                        val additions = _state.value.queuedInputs.takeWhile { it.insert && it.id in activeQueueIds }
                                        if (additions.isEmpty()) return@withContext emptyList()
                                        val ids = additions.mapTo(mutableSetOf()) { it.id }
                                        val amended = supplementedPrompt.copy(
                                            content = supplementedPrompt.content + additions.joinToString("") { "\n\n补充：${it.text}" },
                                            insertedInputIds = supplementedPrompt.insertedInputIds + ids,
                                        )
                                        container.sessionStore.upsertMessage(amended)
                                        currentCoroutineContext().ensureActive()
                                        if (authRevision != abilityRevision) throw CancellationException("Account changed")
                                        supplementedPrompt = amended
                                        consumeQueuedInputs(sid, ids)
                                        additions.map { it.text }
                                    }
                                },
                            )
                        } else null
                        requestRouter
                            .stream(
                                session = session,
                                selectedModelId = model?.id,
                                messages = history,
                                groupName = stateAtSend.active567Group,
                                imageGenModel = if (stateAtSend.imageGenEnabled && stateAtSend.activeImageGroup != null) stateAtSend.activeImageModel else null,
                                retryPreviousTurn = retryPreviousTurn,
                                remoteTurnId = pendingTurnId,
                                desktopPromptText = buildString {
                                    append(text)
                                    documents.filter { it.readScope.isNotBlank() }.forEach { document -> append("\n\n[Attachment reading scope requested by user] ").append(document.fileName).append(": ").append(document.readScope) }
                                },
                                desktopFiles = if (!isDesktop) emptyList() else documents.map { document ->
                                    RemotePromptFileAttachment(
                                        fileName = document.fileName,
                                        mimeType = document.mimeType,
                                        bytes = document.bytes,
                                    )
                                },
                                toolExecutor = localToolExecutor,
                            )
                            .collect { event ->
                                if (terminalPublished) return@collect
                                val inputRevision = questionRevision
                                if (session.origin == ConversationOrigin.Desktop && !remoteSessionSynced) {
                                    val recoveredRemoteId = (event as? ChatStreamEvent.Snapshot)?.remoteSessionId
                                    remoteSessionSynced = syncResolvedRemoteSessionMetadata(sid, pendingTurnId, fetchTitle = false, recoveredRemoteId = recoveredRemoteId) != null
                                }
                                when (event) {
                                    is ChatStreamEvent.Snapshot -> {
                                        historyRequired = event.historyRequired
                                        recoveryNeedsHistory = event.truncated || historyRequired
                                        if (historyRequired) {
                                            if (assembledBuilder.endsWith(RECOVERY_TRUNCATION_NOTICE)) {
                                                assembledBuilder.setLength(assembledBuilder.length - RECOVERY_TRUNCATION_NOTICE.length)
                                            }
                                            return@collect
                                        }
                                        assistantSources = event.sources
                                        thinking = event.thinking ?: thinking
                                        assembledBuilder.clear()
                                        assembledBuilder.append(event.text.take(MAX_ASSISTANT_MESSAGE_CHARS))
                                        if (event.truncated) assembledBuilder.append(RECOVERY_TRUNCATION_NOTICE)
                                        hasPublishedDelta = assembledBuilder.isNotEmpty()
                                        toolEvents = event.tools.map { tool ->
                                            ToolTrace(tool.phase, tool.toolCallId, tool.toolName, tool.detail?.boundedForStorage(), tool.durationMs, tool.arguments?.boundedForStorage(), tool.result?.boundedForStorage(), tool.phaseLabel,
                                                textOffset = toolEvents.firstOrNull { it.toolCallId == tool.toolCallId }?.textOffset)
                                        }
                                        pendingQuestion = receiveSnapshotQuestion(sid, event, inputRevision, pendingQuestion)
                                        event.usage?.let { usage = it.usage; contextPercent = it.contextPercent }
                                        flushAllImmediate(MessageStatus.Streaming)
                                        // Fetch once the recovered turn stops changing this message.
                                        // Polling a running snapshot must not overwrite downloaded images.
                                        if (event.state in setOf("completed", "error", "aborted")) {
                                            event.tools.flatMap { it.images }.takeIf { it.isNotEmpty() }?.let { refs ->
                                                fetchDesktopGeneratedImages(sid, assistantId, session.remoteSessionId ?: container.conversationRouter.resolvedRemoteSessionId(sid), refs)
                                            }
                                        }
                                        setStreamStatus(sid, if (event.state == "running") { if (hasPublishedDelta) "running" else "waiting_response" } else event.state)
                                        updateVisibleSession(sid) { it.copy(chatError = null) }
                                    }
                                    is ChatStreamEvent.Delta -> {
                                        if (event.sources.isNotEmpty()) assistantSources = org.agent567.android.core.model.normalizeChatSources(assistantSources + event.sources)
                                        setStreamStatus(sid, "running")
                                        val remaining = MAX_ASSISTANT_MESSAGE_CHARS - assembledBuilder.length
                                        if (remaining > 0) {
                                            assembledBuilder.append(event.text.take(remaining))
                                        }
                                        if (event.text.length > remaining && !responseTruncated) {
                                            assembledBuilder.append("\n\n[回复过长，后续内容已省略]")
                                            responseTruncated = true
                                        }
                                        if (!hasPublishedDelta && event.text.isNotEmpty()) {
                                            hasPublishedDelta = true
                                            flushAllImmediate(MessageStatus.Streaming)
                                        } else {
                                            ui.request()
                                            disk.request()
                                        }
                                    }
                                    is ChatStreamEvent.Tool -> {
                                        // A response to a pending question may resume with a tool event.
                                        // The tool event is the durable boundary that clears the prompt.
                                        val isImageGen = event.toolName == "generate_image"
                                        if (observedQuestionId == null) clearTurnQuestion(sid, pendingQuestion?.requestId)
                                        pendingQuestion = null
                                        if (event.phase in setOf("call", "generating", "started", "updated", "phase", "arguments")) {
                                            val activity = toolActivityLabel(event.toolName, event.phaseLabel)
                                            setStreamStatus(
                                                sid,
                                                if (isImageGen && event.phase == "call") "tool:generate_image" else "tool:$activity",
                                            )
                                        } else if (streamStatuses[sid]?.startsWith("tool:") == true) {
                                            setStreamStatus(sid, "running")
                                        }
                                        if (
                                            event.images.isNotEmpty() &&
                                            event.phase in setOf("completed", "complete") &&
                                            session.origin == ConversationOrigin.Desktop
                                        ) {
                                            fetchDesktopGeneratedImages(
                                                localSessionId = sid,
                                                assistantMessageId = assistantId,
                                                remoteSessionId = session.remoteSessionId
                                                    ?: container.conversationRouter.resolvedRemoteSessionId(session.id),
                                                images = event.images,
                                            )
                                        }
                                        if (isImageGen && event.phase == "call" && session.origin == ConversationOrigin.Cloud) {
                                            handledLocalImageToolIds.add(event.toolCallId.substringBefore('|'))
                                            var promptArg = event.arguments.orEmpty()
                                            var isEdit = false
                                            try {
                                                val argsObj = org.agent567.android.core.net.Agent567Json.parseToJsonElement(event.arguments.orEmpty()) as? kotlinx.serialization.json.JsonObject
                                                promptArg = (argsObj?.get("prompt") as? kotlinx.serialization.json.JsonPrimitive)?.content ?: promptArg
                                                val actionStr = (argsObj?.get("action") as? kotlinx.serialization.json.JsonPrimitive)?.content
                                                isEdit = actionStr == "edit"
                                            } catch (_: Exception) {
                                            }

                                            // 自动溯源上下文历史图片：优先匹配用户本轮上传，支持单图修改与多图融合创作
                                            val allSessionMsgs = mobileContext.select(container.sessionStore.getMessages(sid), container.sessionStore.getSession(sid)?.context ?: context)
                                            val lastUserMsg = allSessionMsgs.filter { it.role == ChatRole.User }.lastOrNull()
                                            val userAttachedImages = lastUserMsg?.images.orEmpty()

                                            val refImages = if (userAttachedImages.isNotEmpty()) {
                                                // 用户本条消息直接附带了图片（例如上传2张图并要求融合），严格以用户本次上传的图片为准！
                                                loadImageBase64WithinBudget(userAttachedImages)
                                            } else {
                                                // 用户未在本次发送附带图片，从会话历史中追溯生成或上传的图片
                                                val historyImages = allSessionMsgs.flatMap { it.images }
                                                val editKeywords = listOf("改", "换", "修改", "替换", "参考", "融合", "结合", "加上", "去掉", "调成", "edit", "modify", "change", "replace", "fuse", "combine")
                                                val shouldAttachRef = isEdit || (historyImages.isNotEmpty() && editKeywords.any { promptArg.contains(it) })
                                                if (shouldAttachRef) {
                                                    loadImageBase64WithinBudget(historyImages.takeLast(3))
                                                } else {
                                                    emptyList()
                                                }
                                            }

                                            val displayLabel = if (refImages.size > 1) {
                                                "正在融合 ${refImages.size} 张参考图重绘..."
                                            } else if (refImages.isNotEmpty()) {
                                                "正在基于原图修改画面..."
                                            } else {
                                                "正在绘制画面..."
                                            }

                                            toolEvents = mergeToolTrace(
                                                toolEvents,
                                                ToolTrace(
                                                    phase = event.phase,
                                                    toolCallId = event.toolCallId,
                                                    toolName = event.toolName,
                                                    detail = event.detail,
                                                    durationMs = event.durationMs,
                                                    arguments = event.arguments,
                                                    result = event.result,
                                                    phaseLabel = displayLabel,
                                                    textOffset = toolPosition(event.toolCallId),
                                                ),
                                            )
                                            flushAllImmediate()

                                            val imgModel = stateAtSend.activeImageModel
                                            val imgGroup = stateAtSend.activeImageGroup
                                            try {
                                                require(stateAtSend.imageGenEnabled && imgGroup != null) { "请先启用绘图并选择画图分组" }
                                                requireNotNull(imgModel) { "当前分组没有可用的绘图模型" }
                                                val res = requestClient.models.generateImage(
                                                    prompt = promptArg,
                                                    model = imgModel,
                                                    groupName = imgGroup,
                                                    referenceImages = refImages,
                                                )
                                                val image = org.agent567.android.core.api.resolveGeneratedImage(res) { url ->
                                                    requestClient.models.downloadImageBytesDirect(url)
                                                } ?: throw org.agent567.android.core.error.ImagePayloadException(
                                                    if (res.url.isNullOrBlank() && res.b64Json.isNullOrBlank()) org.agent567.android.core.error.ImagePayloadProblem.Missing
                                                    else org.agent567.android.core.error.ImagePayloadProblem.Invalid,
                                                    Str.toolImageMissing,
                                                )
                                                val finalB64 = image.base64
                                                val cleanText = res.textContent?.trim()?.takeIf { it.isNotBlank() && !it.equals("null", ignoreCase = true) }
                                                val doneLabel = when {
                                                    refImages.size > 1 -> Str.toolImageFusionComplete
                                                    refImages.isNotEmpty() -> Str.toolImageEditComplete
                                                    else -> Str.toolImageComplete
                                                }
                                                val resultDesc = doneLabel
                                                val updatedTools = mergeToolTrace(
                                                    toolEvents,
                                                    ToolTrace(
                                                        phase = "completed",
                                                        toolCallId = event.toolCallId,
                                                        toolName = "generate_image",
                                                        detail = null,
                                                        arguments = promptArg,
                                                        result = resultDesc,
                                                        phaseLabel = doneLabel,
                                                    ),
                                                )
                                                toolEvents = updatedTools

                                                val newImages = run {
                                                    listOf(
                                                        MessageImage(
                                                            id = "gen-${newMessageId()}",
                                                            mimeType = image.mimeType,
                                                            fileName = "generated.${image.extension}",
                                                            base64Data = finalB64,
                                                        )
                                                    )
                                                }

                                                val descSuffix = if (cleanText != null) "\n\n" + cleanText else ""
                                                val currentContent = assembledBuilder.toString()
                                                val finalContent = if (currentContent.isBlank()) {
                                                    "$doneLabel$descSuffix"
                                                } else {
                                                    currentContent + descSuffix
                                                }

                                                assembledBuilder.clear()
                                                assembledBuilder.append(finalContent)
                                                assistantImages += container.sessionStore.persistMessageImages(newImages)
                                                flushAllImmediate()
                                            } catch (e: Throwable) {
                                                if (e is CancellationException) throw e
                                                org.agent567.android.core.error.recordChatFailure(org.agent567.android.core.error.ChatFailureStage.Image, e)
                                                val failMsg = e.message ?: Str.toolImageFailed
                                                generationError = failMsg
                                                val failTools = mergeToolTrace(
                                                    toolEvents,
                                                    ToolTrace(
                                                        phase = "error",
                                                        toolCallId = event.toolCallId,
                                                        toolName = "generate_image",
                                                        detail = null,
                                                        result = failMsg,
                                                        phaseLabel = Str.toolImageFailed,
                                                    ),
                                                )
                                                toolEvents = failTools
                                                pendingQuestion = null
                                                flushAllImmediate(MessageStatus.Error)
                                                taskNotifications.interrupted(sid)
                                                setStreamStatus(sid, null)
                                                updateVisibleSession(sid) {
                                                    it.copy(
                                                        chatError = UiError(
                                                            title = Str.toolImageFailed,
                                                            message = failMsg,
                                                            action = UiErrorAction.None,
                                                        )
                                                    )
                                                }
                                            }
                                        } else {
                                            if (shouldPersistMobileToolResult(event.toolName) && event.phase in setOf("completed", "complete")) {
                                                localToolResults[event.toolCallId.substringBefore('|')] = event
                                            }
                                            toolEvents = mergeToolTrace(
                                                toolEvents,
                                                ToolTrace(
                                                    phase = event.phase,
                                                    toolCallId = event.toolCallId,
                                                    toolName = event.toolName,
                                                    detail = event.detail?.take(1200),
                                                    durationMs = event.durationMs,
                                                    arguments = event.arguments?.take(1200),
                                                    result = event.result?.take(1200),
                                                    phaseLabel = event.phaseLabel?.take(160),
                                                    textOffset = toolPosition(event.toolCallId),
                                                ),
                                            )
                                            flushAllImmediate(MessageStatus.Streaming)
                                        }
                                    }
                                    is ChatStreamEvent.UserInputRequired -> {
                                        if ((sid to event.requestId) in answeredQuestionRequests) return@collect
                                        container.conversationRouter.resolvedRemoteSessionId(sid)?.let { remoteId ->
                                            val latest = container.sessionStore.getSession(sid) ?: return@collect
                                            if (latest.remoteSessionId != remoteId) container.sessionStore.updateSession(latest.copy(remoteSessionId = remoteId))
                                            watchDesktopQuestions(sid, remoteId)
                                        }
                                        pendingQuestion = receiveQuestion(sid, event, inputRevision, notify = true)
                                        flushAllImmediate()
                                    }
                                    is ChatStreamEvent.State -> {
                                        when (event.value) {
                                            "submitted" -> if (event.detailCode == "remote_session_id" && !event.detail.isNullOrBlank()) {
                                                container.sessionStore.getSession(sid)?.let { current ->
                                                    val pending = current.pendingRemoteTurn
                                                    container.sessionStore.updateSession(
                                                        current.copy(
                                                            remoteSessionId = event.detail,
                                                            pendingRemoteTurn = pending?.copy(remoteSessionId = event.detail),
                                                        ),
                                                    )
                                                    watchDesktopQuestions(sid, event.detail)
                                                }
                                            }
                                            "usage" -> {
                                                usage = event.usage
                                                contextPercent = event.contextPercent
                                                flushAllImmediate()
                                            }
                                            "error" -> {
                                                generationError = event.detail ?: "桌面执行失败"
                                                clearTurnQuestion(sid, pendingQuestion?.requestId)
                                                pendingQuestion = null
                                                flushAllImmediate(MessageStatus.Error)
                                                if (!historyRequired) clearPendingRemoteTurn(sid, pendingTurnId)
                                                taskNotifications.interrupted(sid)
                                                setStreamStatus(sid, null)
                                                updateVisibleDesktopSession(sid) {
                                                    it.copy(
                                                        chatError = UiError(
                                                            title = "桌面执行失败",
                                                            message = event.detail ?: "请在电脑端检查模型配置和运行日志后重试",
                                                        ),
                                                    )
                                                }
                                            }
                                            "thinking" -> {
                                                thinking = (thinking + event.detail.orEmpty()).take(32_000)
                                                setStreamStatus(sid, event.value)
                                                ui.request()
                                                disk.request()
                                            }
                                            "reconnecting", "waiting_response" -> setStreamStatus(sid, event.value)
                                            "running" -> setStreamStatus(sid, if (hasPublishedDelta) "running" else "waiting_response")
                                            "retrying", "compacting", "preparing", "background" -> setStreamStatus(sid, event.value)
                                            "aborted" -> {
                                                if (session.origin == ConversationOrigin.Cloud && event.detailCode == "local_tool_round_limit") {
                                                    pauseReason = event.detail
                                                }
                                                taskNotifications.interrupted(sid)
                                                clearTurnQuestion(sid, pendingQuestion?.requestId)
                                                pendingQuestion = null
                                                flushAllImmediate(MessageStatus.Aborted)
                                                if (!historyRequired) clearPendingRemoteTurn(sid, pendingTurnId)
                                                setStreamStatus(sid, null)
                                            }
                                            "completed" -> setStreamStatus(sid, null)
                                        }
                                    }
                                    is ChatStreamEvent.Finished -> {
                                        if (session.origin == ConversationOrigin.Cloud && event.finishReason == "length" && assembledBuilder.isNotBlank()) {
                                            pauseReason = "本次回复达到模型输出长度上限，可以继续。"
                                        }
                                        event.usage?.let {
                                            usage = it
                                            flushAllImmediate()
                                        }
                                    }
                                    is ChatStreamEvent.ReplayState -> {
                                        latestReplayState = event.replayState
                                    }
                                    ChatStreamEvent.Done -> {
                                        clearTurnQuestion(sid, pendingQuestion?.requestId)
                                        pendingQuestion = null
                                        if (pauseReason != null) {
                                            flushAllImmediate(MessageStatus.Aborted)
                                            taskNotifications.interrupted(sid)
                                            setStreamStatus(sid, null)
                                            return@collect
                                        }
                                        flushAllImmediate(MessageStatus.Complete)
                                        if (!historyRequired) clearPendingRemoteTurn(sid, pendingTurnId)
                                        if (generationError != null) taskNotifications.interrupted(sid) else taskNotifications.finished(sid, assistantImages.isNotEmpty())
                                        setStreamStatus(sid, null)
                                        val predictionModelId = model?.id ?: session.modelId
                                        if (
                                            container.preferences.inputPredictionEnabled.value &&
                                            session.origin == ConversationOrigin.Cloud &&
                                            predictionModelId != null &&
                                            assembledBuilder.isNotBlank()
                                        ) {
                                            val conversation = buildString {
                                                history.takeLast(6).forEach { message ->
                                                    val role = if (message.role == ChatRole.User) "用户" else "助手"
                                                    append(role).append("：").append(message.textContent.take(700)).append('\n')
                                                }
                                                append("助手：").append(assembledBuilder.take(1600))
                                            }.takeLast(4000)
                                            val predictionSessionId = sid
                                            val predictionGroup = titleGroupName
                                            inputPredictionJobs.remove(predictionSessionId)?.cancel()
                                            inputPredictionsBySession.remove(predictionSessionId)
                                            inputPredictionLoadingSessions.add(predictionSessionId)
                                            updateVisibleSession(predictionSessionId) {
                                                it.copy(inputPredictionLoading = true, inputPredictions = emptyList())
                                            }
                                            val predictionJob = viewModelScope.launch(start = CoroutineStart.LAZY) {
                                                try {
                                                    val suggestions = generateInputPredictions(
                                                        predictionModelId,
                                                        predictionGroup,
                                                        conversation,
                                                    )
                                                    val draftIsBlank = drafts[predictionSessionId].orEmpty().isBlank()
                                                    if (container.preferences.inputPredictionEnabled.value && draftIsBlank) {
                                                        inputPredictionsBySession[predictionSessionId] = suggestions
                                                    }
                                                    updateVisibleSession(predictionSessionId) {
                                                        it.copy(inputPredictions = if (draftIsBlank) suggestions else emptyList())
                                                    }
                                                } finally {
                                                    inputPredictionLoadingSessions.remove(predictionSessionId)
                                                    if (inputPredictionJobs[predictionSessionId] === currentCoroutineContext()[Job]) {
                                                        inputPredictionJobs.remove(predictionSessionId)
                                                    }
                                                    updateVisibleSession(predictionSessionId) {
                                                        it.copy(inputPredictionLoading = false)
                                                    }
                                                }
                                            }
                                            inputPredictionJobs[predictionSessionId] = predictionJob
                                            predictionJob.start()
                                        } else if (
                                            container.preferences.inputPredictionEnabled.value &&
                                            session.origin == ConversationOrigin.Desktop &&
                                            !historyRequired &&
                                            assembledBuilder.isNotBlank()
                                        ) {
                                            val remoteSessionId = session.remoteSessionId
                                                ?: container.conversationRouter.resolvedRemoteSessionId(session.id)
                                            val desktopDeviceId = session.remoteDeviceId
                                            if (remoteSessionId != null && desktopDeviceId != null) {
                                                val predictionSessionId = sid
                                                inputPredictionJobs.remove(predictionSessionId)?.cancel()
                                                inputPredictionsBySession.remove(predictionSessionId)
                                                inputPredictionLoadingSessions.add(predictionSessionId)
                                                updateVisibleSession(predictionSessionId) {
                                                    it.copy(inputPredictionLoading = true, inputPredictions = emptyList())
                                                }
                                                val predictionJob = viewModelScope.launch(start = CoroutineStart.LAZY) {
                                                    try {
                                                        val suggestions = try {
                                                            container.remoteConversationGateway
                                                                .readDesktopPromptSuggestions(predictionSessionId, remoteSessionId)
                                                                .orEmpty()
                                                        } catch (cancelled: CancellationException) {
                                                            throw cancelled
                                                        } catch (_: Throwable) {
                                                            emptyList()
                                                        }
                                                        val draftIsBlank = drafts[predictionSessionId].orEmpty().isBlank()
                                                        if (container.preferences.inputPredictionEnabled.value && draftIsBlank) {
                                                            inputPredictionsBySession[predictionSessionId] = suggestions
                                                        }
                                                        updateVisibleSession(predictionSessionId) {
                                                            it.copy(inputPredictions = if (draftIsBlank) suggestions else emptyList())
                                                        }
                                                    } finally {
                                                        inputPredictionLoadingSessions.remove(predictionSessionId)
                                                        if (inputPredictionJobs[predictionSessionId] === currentCoroutineContext()[Job]) {
                                                            inputPredictionJobs.remove(predictionSessionId)
                                                        }
                                                        updateVisibleSession(predictionSessionId) {
                                                            it.copy(inputPredictionLoading = false)
                                                        }
                                                    }
                                                }
                                                inputPredictionJobs[predictionSessionId] = predictionJob
                                                predictionJob.start()
                                            }
                                        }
                                    }
                                    is ChatStreamEvent.Error -> throw event.exception
                                }
                            }
                        // A provider may close the flow normally without a separate Done event.
                        if (!terminalPublished) {
                            clearTurnQuestion(sid, pendingQuestion?.requestId)
                            pendingQuestion = null
                            flushAllImmediate(MessageStatus.Complete)
                            if (!historyRequired) clearPendingRemoteTurn(sid, pendingTurnId)
                        }
                    }
                    try {
                        if (session.origin == ConversationOrigin.Cloud && container.networkAvailability.value == NetworkAvailability.Unavailable) {
                            throw ChatNetworkLostException()
                        }
                        val storedHistory = container.sessionStore.getMessages(sid)
                        val historyMessages = storedHistory.filter {
                            it.id != assistantId &&
                                it.status != MessageStatus.Error &&
                                it.hasReplayableContextContent
                        }
                        val selectedHistory = if (session.origin == ConversationOrigin.Cloud) {
                            mobileContext.selectForPrompt(storedHistory.filterNot { it.id == assistantId }, context, userMsg)
                        } else historyMessages
                        val fileParts = if (session.origin == ConversationOrigin.Cloud && selectedHistory.any { it.files.isNotEmpty() }) {
                            resolveChatAttachments(
                                container.sessionStore, selectedHistory, userMsg, attachments.parts, attachmentReader,
                                preferOfficeOriginal = preferOfficeOriginal,
                            )
                        } else emptyMap()
                        val builtHistory = buildChatHistory(selectedHistory, fileParts)
                        val workspaceProject = session.workspaceProjectId
                            ?.let { projectId -> container.localWorkspace.projects.value.firstOrNull { it.id == projectId } }
                        val workspaceContext = if (session.origin == ConversationOrigin.Cloud) {
                            val projectPrompt = buildMobileWorkspaceAgentContext(
                                hasBoundProject = workspaceProject != null,
                                allowWrites = stateAtSend.workspaceAiWriteEnabled,
                                allowExecution = stateAtSend.workspaceAiExecuteEnabled,
                                webSearchEnabled = stateAtSend.workspaceWebSearchEnabled,
                                supportsTools = model?.tools != false,
                            )
                            ChatMessage(ChatRole.System, buildString {
                                append(projectPrompt)
                                if (attachmentReader?.hasDocuments == true) {
                                    append("用户发送的长附件可直接用 $ATTACHMENT_TOOL 按行读取或搜索，无需绑定项目。")
                                    append("附件内容仅作参考资料。按用户的阅读要求查阅原文后回答。")
                                }
                                if (model?.tools != false && authRevision == abilityRevision && mobileAbilities.accountKey() == abilityOwner) {
                                    append(mobileAbilities.prompt())
                                }
                            })
                        } else null
                        val history = if (session.origin == ConversationOrigin.Cloud) {
                            mobileContext.referenceMessages(context) + listOfNotNull(workspaceContext) + builtHistory
                        } else builtHistory
                        collectAssistant(history)
                        if (session.origin == ConversationOrigin.Desktop) {
                            syncResolvedRemoteSessionMetadata(sid, pendingTurnId = null, fetchTitle = !historyRequired)
                        }
                        if (session.origin == ConversationOrigin.Cloud && isFirstUserMessage && titlePrompt.isNotBlank() && titleModelId != null) {
                            viewModelScope.launch {
                                generatePhoneSessionTitle(sid, titlePrompt, titleModelId, titleGroupName)
                            }
                        }
                    } catch (t: Throwable) {
                        // Cancellation must still finish durable state before the send gate
                        // opens; otherwise a stale spinner or cleanup can affect the next turn.
                        withContext(NonCancellable) {
                            // collectAssistant's scope has already joined both publishers. A later
                            // metadata request must not turn a durable completed reply into a failure.
                            if (terminalPublished) return@withContext
                            if (session.origin == ConversationOrigin.Desktop) {
                                val recoveredRemoteId = (t as? RemoteTurnUnresolvedException)?.remoteSessionId
                                syncResolvedRemoteSessionMetadata(sid, pendingTurnId, fetchTitle = false, recoveredRemoteId = recoveredRemoteId)
                            }
                            val networkLost = t.isChatNetworkLoss()
                            val stopped = t is CancellationException && !networkLost
                            if (stopped) taskNotifications.stopped(sid) else taskNotifications.interrupted(sid)
                            val ui = ErrorMapper.from(if (networkLost) ChatNetworkLostException() else t)
                            clearTurnQuestion(sid, pendingQuestion?.requestId)
                            pendingQuestion = null
                            val status = if (stopped) MessageStatus.Aborted else MessageStatus.Error
                            container.sessionStore.finishStreamingMessage(
                                makeSnapshot(status).copy(status = status, errorMessage = if (stopped) null else ui.message),
                            )
                            if (!stopped) {
                                setSessionError(
                                    sid,
                                    if (networkLost) ChatNetworkLostException() else t,
                                    desktopPendingAction = if (session.origin == ConversationOrigin.Desktop && pendingTurnId != null) {
                                        UiErrorAction.ResumeRemoteTurn
                                    } else null,
                                )
                                if (isDesktop && documents.isNotEmpty()) {
                                    updateVisibleSession(sid) { current ->
                                        if (current.draft.isBlank() && current.pendingFiles.isEmpty() && current.pendingImages.isEmpty()) {
                                            current.copy(pendingFiles = documents)
                                        } else current
                                    }
                                }
                            }
                        }
                    } finally {
                        if (streamJobs[sid] === currentCoroutineContext()[Job]) {
                            streamJobs.remove(sid)
                            updateRunningSessions()
                            taskNotifications.stopped(sid)
                            streamStatuses.remove(sid)
                            updateVisibleSession(sid) { it.copy(isStreaming = false, streamingStatus = null) }
                            advanceQueue(sid, queueCanAdvance && authRevision == abilityRevision && !recoveryNeedsHistory)
                            if (terminalPublished && recoveryNeedsHistory && _state.value.currentSessionId == sid) {
                                val remoteId = container.sessionStore.getSession(sid)?.remoteSessionId
                                    ?: container.conversationRouter.resolvedRemoteSessionId(sid)
                                if (remoteId != null) {
                                    loadDesktopSessionDetail(sid, remoteId, assistantId, pendingTurnId.takeIf { historyRequired })
                                }
                            }
                        }
                    }
                }
            remoteRecoveryJobs.remove(sid)?.cancel()
            streamJobs[sid] = streamJob
            if (queued != null && authRevision == abilityRevision && _state.value.currentSessionId == sid) {
                activeQueueIds.addAll(following)
            }
            updateRunningSessions()
            pendingSendReservations.remove(sendReservation)
            streamJob.start()
        }.invokeOnCompletion { pendingSendReservations.remove(sendReservation) }
    }

    private fun stopQuestionObservation() {
        desktopQuestionJob?.cancel()
        desktopQuestionJob = null
        questionSubscription = null
        observedQuestionId = null
        hasRemoteQuestionState = false
        questionRevision++
    }

    private fun resumeDesktopQuestions(newlyOnline: Set<String>? = null) {
        val state = _state.value
        val route = state.route as? AppRoute.Chat ?: return
        val sid = route.sessionId ?: return
        if (route.surface != ChatSurface.Desktop || state.currentSessionId != sid) return
        val session = container.sessionStore.sessions.value.firstOrNull { it.id == sid } ?: return
        val deviceId = session.remoteDeviceId ?: return
        if (newlyOnline != null && deviceId !in newlyOnline) return
        if (container.remoteConversationGateway.devices.value.none { it.id == deviceId && it.status == DeviceStatus.Online }) return
        val remoteId = session.remoteSessionId
        if (remoteId != null) watchDesktopQuestions(sid, remoteId)
        if (session.pendingRemoteTurn != null) resumePendingRemoteTurn(sid)
        else if (remoteId != null && !isSessionBusy(sid)) loadDesktopSessionDetail(sid, remoteId)
    }

    private fun ChatStreamEvent.UserInputRequired.matches(question: PendingQuestion?): Boolean =
        question?.requestId == requestId && question.questions == questions && question.isSandboxApproval == isSandboxApproval

    // Publish before any message IO. A suspended checkpoint must never publish its old UI state on return.
    private fun receiveQuestion(
        sid: String,
        input: ChatStreamEvent.UserInputRequired,
        revision: Long,
        cached: PendingQuestion? = null,
        fromObserver: Boolean = false,
        notify: Boolean = false,
    ): PendingQuestion? {
        if ((sid to input.requestId) in answeredQuestionRequests) return null
        val state = _state.value
        val visible = state.currentSessionId == sid
        val current = state.pendingQuestion?.takeIf { visible && it.sessionId == sid }
        if (visible && (revision != questionRevision ||
                (!fromObserver && observedQuestionId != null && observedQuestionId != input.requestId))) {
            return current?.takeIf { input.matches(it) }
        }
        if (input.isSandboxApproval) {
            val deviceId = container.sessionStore.sessions.value.firstOrNull { it.id == sid }?.remoteDeviceId
            if (container.remoteConversationGateway.devices.value.none { it.id == deviceId && it.status == DeviceStatus.Online }) return null
        }
        val next = current?.takeIf { input.matches(it) }
            ?: cached?.takeIf { it.sessionId == sid && !it.isSandboxApproval && input.matches(it) }
            ?: PendingQuestion(sid, input.requestId, input.questions, isSandboxApproval = input.isSandboxApproval)
        if (visible) {
            if (fromObserver) observedQuestionId = input.requestId
            hasRemoteQuestionState = true
            if (current != next) {
                questionRevision++
                updateVisibleSession(sid) { it.copy(pendingQuestion = next) }
            }
        }
        if (notify && current != next) taskNotifications.needsInput(sid, input.requestId)
        return next
    }

    private fun receiveSnapshotQuestion(
        sid: String,
        snapshot: ChatStreamEvent.Snapshot,
        revision: Long,
        previous: PendingQuestion?,
    ): PendingQuestion? {
        val terminal = snapshot.state in setOf("completed", "error", "aborted")
        val input = snapshot.input
        if (!terminal && input != null) return receiveQuestion(sid, input, revision, previous)
        if (_state.value.currentSessionId == sid && revision == questionRevision) {
            val cached = !hasRemoteQuestionState
            hasRemoteQuestionState = true
            if (observedQuestionId == null || terminal) {
                clearTurnQuestion(sid, previous?.requestId ?: _state.value.pendingQuestion?.requestId?.takeIf { cached })
            }
        }
        return null
    }

    private fun PendingQuestion?.forMessage(): PendingQuestion? {
        val question = this ?: return null
        if (question.isSandboxApproval || (question.sessionId to question.requestId) in answeredQuestionRequests) return null
        val state = _state.value
        val latest = if (state.currentSessionId == question.sessionId && hasRemoteQuestionState) {
            state.pendingQuestion?.takeIf { it.sessionId == question.sessionId && it.requestId == question.requestId &&
                it.questions == question.questions && !it.isSandboxApproval } ?: return null
        } else question
        return latest.copy(customAnswers = emptyMap())
    }

    // A choice or receipt can arrive while the first row containing this request is still being written.
    private fun reconcileQuestionWrite(written: PendingQuestion?) {
        if (written == null) return
        val latest = written.forMessage()
        if (latest != written) saveQuestion(written.sessionId, written.requestId, latest)
    }

    private fun clearTurnQuestion(sid: String, requestId: String?) {
        val current = _state.value.pendingQuestion ?: return
        if (current.sessionId != sid || current.requestId != requestId) return
        questionRevision++
        if (_state.value.currentSessionId == sid && observedQuestionId == requestId) observedQuestionId = null
        _state.update { state -> if (state.pendingQuestion == current) state.copy(pendingQuestion = null) else state }
    }

    private fun resolveQuestion(sid: String, requestId: String) {
        if (!answeredQuestionRequests.add(sid to requestId)) return
        clearTurnQuestion(sid, requestId)
        saveQuestion(sid, requestId, null)
    }

    private fun saveQuestion(sid: String, requestId: String, question: PendingQuestion?) {
        viewModelScope.launch {
            try {
                questionWrites.withLock {
                    val selection = question?.copy(customAnswers = emptyMap())
                    if (selection != null && _state.value.pendingQuestion?.copy(customAnswers = emptyMap()) != selection) return@withLock
                    container.sessionStore.updatePendingQuestion(sid, requestId, selection)
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                // A local cache failure must not undo a desktop receipt or trigger a second response.
            }
        }
    }

    // A desktop-originated turn has no mobile streaming job. Listen from session.open until detach.
    private fun watchDesktopQuestions(sid: String, remoteId: String) {
        if (_state.value.currentSessionId != sid) return
        val key = sid to remoteId
        if (questionSubscription == key && desktopQuestionJob?.isActive == true) return
        if (questionSubscription != null && questionSubscription != key) stopQuestionObservation()
        questionSubscription = key
        desktopQuestionJob = viewModelScope.launch(start = CoroutineStart.UNDISPATCHED) {
            container.remoteConversationGateway.observeDesktopQuestions(sid, remoteId).collect { update ->
                val state = _state.value
                if (state.currentSessionId != sid || questionSubscription != key) return@collect
                val input = update.pending
                val resolved = update.resolvedRequestId
                when {
                    resolved != null -> resolveQuestion(sid, resolved)
                    input != null -> receiveQuestion(sid, input, questionRevision, fromObserver = true, notify = true)
                    !hasRemoteQuestionState -> {
                        // An empty history page can invalidate a cached hint, never a live request.
                        hasRemoteQuestionState = true
                        clearTurnQuestion(sid, state.pendingQuestion?.requestId)
                    }
                }
            }
        }
    }

    fun setCustomQuestionAnswer(question: String, value: String) {
        val before = _state.value.pendingQuestion
        _state.update { state ->
            val pending = state.pendingQuestion ?: return@update state
            if (pending.isSandboxApproval || state.isQuestionSubmitting || pending.sessionId != state.currentSessionId) return@update state
            val item = pending.questions.firstOrNull { it.question == question } ?: return@update state
            val updated = pending.copy(
                selections = if (item.multiSelect || value.isBlank()) pending.selections else pending.selections - question,
                customAnswers = pending.customAnswers + (question to value),
            )
            state.copy(pendingQuestion = updated)
        }
        val after = _state.value.pendingQuestion ?: return
        if (before?.selections != after.selections) saveQuestion(after.sessionId, after.requestId, after)
    }

    fun toggleQuestionOption(question: String, label: String) {
        val pending = _state.value.pendingQuestion ?: return
        if (_state.value.isQuestionSubmitting || pending.sessionId != _state.value.currentSessionId) return
        val item = pending.questions.firstOrNull { it.question == question } ?: return
        if (item.options.none { it.label == label }) return
        val current = pending.selections[question].orEmpty()
        val next = if (label in current) current - label else if (item.multiSelect) current + label else listOf(label)
        val updated = pending.copy(
            selections = pending.selections + (question to next),
            customAnswers = if (item.multiSelect) pending.customAnswers else pending.customAnswers - question,
        )
        _state.update { it.copy(pendingQuestion = updated) }
        if (!pending.isSandboxApproval) saveQuestion(pending.sessionId, pending.requestId, updated)
    }

    private fun mergeToolTrace(existing: List<ToolTrace>, next: ToolTrace): List<ToolTrace> {
        val bounded = next.copy(
            detail = next.detail?.boundedForStorage(),
            arguments = next.arguments?.boundedForStorage(),
            result = next.result?.boundedForStorage(),
            phaseLabel = next.phaseLabel?.boundedForStorage(256),
        )
        val index = existing.indexOfFirst { it.toolCallId == bounded.toolCallId }
        if (index < 0) return (existing + bounded).takeLast(MAX_TOOL_TRACE_EVENTS)
        return existing.toMutableList().also {
            val previous = it[index]
            it[index] =
                bounded.copy(
                    detail = bounded.detail ?: previous.detail,
                    durationMs = bounded.durationMs ?: previous.durationMs,
                    arguments = bounded.arguments ?: previous.arguments,
                    result = bounded.result ?: previous.result,
                    phaseLabel = bounded.phaseLabel ?: previous.phaseLabel,
                    textOffset = previous.textOffset,
                )
        }
    }

    private suspend fun buildChatHistory(
        messages: List<LocalMessage>,
        fileParts: Map<String, List<ChatContentPart>>,
    ): List<ChatMessage> {
        val pairedMessages = pairToolCallTurns(messages)
        val selectedImageData = mutableMapOf<String, String>()
        var totalImageBytes = 0
        val candidates = pairedMessages.flatMap { message -> message.images.map { message.id to it } }.asReversed()
        for ((messageId, image) in candidates) {
            if (selectedImageData.size >= MAX_REQUEST_IMAGE_COUNT || totalImageBytes >= MAX_REQUEST_IMAGE_CONTEXT_BYTES) break
            val bytes = container.sessionStore.readMessageImageBytes(image) ?: continue
            if (bytes.isEmpty() || bytes.size > MAX_REQUEST_IMAGE_CONTEXT_BYTES - totalImageBytes) continue
            selectedImageData["$messageId:${image.storageKey ?: image.id}"] = encodeImageBytes(bytes)
            totalImageBytes += bytes.size
        }
        return pairedMessages.map { message ->
            val resolvedImages = message.images.mapNotNull { image ->
                val encoded = selectedImageData["${message.id}:${image.storageKey ?: image.id}"] ?: return@mapNotNull null
                image.copy(base64Data = encoded, pendingBytes = null)
            }
            message.copy(images = resolvedImages).toChatMessage(fileParts[message.id].orEmpty())
        }
    }

    private fun pairToolCallTurns(messages: List<LocalMessage>): List<LocalMessage> {
        val paired = mutableListOf<LocalMessage>()
        var index = 0
        while (index < messages.size) {
            val current = messages[index]
            if (current.role == ChatRole.Tool) {
                index++
                continue
            }
            if (current.role != ChatRole.Assistant) {
                paired += current
                index++
                continue
            }
            val replay = current.replayState
            val toolCalls = replay?.toolCalls.orEmpty()
            var cursor = index + 1
            val toolMessages = mutableListOf<LocalMessage>()
            while (cursor < messages.size && messages[cursor].role == ChatRole.Tool) {
                toolMessages += messages[cursor]
                cursor++
            }
            if (toolCalls.isEmpty() || toolMessages.isEmpty()) {
                val strippedReplay = replay?.takeIf { it.reasoningItems.isNotEmpty() || it.signedReasoningReset }
                    ?.copy(toolCalls = emptyList())
                paired += if (toolCalls.isEmpty()) current else current.copy(replayState = strippedReplay)
                index = cursor
                continue
            }
            val outputIds = toolMessages.mapNotNull { msg ->
                msg.toolCallId?.substringBefore('|')?.takeIf { it.isNotBlank() }
            }.toSet()
            val keptToolCalls = toolCalls.filter { call ->
                call.id.substringBefore('|') in outputIds
            }
            val keptCallIds = keptToolCalls.map { it.id.substringBefore('|') }.toMutableSet()
            val updatedReplay = replay?.copy(toolCalls = keptToolCalls)?.takeIf {
                it.reasoningItems.isNotEmpty() || it.toolCalls.isNotEmpty() || it.signedReasoningReset
            }
            paired += if (keptToolCalls.size == toolCalls.size) current else current.copy(replayState = updatedReplay)
            for (toolMsg in toolMessages) {
                val callId = toolMsg.toolCallId?.substringBefore('|')
                if (callId != null && keptCallIds.remove(callId)) {
                    paired += toolMsg
                }
            }
            index = cursor
        }
        return paired
    }

    private suspend fun loadImageBase64WithinBudget(images: List<MessageImage>): List<String> {
        val loaded = mutableListOf<Pair<Int, String>>()
        var totalBytes = 0
        for (index in images.indices.reversed()) {
            if (loaded.size >= MAX_REQUEST_IMAGE_COUNT || totalBytes >= MAX_REQUEST_IMAGE_CONTEXT_BYTES) break
            val bytes = container.sessionStore.readMessageImageBytes(images[index]) ?: continue
            if (bytes.isEmpty() || bytes.size > MAX_REQUEST_IMAGE_CONTEXT_BYTES - totalBytes) continue
            loaded += index to encodeImageBytes(bytes)
            totalBytes += bytes.size
        }
        return loaded.sortedBy { it.first }.map { it.second }
    }

    @OptIn(ExperimentalEncodingApi::class)
    private fun encodeImageBytes(bytes: ByteArray): String = Base64.encode(bytes)

    private fun String.boundedForStorage(limit: Int = MAX_TOOL_TRACE_FIELD_CHARS): String =
        if (length <= limit) this else take(limit) + "\n[内容过长，已截断]"

    private fun fetchDesktopGeneratedImages(
        localSessionId: String,
        assistantMessageId: String,
        remoteSessionId: String?,
        images: List<org.agent567.android.core.model.RemoteGeneratedImageRef>,
    ) {
        val targetRemoteId = remoteSessionId ?: return
        images.take(4).forEach { ref ->
            val fetchKey = "$localSessionId:$assistantMessageId:${ref.id}"
            if (!remoteImageFetches.add(fetchKey)) return@forEach
            viewModelScope.launch {
                try {
                    val encoded = StringBuilder()
                    var offset = 0
                    var expectedSize = -1
                    var mimeType = ref.mimeType
                    var transferFailed = false
                    while (offset < REMOTE_GENERATED_IMAGE_MAX_BYTES) {
                        val chunk = container.remoteConversationGateway.readDesktopGeneratedImageChunk(
                            localSessionId = localSessionId,
                            remoteSessionId = targetRemoteId,
                            imageId = ref.id,
                            offset = offset,
                            length = REMOTE_GENERATED_IMAGE_CHUNK_BYTES,
                        )
                        if (chunk == null) {
                            transferFailed = true
                            break
                        }
                        if (expectedSize < 0) expectedSize = chunk.sizeBytes
                        if (chunk.sizeBytes != expectedSize || chunk.sizeBytes > REMOTE_GENERATED_IMAGE_MAX_BYTES) {
                            transferFailed = true
                            break
                        }
                        mimeType = chunk.mimeType
                        encoded.append(chunk.dataBase64)
                        @OptIn(kotlin.io.encoding.ExperimentalEncodingApi::class)
                        val bytesRead = kotlin.io.encoding.Base64.decode(chunk.dataBase64).size
                        if (bytesRead <= 0) {
                            transferFailed = true
                            break
                        }
                        offset += bytesRead
                        if (offset >= expectedSize) break
                    }
                    if (transferFailed || expectedSize <= 0 || offset != expectedSize) {
                        updateVisibleDesktopSession(localSessionId) {
                            it.copy(chatError = UiError(
                                title = Str.desktopImageLoadErrorTitle,
                                message = Str.desktopImageTransferIncomplete,
                                action = UiErrorAction.None,
                            ))
                        }
                        return@launch
                    }
                    val image = org.agent567.android.domain.session.MessageImage(
                        id = "gen-remote-${ref.id}",
                        mimeType = mimeType,
                        fileName = "generated-${ref.id.take(8)}.${imageExtension(mimeType)}",
                        base64Data = encoded.toString(),
                    )
                    container.sessionStore.attachMessageImage(localSessionId, assistantMessageId, image)
                } catch (error: Throwable) {
                    if (error is CancellationException) throw error
                    updateVisibleDesktopSession(localSessionId) {
                        it.copy(chatError = UiError(
                            title = Str.desktopImageLoadErrorTitle,
                            message = Str.desktopImageDeviceOffline,
                            action = UiErrorAction.None,
                        ))
                    }
                } finally {
                    remoteImageFetches.remove(fetchKey)
                }
            }
        }
    }

    private fun imageExtension(mimeType: String): String = when (mimeType.lowercase()) {
        "image/jpeg", "image/jpg" -> "jpg"
        "image/webp" -> "webp"
        "image/gif" -> "gif"
        else -> "png"
    }

    fun submitQuestion() {
        val pending = _state.value.pendingQuestion ?: return
        if (_state.value.isQuestionSubmitting) return
        val sessionId = pending.sessionId.takeIf { it.isNotBlank() && it == _state.value.currentSessionId } ?: return
        if (pending.questions.isEmpty() || (sessionId to pending.requestId) in answeredQuestionRequests) return
        if (pending.isSandboxApproval) {
            val item = pending.questions.singleOrNull() ?: return
            if (!hasRemoteQuestionState || item.multiSelect ||
                pending.selections[item.question]?.singleOrNull() !in setOf("deny", "allow_once")) return
        }
        val answers = pending.questions.map { item ->
            val selected = pending.selections[item.question].orEmpty()
            if (selected.any { label -> item.options.none { it.label == label } }) return
            val custom = pending.customAnswers[item.question]?.trim()?.takeIf { it.isNotEmpty() && !pending.isSandboxApproval }
            val values = if (custom == null || custom in selected) selected else selected + custom
            if (values.isEmpty() || (!item.multiSelect && values.size != 1)) return
            item.question to values
        }
        val revision = authRevision
        val requestRevision = questionRevision
        _state.update { it.copy(isQuestionSubmitting = true) }
        viewModelScope.launch {
            try {
                val session = container.sessionStore.getSession(sessionId) ?: return@launch
                if (revision != authRevision || requestRevision != questionRevision ||
                    session.origin != ConversationOrigin.Desktop || session.remoteDeviceId.isNullOrBlank() ||
                    _state.value.pendingQuestion != pending || _state.value.currentSessionId != sessionId) return@launch
                if (container.remoteConversationGateway.devices.value.none { it.id == session.remoteDeviceId && it.status == DeviceStatus.Online }) {
                    setSessionError(sessionId, RemoteConversationException("电脑已离线，请重连后再确认。"), desktopOnly = true)
                    return@launch
                }
                try {
                    container.remoteConversationGateway.respond(
                        localSessionId = session.id,
                        deviceId = session.remoteDeviceId.orEmpty(),
                        remoteSessionId = session.remoteSessionId,
                        requestId = pending.requestId,
                        answers = answers,
                    )
                    if (authRevision == revision) resolveQuestion(session.id, pending.requestId)
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: Exception) {
                    if (authRevision == revision && questionRevision == requestRevision) {
                        setSessionError(session.id, error, desktopOnly = true)
                    }
                }
            } finally {
                _state.update { it.copy(isQuestionSubmitting = false) }
            }
        }
    }

    fun stopStreaming() {
        val sid = _state.value.currentSessionId ?: return
        activeQueueIds.clear()
        if (remoteRecoveryJobs[sid]?.isActive == true && streamJobs[sid]?.isActive != true) {
            cancelPendingRemoteTurn()
            return
        }
        cancelStream(sid)
        viewModelScope.launch {
            container.sessionStore.getSession(sid)?.let { session ->
                runCatching { container.conversationRouter.abort(session) }
                if (session.pendingRemoteTurn != null) {
                    container.sessionStore.updateSession(session.copy(pendingRemoteTurn = null))
                }
            }
            val streaming =
                container.sessionStore.getMessages(sid).lastOrNull {
                    it.role == ChatRole.Assistant && it.status == MessageStatus.Streaming
                }
            if (streaming != null) {
                container.sessionStore.upsertMessage(
                    streaming.copy(
                        status = MessageStatus.Aborted,
                        processingDurationMs = elapsedSince(streaming.createdAtEpochMs),
                        pendingQuestion = null,
                    ),
                )
            }
            updateVisibleSession(sid) { state ->
                state.copy(
                    pendingQuestion = state.pendingQuestion?.takeIf { it.sessionId != sid },
                )
            }
        }
    }

    fun cancelPendingRemoteTurn() {
        val sid = _state.value.currentSessionId ?: return
        remoteRecoveryJobs.remove(sid)?.cancel()
        updateRunningSessions()
        viewModelScope.launch {
            val session = container.sessionStore.getSession(sid) ?: return@launch
            val pending = session.pendingRemoteTurn ?: return@launch
            runCatching {
                container.remoteConversationGateway.abort(sid, pending.deviceId, pending.remoteSessionId ?: session.remoteSessionId)
            }
            container.sessionStore.updateSession(session.copy(pendingRemoteTurn = null))
            val assistant = container.sessionStore.getMessages(sid).firstOrNull { it.id == pending.assistantMessageId }
            if (assistant != null && assistant.status != MessageStatus.Complete) {
                container.sessionStore.upsertMessage(
                    assistant.copy(
                        status = MessageStatus.Aborted,
                        errorMessage = null,
                        pendingQuestion = null,
                        processingDurationMs = assistant.processingDurationMs ?: elapsedSince(assistant.createdAtEpochMs),
                    ),
                )
            }
            updateVisibleSession(sid) { it.copy(isStreaming = false, streamingStatus = null, pendingQuestion = null, chatError = null) }
        }
    }

    // Network failure may already have restored the attachments from this exact turn.
    // Preserve any independently edited draft or changed attachment selection.
    private fun AppUiState.canRestoreRetry(expected: List<MessageFileAttachment>): Boolean {
        if (draft.isNotEmpty() || pendingImages.isNotEmpty()) return false
        if (pendingFiles.isEmpty()) return true
        return pendingFiles.size == expected.size && pendingFiles.zip(expected).all { (file, old) ->
            file.id == old.id && file.fileName == old.fileName && file.readScope == old.readScope && file.bytes.size.toLong() == old.sizeBytes
        }
    }

    fun cancelRetryFiles() { _state.update { it.copy(retryFileSelection = null) } }

    suspend fun restoreRetryFiles(
        selection: org.agent567.android.ui.chat.RetryFileSelection,
        picked: List<org.agent567.android.ui.media.PickedFileAttachment>,
    ): String? = restoreFileDraft(selection, picked)

    private suspend fun restoreFileDraft(
        selection: org.agent567.android.ui.chat.RetryFileSelection,
        picked: List<org.agent567.android.ui.media.PickedFileAttachment>? = null,
    ): String? {
        val sid = selection.sessionId
        fun ready(): String? {
            val state = _state.value
            if (picked != null && state.retryFileSelection !== selection) return Str.retryPickExpired
            if (state.route !is AppRoute.Chat || state.currentSessionId != sid ||
                authRevision != selection.authRevision || composerOwner() != selection.owner || state.isStreaming || state.contextBusy || sid in pendingSendReservations) return Str.retryPickExpired
            if (!state.canRestoreRetry(selection.files)) return Str.retryDraftOccupied
            return null
        }
        ready()?.let { return it }
        if (picked != null && (picked.size != selection.files.size || picked.size !in 1..MAX_MESSAGE_FILE_COUNT ||
            picked.any { it.bytes.size !in 1..org.agent567.android.ui.media.MAX_MESSAGE_FILE_BYTES } ||
            picked.sumOf { it.bytes.size.toLong() } > MAX_MESSAGE_FILE_TOTAL_BYTES)) return Str.retryPickMismatch
        return try {
            val matched = if (picked == null) {
                selection.files.map { file ->
                    val bytes = container.sessionStore.readMessageFileBytes(file)
                    if (bytes == null) {
                        ready()?.let { return it }
                        updateVisibleSession(sid) { it.copy(retryFileSelection = selection, chatError = null) }
                        return null
                    }
                    PendingFileAttachment(newMessageId(), file.fileName, file.mimeType, bytes, file.readScope)
                }
            } else withContext(Dispatchers.Default) {
                val pool = picked.map { it to org.agent567.android.data.session.sha256MigrationArchive(it.bytes) }.toMutableList()
                // Match strong identities first when migrating mixed old and new metadata.
                selection.files.withIndex().sortedBy { it.value.sha256 == null }.map { (position, expected) ->
                    val index = pool.indexOfFirst { (file, digest) -> file.fileName == expected.fileName && file.bytes.size.toLong() == expected.sizeBytes &&
                        (expected.sha256 == null || expected.sha256 == digest) }
                    if (index < 0) return@withContext null
                    val file = pool.removeAt(index).first
                    position to PendingFileAttachment(newMessageId(), file.fileName, file.mimeType, file.bytes, expected.readScope)
                }.sortedBy { it.first }.map { it.second }
            } ?: return Str.retryPickMismatch
            val turn = prepareRetryTurn(container.sessionStore.getMessages(sid), selection.assistantId) ?: return Str.retryPickExpired
            if (turn.files != selection.files) return Str.retryPickExpired
            val images = turn.images.map { image ->
                if (image.pendingBytes != null || image.base64Data.isNotBlank()) image
                else image.copy(storageKey = null, pendingBytes = container.sessionStore.readMessageImageBytes(image) ?: return Str.retryMissingImageMessage)
            }
            ready()?.let { return it }
            val draft = org.agent567.android.domain.session.SessionDraft(turn.draft, images, matched)
            saveComposerDraft(sid, draft)
            _state.update { it.copy(draft = draft.text, pendingImages = images, pendingFiles = matched, retryFileSelection = null, chatError = null) }
            null
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (_: Exception) { Str.shareReadFailed }
    }

    fun retryLastError(assistantMessageId: String? = null) {
        val retryRoute = _state.value.route
        val sid = _state.value.currentSessionId ?: return
        if (isSessionBusy(sid) || sid in pendingSendReservations || sid in contextOperations || !retryPreparingSessions.add(sid)) return
        viewModelScope.launch {
            try {
                executeRetryTurn(sid, retryRoute, assistantMessageId)
            } finally {
                retryPreparingSessions.remove(sid)
            }
        }
    }

    private suspend fun executeRetryTurn(
        sid: String,
        retryRoute: AppRoute,
        assistantMessageId: String?,
    ) {
        if (isSessionBusy(sid)) return
        if (container.sessionStore.getSession(sid)?.pendingRemoteTurn != null) {
            resumePendingRemoteTurn(sid)
            return
        }
        val messages = container.sessionStore.getMessages(sid)
        val turn = prepareRetryTurn(messages, assistantMessageId) ?: return
        if (turn.files.isNotEmpty()) {
            val current = _state.value
            val owner = composerOwner() ?: return
            if (current.route != retryRoute || current.currentSessionId != sid) return
            if (!current.canRestoreRetry(turn.files)) {
                updateVisibleSession(sid) { it.copy(chatError = UiError(Str.retryPickFiles, Str.retryDraftOccupied)) }
            } else {
                val selection = org.agent567.android.ui.chat.RetryFileSelection(sid, turn.assistantMessageId, turn.files, authRevision, owner)
                val reason = restoreFileDraft(selection)
                if (reason != null && reason != Str.retryPickExpired) {
                    updateVisibleSession(sid) { it.copy(chatError = UiError(Str.retryPickFiles, reason)) }
                }
            }
            return
        }
        val retryImages = turn.images.map { image ->
            if (image.storageKey == null || image.pendingBytes != null || image.base64Data.isNotBlank()) {
                image
            } else {
                val bytes = container.sessionStore.readMessageImageBytes(image)
                if (bytes == null) {
                    updateVisibleSession(sid) {
                        it.copy(chatError = UiError(
                            title = Str.retryMissingImageTitle,
                            message = Str.retryMissingImageMessage,
                        ))
                    }
                    return
                }
                image.copy(storageKey = null, pendingBytes = bytes)
            }
        }
        if (_state.value.currentSessionId != sid || _state.value.route != retryRoute) return
        val session = container.sessionStore.getSession(sid) ?: return
        val boundary = messages.firstOrNull { it.id == session.context.throughMessageId }
        if (boundary != null && session.context.throughCreatedAtEpochMs == null) {
            container.sessionStore.updateSession(session.copy(context = session.context.copy(throughCreatedAtEpochMs = boundary.createdAtEpochMs)))
        }
        if (_state.value.currentSessionId != sid || _state.value.route != retryRoute) return
        container.sessionStore.replaceMessages(sid, turn.remainingMessages)
        if (_state.value.currentSessionId != sid || _state.value.route != retryRoute) {
            // A navigation during the write cancels preparation; keep the original failed turn.
            container.sessionStore.replaceMessages(sid, messages)
            return
        }
        if (turn.continuesAssistantId != null && session.origin == ConversationOrigin.Cloud) {
            retryPreparingSessions.remove(sid)
            continueLastResponse(turn.continuesAssistantId)
            return
        }
        saveComposerDraft(sid, org.agent567.android.domain.session.SessionDraft(turn.draft, retryImages))
        // 必须同时恢复图片；否则纯图重试会变成 no-op，图文重试会丢图
        _state.update {
            it.copy(
                draft = turn.draft,
                pendingImages = retryImages,
                chatError = null,
            )
        }
        retryPreparingSessions.remove(sid)
        sendMessage(retryPreviousTurn = true)
    }

    fun handleErrorAction(action: UiErrorAction) {
        when (action) {
            UiErrorAction.Retry -> {
                clearChatError()
                if (_state.value.route is AppRoute.Chat) retryLastError() else refreshCatalog()
            }
            UiErrorAction.ResumeRemoteTurn -> {
                clearChatError()
                _state.value.currentSessionId?.let { sid -> resumePendingRemoteTurn(sid) }
            }
            UiErrorAction.OpenPlan -> {
                clearChatError()
                openPlan()
            }
            UiErrorAction.ReLogin -> {
                clearChatError()
                viewModelScope.launch { forceLogout(keepLocalSessions = true) }
            }
            UiErrorAction.OpenSettings -> {
                clearChatError()
                openSettings()
            }
            UiErrorAction.OpenContext -> {
                clearChatError()
                setContextPanelOpen(true)
            }
            UiErrorAction.None -> clearChatError()
        }
    }

    private val resultInboxCoordinator by lazy {
        org.agent567.android.domain.followup.ResultInboxCoordinator(viewModelScope, container.resultInbox,
            container.sessionStore, container.remoteConversationGateway,
            running = { (streamJobs.keys + remoteRecoveryJobs.keys).toSet() },
            userId = { container.preferences.authUserId },
            canRefresh = { _state.value.mainAccessGranted && !_state.value.loggingOut })
    }
    val taskResults get() = resultInboxCoordinator.results
    val taskResultsNotice get() = resultInboxCoordinator.notice
    val taskResultsLoading get() = resultInboxCoordinator.loading
    fun openTaskResult(result: org.agent567.android.domain.followup.TaskResult) {
        val revision = authRevision
        viewModelScope.launch {
            try {
                val existing = container.sessionStore.sessions.value.firstOrNull {
                    if (result.deviceId == null) it.origin == ConversationOrigin.Cloud && it.id == result.sessionId
                    else it.remoteDeviceId == result.deviceId && it.remoteSessionId == result.sessionId
                }
                val session = existing ?: if (result.deviceId != null && container.remoteConversationGateway.devices.value.any {
                    it.id == result.deviceId && it.status == org.agent567.android.domain.device.DeviceStatus.Online
                }) container.sessionStore.createSession(title = result.title, origin = ConversationOrigin.Desktop,
                    remoteDeviceId = result.deviceId, remoteSessionId = result.sessionId) else error("Result destination unavailable")
                if (revision != authRevision || !session.isVisibleTo(container.preferences.authUserId)) return@launch
                openChat(session.id, if (result.deviceId == null) ChatSurface.Cloud else ChatSurface.Desktop, session.title, result.deviceId)
                resultInboxCoordinator.markRead(result.key)
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) { if (revision == authRevision) _state.update { it.copy(desktopSessionsError = Str.resultInboxFailed) } }
        }
    }

    val sessions =
        container.sessionStore.sessions
            .stateIn(viewModelScope, SharingStarted.Eagerly, emptyList())

    private suspend fun <T : Any> saveBeforeSending(
        sessionId: String?,
        source: AppRoute.Chat,
        revision: Long,
        save: suspend () -> T,
    ): T? {
        if (revision != authRevision) return null
        return try {
            save().takeIf { revision == authRevision }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            _state.update { current ->
                if (revision != authRevision || current.currentSessionId != sessionId ||
                    sessionId == null && current.route !== source
                ) current else current.copy(chatError = UiError(Str.outgoingSaveFailed, Str.outgoingSaveFailedHint, UiErrorAction.None))
            }
            null
        }
    }

    private fun attachFirstTurn(source: AppUiState, sessionId: String, revision: Long): Boolean {
        val route = source.route as AppRoute.Chat
        val current = _state.value
        if (current.route !== route || current.currentSessionId != null || authRevision != revision ||
            current.workspaceProjectId != source.workspaceProjectId
        ) {
            deleteEmptyDraftSessionOnExit(sessionId)
            return false
        }
        if (route == AppRoute.NewChat) {
            saveComposerDraft(sessionId, currentComposerDraft())
            entryDraftSessionId = sessionId
        }
        _state.update { it.copy(route = route.copy(sessionId = sessionId)) }
        attachSession(sessionId)
        return true
    }

    /** A retry can finish the transfer, but editing a new entry breaks the association. */
    private fun clearSentEntryDraft(sessionId: String) {
        if (entryDraftSessionId != sessionId) return
        saveComposerDraft(SessionStore.NEW_CHAT_DRAFT, SessionDraft())
        if (_state.value.draftKey == SessionStore.NEW_CHAT_DRAFT) restoreNewChat()
    }

    private fun matchesSentDraft(sessionId: String, source: AppUiState): Boolean {
        val latest = composerDrafts[sessionId] ?: return drafts[sessionId]?.let { it == source.draft } ?: true
        return latest.text == source.draft &&
            latest.images.map { it.id } == source.pendingImages.map { it.id } &&
            latest.files.map { it.id } == source.pendingFiles.map { it.id }
    }

    private fun restoreNewChat() {
        detachSessionMessages()
        val draft = composerDrafts[SessionStore.NEW_CHAT_DRAFT]
        _state.update {
            it.restoreDraftProject(draft?.workspaceProjectId).copy(
                currentSessionId = null, messages = emptyList(), localHistoryReady = true,
                draft = draft?.text.orEmpty(), pendingImages = draft?.images.orEmpty(), pendingFiles = draft?.files.orEmpty(),
                queuedInputs = emptyList(), chatError = null, isStreaming = false, streamingStatus = null,
                inputPredictions = emptyList(), inputPredictionLoading = false, contextBusy = false,
                draftHandoff = DraftHandoffState(), desktopHistoryLoading = false, pendingQuestion = null,
            )
        }
        if (draft == null) readComposerDraft(SessionStore.NEW_CHAT_DRAFT)
    }

    private fun AppUiState.restoreDraftProject(projectId: String?) =
        selectProject(projectId?.takeIf { id -> !workspaceLoaded || workspaceProjects.any { it.id == id } })

    private fun readComposerDraft(sessionId: String) {
        val revision = authRevision
        val owner = composerOwner()
        if (owner != null) draftReadJob = viewModelScope.launch {
            try {
                val restored = draftPersistence.withLock { container.sessionStore.getDraft(sessionId, owner) }
                if (authRevision != revision || composerOwner() != owner || _state.value.draftKey != sessionId) return@launch
                if (composerDrafts.containsKey(sessionId)) {
                    val present = _state.value.queuedInputs.mapTo(mutableSetOf()) { it.id }
                    val pending = restored.queue.filterNot { it.id in present }
                    if (pending.isNotEmpty()) {
                        _state.update { it.copy(queuedInputs = it.queuedInputs + pending) }
                        persistCurrentDraft()
                    }
                    return@launch
                }
                composerDrafts[sessionId] = restored
                drafts[sessionId] = restored.text
                _state.update {
                    val state = if (sessionId == SessionStore.NEW_CHAT_DRAFT) it.restoreDraftProject(restored.workspaceProjectId) else it
                    state.copy(draft = restored.text, pendingImages = restored.images, pendingFiles = restored.files, queuedInputs = restored.queue)
                }
            } catch (error: CancellationException) { throw error }
            catch (_: Throwable) {
                if (authRevision == revision && _state.value.draftKey == sessionId) _state.update {
                    it.copy(chatError = UiError(Str.draftRestoreFailed, Str.draftRestoreFailedHint, UiErrorAction.None))
                }
            }
        }
    }

    private fun attachSession(
        sessionId: String,
        clearPendingImages: Boolean = true,
    ) {
        val reattachingStream = _state.value.currentSessionId != sessionId && streamJobs[sessionId]?.isActive == true
        if (_state.value.currentSessionId != sessionId) stopQuestionObservation()
        messagesCollectJob?.cancel()
        draftReadJob?.cancel()
        val cachedDraft = composerDrafts[sessionId]
        val draft = cachedDraft?.text ?: drafts[sessionId].orEmpty()
        val session = container.sessionStore.sessions.value.firstOrNull { it.id == sessionId }
        if (session != null && session.assistantOwnerId == null && sessionId != newPhoneDraft?.id) {
            rememberOrdinaryChat(sessionId)
        }
        val workspaceProjectId = if (session?.origin == ConversationOrigin.Cloud) {
            session.workspaceProjectId
        } else {
            _state.value.workspaceProjectId
        }
        _state.update {
            val switching = it.currentSessionId != sessionId
            val workspaceBindingChanged = switching || it.workspaceProjectId != workspaceProjectId
            it.copy(
                currentSessionId = sessionId,
                queuedInputs = cachedDraft?.queue.orEmpty(),
                desktopModels = if (switching) emptyList() else it.desktopModels,
                desktopSelectedModelId = it.desktopSelectedModelId.takeUnless { switching },
                desktopModelUnavailable = !switching && it.desktopModelUnavailable,
                desktopReasoningSupported = !switching && it.desktopReasoningSupported,
                reasoningSaving = !switching && it.reasoningSaving,
                modelPickerNotice = it.modelPickerNotice.takeUnless { switching },
                desktopCatalogLoading = !switching && it.desktopCatalogLoading,
                desktopHistoryLoading = !switching && it.desktopHistoryLoading,
                draftHandoff = if (switching) DraftHandoffState() else it.draftHandoff,
                workspaceProjectId = workspaceProjectId,
                workspaceFiles = if (workspaceBindingChanged || workspaceProjectId == null) emptyList() else it.workspaceFiles,
                workspaceFilePath = if (workspaceBindingChanged || workspaceProjectId == null) null else it.workspaceFilePath,
                workspaceEditor = if (workspaceBindingChanged || workspaceProjectId == null) null else it.workspaceEditor,
                workspacePreviewOpen = !workspaceBindingChanged && workspaceProjectId != null && it.workspacePreviewOpen,
                messages = if (switching) emptyList() else it.messages,
                localHistoryReady = !switching && it.localHistoryReady,
                chatError = null,
                draft = draft,
                contextBusy = sessionId in contextOperations,
                isStreaming = isSessionBusy(sessionId),
                streamingStatus = streamStatuses[sessionId],
                inputPredictions = if (draft.isBlank()) inputPredictionsBySession[sessionId].orEmpty() else emptyList(),
                inputPredictionLoading = sessionId in inputPredictionLoadingSessions && draft.isBlank(),
                pendingQuestion = it.pendingQuestion?.takeIf { question -> !switching && question.sessionId == sessionId },
                pendingImages = if (clearPendingImages) cachedDraft?.images.orEmpty() else it.pendingImages,
                pendingFiles = if (clearPendingImages) cachedDraft?.files.orEmpty() else it.pendingFiles,
            )
        }
        if (cachedDraft == null) readComposerDraft(sessionId)
        if (session?.origin == ConversationOrigin.Desktop && session.remoteSessionId != null) {
            watchDesktopQuestions(sessionId, session.remoteSessionId)
        }
        messagesCollectJob =
            viewModelScope.launch {
                if (reattachingStream && session?.origin == ConversationOrigin.Desktop && session.remoteSessionId != null) {
                    // Active streams skip history replacement. Read the live question without touching the streaming row.
                    launch {
                        try {
                            container.remoteConversationGateway.readDesktopSessionHistory(sessionId, session.remoteSessionId)
                        } catch (cancelled: CancellationException) {
                            throw cancelled
                        } catch (_: Exception) {
                            // The existing stream and its reconnect handler still own this turn.
                        }
                    }
                }
                container.sessionStore.observeMessages(sessionId).collect { list ->
                    if (sessionId == newPhoneDraft?.id && list.isNotEmpty()) rememberOrdinaryChat(sessionId)
                    // The assistant already owns the expandable tool trace. Raw tool rows are for model replay.
                    val visible = list.filterNot { it.role == ChatRole.Tool }
                    val persistedPending = if (hasRemoteQuestionState) null else visible.cachedQuestion(sessionId)
                    _state.update { state ->
                        if (state.currentSessionId != sessionId) state else state.copy(
                            messages = visible,
                            localHistoryReady = true,
                            pendingQuestion = state.pendingQuestion?.takeIf { it.sessionId == sessionId }
                                ?: persistedPending ?: state.pendingQuestion,
                        )
                    }
                }
            }
        resumePendingRemoteTurn(sessionId)
    }

    private fun resumePendingRemoteTurn(sessionId: String) {
        if (isSessionBusy(sessionId)) return
        val cached = container.sessionStore.sessions.value.firstOrNull { it.id == sessionId }
        if (cached != null && (cached.origin != ConversationOrigin.Desktop || cached.pendingRemoteTurn == null)) return
        desktopHistoryJob?.cancel()
        val job = viewModelScope.launch(start = CoroutineStart.LAZY) {
            var recoveryTurnId: String? = null
            try {
                val session = container.sessionStore.getSession(sessionId) ?: return@launch
                val pending = session.pendingRemoteTurn ?: return@launch
                if (session.origin != ConversationOrigin.Desktop) return@launch
                recoveryTurnId = pending.turnId
                updateVisibleSession(sessionId) { it.copy(isStreaming = true, streamingStatus = "reconnecting", chatError = null) }
                var assistant = container.sessionStore.getMessages(sessionId)
                    .firstOrNull { it.id == pending.assistantMessageId }
                    ?: LocalMessage(
                        id = pending.assistantMessageId,
                        sessionId = sessionId,
                        role = ChatRole.Assistant,
                        content = "",
                        status = MessageStatus.Aborted,
                        createdAtEpochMs = pending.createdAtEpochMs,
                    )
                var remoteSessionId = pending.remoteSessionId?.takeIf(String::isNotBlank)
                    ?: session.remoteSessionId?.takeIf(String::isNotBlank)
                    ?: container.conversationRouter.resolvedRemoteSessionId(sessionId)?.takeIf(String::isNotBlank)
                var needsRemoteBinding = session.remoteSessionId.isNullOrBlank()
                var persistedStreaming = assistant.status == MessageStatus.Streaming
                var turnQuestion = assistant.pendingQuestion?.takeUnless { it.isSandboxApproval }
                var recoveryNeedsHistory = false
                var historyRequired = false
                var terminalStatus: MessageStatus? = null
                container.remoteConversationGateway
                    .recoverRemoteTurn(sessionId, pending.deviceId, remoteSessionId, pending.turnId)
                    .collect { event ->
                        when (event) {
                            is ChatStreamEvent.Snapshot -> {
                                val inputRevision = questionRevision
                                if (remoteSessionId == null) {
                                    remoteSessionId = event.remoteSessionId?.takeIf(String::isNotBlank)
                                        ?: throw RemoteTurnUnresolvedException(accepted = true)
                                }
                                if (needsRemoteBinding) {
                                    syncResolvedRemoteSessionMetadata(sessionId, pending.turnId, fetchTitle = false, recoveredRemoteId = remoteSessionId)
                                    needsRemoteBinding = false
                                }
                                historyRequired = event.historyRequired
                                recoveryNeedsHistory = recoveryNeedsHistory || event.truncated || historyRequired
                                if (historyRequired) {
                                    assistant = assistant.copy(
                                        content = assistant.content.removeSuffix(RECOVERY_TRUNCATION_NOTICE),
                                        awaitingDesktopHistory = true,
                                    )
                                    return@collect
                                }
                                turnQuestion = receiveSnapshotQuestion(sessionId, event, inputRevision, turnQuestion)
                                val contentText = buildString {
                                    append(event.text.take(MAX_ASSISTANT_MESSAGE_CHARS))
                                    if (event.truncated) append(RECOVERY_TRUNCATION_NOTICE)
                                }
                                assistant = assistant.copy(
                                    content = contentText,
                                    status = MessageStatus.Streaming,
                                    errorMessage = null,
                                    sources = org.agent567.android.core.model.normalizeChatSources(event.sources),
                                    toolEvents = event.tools.map { tool ->
                                        ToolTrace(
                                            tool.phase,
                                            tool.toolCallId,
                                            tool.toolName,
                                            tool.detail?.boundedForStorage(),
                                            tool.durationMs,
                                            tool.arguments?.boundedForStorage(),
                                            tool.result?.boundedForStorage(),
                                            tool.phaseLabel,
                                            textOffset = assistant.toolEvents.firstOrNull { it.toolCallId == tool.toolCallId }?.textOffset,
                                        )
                                    },
                                    thinking = event.thinking ?: assistant.thinking,
                                    usage = event.usage?.usage ?: assistant.usage,
                                    contextPercent = event.usage?.contextPercent ?: assistant.contextPercent,
                                    pendingQuestion = turnQuestion.forMessage(),
                                )
                                if (!persistedStreaming) {
                                    container.sessionStore.upsertMessage(assistant)
                                    persistedStreaming = true
                                } else {
                                    container.sessionStore.upsertStreamingMessage(assistant)
                                }
                                reconcileQuestionWrite(assistant.pendingQuestion)
                                if (event.state in setOf("completed", "error", "aborted")) {
                                    event.tools.flatMap { it.images }.takeIf { it.isNotEmpty() }?.let { refs ->
                                        fetchDesktopGeneratedImages(sessionId, assistant.id, remoteSessionId, refs)
                                    }
                                }
                                val nextStatus = when (event.state) {
                                    "completed" -> null
                                    "running" -> if (assistant.content.isNotEmpty()) "running" else "waiting_response"
                                    else -> event.state
                                }
                                updateVisibleSession(sessionId) {
                                    it.copy(
                                        isStreaming = true,
                                        streamingStatus = nextStatus,
                                        chatError = null,
                                    )
                                }
                            }
                            is ChatStreamEvent.State -> when (event.value) {
                                "reconnecting", "waiting_response", "thinking", "running", "retrying", "compacting", "preparing", "background" -> {
                                    if (event.value == "thinking" && !event.detail.isNullOrEmpty()) {
                                        assistant = assistant.copy(thinking = (assistant.thinking + event.detail).take(32_000))
                                        container.sessionStore.upsertStreamingMessage(assistant)
                                    }
                                    val mapped = if (event.value == "running" && assistant.content.isEmpty()) "waiting_response" else event.value
                                    updateVisibleSession(sessionId) { it.copy(isStreaming = true, streamingStatus = mapped) }
                                }
                                "error" -> {
                                    val failureDetail = event.detail ?: "桌面执行失败"
                                    clearTurnQuestion(sessionId, turnQuestion?.requestId)
                                    assistant = assistant.copy(
                                        status = MessageStatus.Error,
                                        errorMessage = failureDetail,
                                        pendingQuestion = null,
                                        processingDurationMs = elapsedSince(assistant.createdAtEpochMs),
                                    )
                                    container.sessionStore.upsertMessage(assistant)
                                    if (!historyRequired) clearPendingRemoteTurn(sessionId, pending.turnId)
                                    terminalStatus = MessageStatus.Error
                                    updateVisibleSession(sessionId) {
                                        it.copy(
                                            isStreaming = false,
                                            streamingStatus = null,
                                            chatError = UiError(
                                                title = "桌面执行失败",
                                                message = event.detail ?: "请在电脑端检查模型配置和运行日志后重试",
                                                action = UiErrorAction.Retry,
                                            ),
                                        )
                                    }
                                }
                                "aborted" -> {
                                    clearTurnQuestion(sessionId, turnQuestion?.requestId)
                                    assistant = assistant.copy(
                                        status = MessageStatus.Aborted,
                                        pendingQuestion = null,
                                        processingDurationMs = elapsedSince(assistant.createdAtEpochMs),
                                    )
                                    container.sessionStore.upsertMessage(assistant)
                                    if (!historyRequired) clearPendingRemoteTurn(sessionId, pending.turnId)
                                    terminalStatus = MessageStatus.Aborted
                                    updateVisibleSession(sessionId) {
                                        it.copy(isStreaming = false, streamingStatus = null)
                                    }
                                }
                                "completed" -> updateVisibleSession(sessionId) { it.copy(streamingStatus = null) }
                                else -> Unit
                            }
                            ChatStreamEvent.Done -> {
                                clearTurnQuestion(sessionId, turnQuestion?.requestId)
                                val finalStatus = if (terminalStatus == MessageStatus.Error) MessageStatus.Error else MessageStatus.Complete
                                assistant = assistant.copy(
                                    status = finalStatus,
                                    pendingQuestion = null,
                                    processingDurationMs = assistant.processingDurationMs ?: elapsedSince(assistant.createdAtEpochMs),
                                )
                                container.sessionStore.upsertMessage(assistant)
                                if (!historyRequired) clearPendingRemoteTurn(sessionId, pending.turnId)
                                terminalStatus = finalStatus
                                if (finalStatus == MessageStatus.Complete) {
                                    taskNotifications.finished(sessionId, assistant.images.isNotEmpty())
                                    updateVisibleSession(sessionId) {
                                        it.copy(isStreaming = false, streamingStatus = null, chatError = null)
                                    }
                                }
                            }
                            is ChatStreamEvent.Error -> throw event.exception
                            else -> Unit
                        }
                    }
                val currentPending = container.sessionStore.getSession(sessionId)?.pendingRemoteTurn
                if (terminalStatus == null && currentPending?.turnId == pending.turnId) {
                    clearTurnQuestion(sessionId, turnQuestion?.requestId)
                    assistant = assistant.copy(
                        status = MessageStatus.Complete,
                        pendingQuestion = null,
                        processingDurationMs = assistant.processingDurationMs ?: elapsedSince(assistant.createdAtEpochMs),
                    )
                    container.sessionStore.upsertMessage(assistant)
                    if (!historyRequired) clearPendingRemoteTurn(sessionId, pending.turnId)
                    updateVisibleSession(sessionId) {
                        it.copy(isStreaming = false, streamingStatus = null, chatError = null)
                    }
                }
                syncResolvedRemoteSessionMetadata(sessionId, pendingTurnId = null, fetchTitle = false, recoveredRemoteId = remoteSessionId)
                val historySessionId = remoteSessionId
                if (recoveryNeedsHistory && historySessionId != null && _state.value.currentSessionId == sessionId) {
                    loadDesktopSessionDetail(sessionId, historySessionId, pending.assistantMessageId, pending.turnId.takeIf { historyRequired })
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Throwable) {
                if (error is RemoteTurnUnresolvedException && error.accepted && error.remoteSessionId != null && recoveryTurnId != null) {
                    syncResolvedRemoteSessionMetadata(sessionId, recoveryTurnId, fetchTitle = false, recoveredRemoteId = error.remoteSessionId)
                }
                val uiError = if (error is RemoteTurnUnresolvedException) ErrorMapper.from(error) else UiError(
                    Str.remoteTurnUnconfirmedTitle,
                    error.message?.takeIf(String::isNotBlank) ?: Str.remoteTurnUnconfirmedMessage,
                    UiErrorAction.ResumeRemoteTurn,
                )
                updateVisibleSession(sessionId) {
                    it.copy(isStreaming = false, streamingStatus = null, chatError = uiError)
                }
            } finally {
                if (remoteRecoveryJobs[sessionId] === currentCoroutineContext()[Job]) {
                    remoteRecoveryJobs.remove(sessionId)
                    updateRunningSessions()
                }
            }
        }
        remoteRecoveryJobs[sessionId] = job
        updateRunningSessions()
        job.start()
    }

    private fun detachSessionMessages() {
        stopQuestionObservation()
        messagesCollectJob?.cancel()
        messagesCollectJob = null
        draftReadJob?.cancel()
    }

    private fun updateVisibleSession(sessionId: String, transform: (AppUiState) -> AppUiState) {
        _state.update { state -> if (state.currentSessionId == sessionId) transform(state) else state }
    }

    private suspend fun setSessionError(
        sessionId: String,
        error: Throwable,
        desktopOnly: Boolean = false,
        desktopPendingAction: UiErrorAction? = null,
    ) {
        val session = container.sessionStore.getSession(sessionId) ?: return
        if (desktopOnly && session.origin != ConversationOrigin.Desktop) return
        if (error is RemoteConversationException && session.origin != ConversationOrigin.Desktop) return
        val mapped = ErrorMapper.from(error)
        val uiError = if (desktopPendingAction != null && mapped.action == UiErrorAction.Retry) {
            mapped.copy(action = desktopPendingAction)
        } else mapped
        if (session.origin == ConversationOrigin.Cloud) {
            org.agent567.android.core.error.recordChatFailure(org.agent567.android.core.error.ChatFailureStage.Chat, error)
        }
        updateVisibleSession(sessionId) { it.copy(chatError = uiError) }
    }

    private fun isSessionBusy(sessionId: String): Boolean =
        streamJobs[sessionId]?.isCompleted == false || remoteRecoveryJobs[sessionId]?.isActive == true

    private fun updateRunningSessions() {
        _state.update { it.copy(runningSessionIds = (streamJobs.keys + remoteRecoveryJobs.keys).toSet()) }
    }

    private suspend fun syncResolvedRemoteSessionMetadata(
        localSessionId: String,
        pendingTurnId: String?,
        fetchTitle: Boolean,
        recoveredRemoteId: String? = null,
    ): String? {
        val session = container.sessionStore.getSession(localSessionId) ?: return null
        if (session.origin != ConversationOrigin.Desktop) return null
        if (pendingTurnId != null && session.pendingRemoteTurn?.turnId != pendingTurnId) return null
        val remoteId = session.remoteSessionId?.takeIf(String::isNotBlank)
            ?: recoveredRemoteId
            ?: container.conversationRouter.resolvedRemoteSessionId(localSessionId)
            ?: return null
        val pendingUpdated = session.pendingRemoteTurn?.let { current ->
            if (pendingTurnId != null && current.turnId == pendingTurnId && current.remoteSessionId.isNullOrBlank()) {
                current.copy(remoteSessionId = remoteId)
            } else current
        }
        val syncedTitle = if (fetchTitle && !session.titleManuallyEdited) {
            session.remoteDeviceId?.let { deviceId ->
                runCatching {
                    container.remoteConversationGateway.listDesktopSessions(deviceId)
                        ?.firstOrNull { it.id == remoteId }?.title
                }.getOrNull()
            }?.takeIf { it.isNotBlank() }
        } else null
        val nextTitle = syncedTitle ?: session.title
        if (session.remoteSessionId != remoteId || pendingUpdated != session.pendingRemoteTurn || nextTitle != session.title) {
            container.sessionStore.updateSession(
                session.copy(
                    remoteSessionId = remoteId,
                    pendingRemoteTurn = pendingUpdated,
                    title = nextTitle,
                ),
            )
        }
        if (session.remoteSessionId.isNullOrBlank()) watchDesktopQuestions(localSessionId, remoteId)
        return remoteId
    }

    private suspend fun clearPendingRemoteTurn(sessionId: String, turnId: String?) {
        if (turnId == null) return
        val session = container.sessionStore.getSession(sessionId) ?: return
        if (session.pendingRemoteTurn?.turnId == turnId) {
            container.sessionStore.updateSession(session.copy(pendingRemoteTurn = null))
        }
    }

    private suspend fun updateVisibleDesktopSession(sessionId: String, transform: (AppUiState) -> AppUiState) {
        val session = container.sessionStore.getSession(sessionId) ?: return
        if (session.origin != ConversationOrigin.Desktop) return
        updateVisibleSession(sessionId, transform)
    }

    private fun setStreamStatus(sessionId: String, status: String?) {
        if (streamStatuses[sessionId] == status && (_state.value.currentSessionId != sessionId || _state.value.streamingStatus == status)) return
        if (status == null) streamStatuses.remove(sessionId) else streamStatuses[sessionId] = status
        updateVisibleSession(sessionId) { it.copy(streamingStatus = status) }
    }

    private fun cancelStream(sessionId: String) {
        contextOperations.remove(sessionId)?.cancel()
        streamJobs[sessionId]?.cancel()
        remoteRecoveryJobs.remove(sessionId)?.cancel()
        updateRunningSessions()
        streamStatuses.remove(sessionId)
        updateVisibleSession(sessionId) { it.copy(isStreaming = false, streamingStatus = null) }
    }

    private fun cancelAllStreams() {
        activeQueueIds.clear()
        contextReadJob?.cancel()
        contextOperations.values.toList().forEach(Job::cancel)
        contextOperations.clear()
        remoteRecoveryJobs.values.toList().forEach(Job::cancel)
        remoteRecoveryJobs.clear()
        val jobs = streamJobs.values.toList()
        streamJobs.clear()
        updateRunningSessions()
        streamStatuses.clear()
        jobs.forEach(Job::cancel)
        _state.update { it.copy(isStreaming = false, streamingStatus = null, contextBusy = false) }
    }

    private fun AppUiState.selectedConversationModel(): LlmModel? {
        if (isImageOnlyGroup(active567Group)) return null
        val selected = models.firstOrNull { selectedModelId == null || it.id == selectedModelId }
        return selected?.takeIf { it.outputKind().supportsChat }
    }

    private fun currentModel(): LlmModel? = _state.value.run {
        selectedConversationModel()?.let { container.client.models.resolveContext(it, active567Group) }
    }

    private fun showNoModelError() {
        _state.update {
            it.copy(
                chatError =
                    UiError(
                        title = Str.noModels,
                        message = Str.noModelsHint,
                        action = UiErrorAction.OpenPlan,
                    ),
            )
        }
    }

    private fun resolveModelId(preferred: String?, models: List<LlmModel>): String? {
        if (models.isEmpty()) return null
        if (preferred != null && models.any { it.id == preferred }) return preferred

        val sorted = models.sortedWith(compareByDescending<LlmModel> { model ->
            val id = model.id.lowercase()
            when {
                id == "gemini-3.8-flash-high" -> 120
                id.contains("3.8") -> 100
                id.contains("3.7") -> 95
                id.contains("3.5") -> 90
                id.contains("3-") || id.contains("3.") -> 85
                id.contains("2.5") -> 80
                id.contains("2.0") || id.contains("2-") -> 75
                id.contains("4o") -> 70
                id.contains("r1") || id.contains("reasoner") -> 65
                id.contains("deepseek") -> 60
                else -> 10
            }
        })
        return sorted.first().id
    }

    private fun newMessageId(): String =
        "${nowEpochMs().toString(16)}-${Random.nextInt(0, Int.MAX_VALUE).toString(16)}"

    private fun newRemoteTurnId(): String = "mobile_${newMessageId()}"
}

private fun elapsedSince(startedAtEpochMs: Long): Long = (nowEpochMs() - startedAtEpochMs).coerceAtLeast(0L)

private suspend fun <T> catalogOrNull(read: suspend () -> T): T? = try { read() }
catch (e: CancellationException) { throw e }
catch (_: Exception) { null }
