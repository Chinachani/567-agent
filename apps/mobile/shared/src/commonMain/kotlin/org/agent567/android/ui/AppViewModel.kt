package org.agent567.android.ui

import org.agent567.android.AppVersion

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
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
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi
import org.agent567.android.app.AppContainer
import org.agent567.android.app.ThemeMode
import org.agent567.android.data.session.SessionMigrationBackup
import org.agent567.android.core.model.ChatRole
import org.agent567.android.core.model.AssistantReplayState
import org.agent567.android.core.model.ChatMessage
import org.agent567.android.core.model.ChatStreamEvent
import org.agent567.android.core.model.LlmModel
import org.agent567.android.core.model.SubscriptionStatus
import org.agent567.android.core.model.TokenUsage
import org.agent567.android.core.model.User
import org.agent567.android.core.net.NetworkAvailability
import org.agent567.android.core.net.ChatNetworkLostException
import org.agent567.android.core.net.isChatNetworkLoss
import org.agent567.android.core.net.RefreshOutcome
import kotlinx.coroutines.withTimeout
import org.agent567.android.domain.chat.MobileContextException
import org.agent567.android.domain.remote.connection.RemoteRequestException
import kotlinx.coroutines.TimeoutCancellationException
import org.agent567.android.domain.chat.MobileContextManager
import org.agent567.android.domain.session.ChatContextSnapshot
import org.agent567.android.domain.chat.prepareRetryTurn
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
import org.agent567.android.domain.session.SessionStore
import org.agent567.android.domain.session.nowEpochMs
import org.agent567.android.data.session.MigrationBackupTooLargeException
import org.agent567.android.ui.i18n.Str
import org.agent567.android.domain.session.PendingFileAttachment
import org.agent567.android.domain.session.MessageFileAttachment
import org.agent567.android.ui.media.MAX_MESSAGE_IMAGE_TOTAL_BYTES
import org.agent567.android.ui.media.MAX_MESSAGE_FILE_COUNT
import org.agent567.android.ui.media.MAX_MESSAGE_FILE_TOTAL_BYTES
import org.agent567.android.ui.media.MAX_PICKED_IMAGE_COUNT
import org.agent567.android.ui.media.byteSize
import org.agent567.android.ui.media.pickedByteSize
import org.agent567.android.ui.chat.toolActivityLabel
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
import kotlin.random.Random

data class AppUiState(
    val bootstrapped: Boolean = false,
    val mainAccessGranted: Boolean = false,
    val route: AppRoute = AppRoute.Boot,
    val mainTab: MainTab = MainTab.Home,
    val themeMode: ThemeMode = ThemeMode.System,
    val autoResumeLastSession: Boolean = true,
    val motionEnabled: Boolean = true,
    val inputPredictionEnabled: Boolean = true,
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
    val desktopServiceRoute: String? = null,
    val desktopServiceRouteSessionId: String? = null,
    val currentSessionId: String? = null,
    val messages: List<LocalMessage> = emptyList(),
    val draft: String = "",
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
    val groupWizardOpen: Boolean = false,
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
    val remoteError: UiError? = null,
    val sessionDeletionError: UiError? = null,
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
    val discoverChannelIndex: Int = 0,
    /** New conversations start in the phone-direct channel. Desktop pairing remains selectable. */
    val newConversationChannelIndex: Int = 1,
    val devices: List<DesktopDevice> = emptyList(),
    val toolboxAbilities: List<RemoteToolboxAbility> = emptyList(),
    val toolboxLoading: Boolean = false,
    val toolboxError: String? = null,
    val toolboxQuery: String = "",
    val remoteDesktopSessions: List<RemoteDesktopSessionSummary> = emptyList(),
    val desktopHistoryLoading: Boolean = false,
    val pendingQuestion: PendingQuestion? = null,
    val isQuestionSubmitting: Boolean = false,
    val draftHandoff: DraftHandoffState = DraftHandoffState(),
)

private data class PreferenceSnapshot(
    val theme: ThemeMode,
    val server: String,
    val autoResume: Boolean,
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
                autoResumeLastSession = container.preferences.autoResumeLastSession.value,
                motionEnabled = container.preferences.motionEnabled.value,
                inputPredictionEnabled = container.preferences.inputPredictionEnabled.value,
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
    private var pairingRestoreJob: Job? = null
    private var pairingConnectJob: Job? = null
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
        viewModelScope.launch {
            val session = container.sessionStore.getSession(sessionId) ?: return@launch
            openChat(session.id, if (session.origin == ConversationOrigin.Desktop) ChatSurface.Desktop else ChatSurface.Cloud, session.title, session.remoteDeviceId)
        }
    }

    /** System sharing is a scoped draft operation; it never submits a prompt. */
    fun openSharedText(text: String, targetSessionId: String? = null) = openSharedContent(
        org.agent567.android.domain.session.SharedDraftContent("text", text, epoch = container.sharedContentEpoch.value, targetSessionId = targetSessionId))

    private val sharedContentQueue = ArrayDeque<org.agent567.android.domain.session.SharedDraftContent>()

    fun openSharedContent(content: org.agent567.android.domain.session.SharedDraftContent) {
        if (_state.value.loggingOut || content.epoch != container.sharedContentEpoch.value) return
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
                if (targetSessionId != null && target == null) error("Missing destination")
                if (authRevision != revision || composerOwner() != owner) return@launch
                val prior = target?.let { destination ->
                    if (_state.value.currentSessionId == destination.id) org.agent567.android.domain.session.SessionDraft(_state.value.draft, _state.value.pendingImages, _state.value.pendingFiles)
                    else composerDrafts[destination.id] ?: draftPersistence.withLock { container.sessionStore.getDraft(destination.id, owner) }
                } ?: org.agent567.android.domain.session.SessionDraft()
                if (authRevision != revision || composerOwner() != owner) return@launch
                val latest = target?.let { destination ->
                    if (_state.value.currentSessionId == destination.id) org.agent567.android.domain.session.SessionDraft(_state.value.draft, _state.value.pendingImages, _state.value.pendingFiles)
                    else composerDrafts[destination.id] ?: prior
                } ?: prior
                val files = latest.files + content.files
                if (files.size > MAX_MESSAGE_FILE_COUNT || files.sumOf { it.bytes.size.toLong() } > MAX_MESSAGE_FILE_TOTAL_BYTES || files.any { it.bytes.size !in 1..org.agent567.android.ui.media.MAX_MESSAGE_FILE_BYTES }) {
                    _state.update { it.copy(sharedContentError = Str.shareFileLimit) }; return@launch
                }
                val text = listOf(latest.text, content.text).filter { it.isNotBlank() }.joinToString("\n\n")
                if (text.length > org.agent567.android.domain.session.MAX_SHARED_TEXT_CHARACTERS) { _state.update { it.copy(sharedContentError = Str.shareFileLimit) }; return@launch }
                if (target == null) {
                    val model = currentModel() ?: _state.value.models.firstOrNull()
                    target = container.sessionStore.createSession(title = SessionStore.DEFAULT_TITLE, modelId = model?.id, modelName = model?.name)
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
    private val retryPreparingSessions = mutableSetOf<String>()
    private val remoteImageFetches = mutableSetOf<String>()
    private val streamStatuses = mutableMapOf<String, String>()
    private var messagesCollectJob: Job? = null
    private var desktopSessionsJob: Job? = null
    private var desktopHistoryJob: Job? = null
    private val inputPredictionJobs = mutableMapOf<String, Job>()
    private val inputPredictionsBySession = mutableMapOf<String, List<String>>()
    private val inputPredictionLoadingSessions = mutableSetOf<String>()
    private val desktopSessionModelJobs = mutableMapOf<String, Deferred<Pair<String, RemoteSessionModelCatalog>?>>()
    private val drafts = mutableMapOf<String, String>()
    private val composerDrafts = mutableMapOf<String, org.agent567.android.domain.session.SessionDraft>()
    private val draftPersistence = Mutex()
    private var draftReadJob: Job? = null

    private fun composerOwner(): String? = container.preferences.authUserId.takeIf { it > 0 }?.toString()
        ?: if (container.tokenStore.accessToken == null) container.preferences.remotePairingId?.let { "paired:$it" } ?: "local" else null

    private val draftWriter = ComposerDraftWriter(viewModelScope,
        write = { sid, owner, snapshot -> draftPersistence.withLock { container.sessionStore.saveDraft(sid, owner, snapshot) } },
        report = { sid, owner, snapshot, saved ->
            if (owner == composerOwner() && composerDrafts[sid] === snapshot) {
                if (_state.value.currentSessionId == sid) {
                    if (!saved) _state.update { it.copy(chatError = UiError(Str.draftSaveFailed, Str.draftSaveFailedHint, UiErrorAction.None)) }
                    else if (_state.value.chatError?.title in listOf(Str.draftSaveFailed, Str.draftAccountPending)) _state.update { it.copy(chatError = null) }
                } else if (saved) composerDrafts.remove(sid)
            }
        },
    )

    fun flushComposerDrafts() { draftWriter.flush() }

    private fun persistCurrentDraft(immediate: Boolean = true) {
        val state = _state.value
        val sid = state.currentSessionId ?: return
        saveComposerDraft(sid, org.agent567.android.domain.session.SessionDraft(state.draft, state.pendingImages, state.pendingFiles), immediate)
    }

    private fun saveComposerDraft(sid: String, draft: org.agent567.android.domain.session.SessionDraft, immediate: Boolean = true) {
        composerDrafts[sid] = draft
        drafts[sid] = draft.text
        val owner = composerOwner() ?: run {
            _state.update { it.copy(chatError = UiError(Str.draftAccountPending, Str.draftAccountPendingHint, UiErrorAction.None)) }
            return
        }
        draftWriter.submit(sid, owner, draft, immediate)
    }
    private var pendingLoginAction: PendingLoginAction? = null
    private var pendingNewChatDraft = ""

    init {
        viewModelScope.launch {
            _state.map { it.user?.id }.distinctUntilChanged().collect { id ->
                if (id != null && id > 0) {
                    val sid = _state.value.currentSessionId
                    if (sid != null) {
                        if (composerDrafts.containsKey(sid)) persistCurrentDraft()
                        else attachSession(sid, clearPendingImages = false)
                    }
                }
            }
        }
        viewModelScope.launch {
            var wasUnavailable = false
            container.networkAvailability.collect { availability ->
                if (availability == NetworkAvailability.Available && wasUnavailable) {
                    if (!container.remoteConversationGateway.retryConnection()) restorePairedDesktopConnection()
                }
                wasUnavailable = availability == NetworkAvailability.Unavailable
                if (availability == NetworkAvailability.Unavailable) {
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
                container.preferences.autoResumeLastSession,
                container.preferences.motionEnabled,
                container.preferences.confirmBeforeDelete,
            ) { theme, server, autoResume, motion, confirmDelete ->
                PreferenceSnapshot(theme, server, autoResume, motion, confirmDelete)
            }
                .collect { preferences ->
                    _state.update {
                        it.copy(
                            themeMode = preferences.theme,
                            serverUrl = preferences.server,
                            autoResumeLastSession = preferences.autoResume,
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
                if (epoch > 0) {
                    forceLogout(keepLocalSessions = true, message = "登录已失效，请重新登录")
                }
            }
        }
        viewModelScope.launch {
            var hadOnlineDevice = container.remoteConversationGateway.devices.value.any {
                it.status == org.agent567.android.domain.device.DeviceStatus.Online
            }
            var onlineDeviceIds = container.remoteConversationGateway.devices.value
                .filter { it.status == org.agent567.android.domain.device.DeviceStatus.Online }
                .mapTo(mutableSetOf()) { it.id }
            container.remoteConversationGateway.devices.collect { devices ->
                val tracked = mutableSetOf<String>()
                val onlineDevices = devices.filter { it.status == org.agent567.android.domain.device.DeviceStatus.Online }
                val currentOnlineDeviceIds = onlineDevices.mapTo(mutableSetOf()) { it.id }
                val newlyOnlineDeviceIds = currentOnlineDeviceIds - onlineDeviceIds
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
                _state.update { it.copy(devices = devices) }
                val hasOnlineDevice = devices.any { it.status == org.agent567.android.domain.device.DeviceStatus.Online }
                if (hasOnlineDevice) {
                    _state.update { it.copy(desktopSessionsError = null) }
                }
                if (!hadOnlineDevice && hasOnlineDevice && _state.value.sessionFilterIndex == 1) {
                    loadDesktopSessions()
                }
                val visibleSessionId = _state.value.currentSessionId
                if (visibleSessionId != null && newlyOnlineDeviceIds.isNotEmpty() && !isSessionBusy(visibleSessionId)) {
                    val visibleSession = container.sessionStore.sessions.value.firstOrNull { it.id == visibleSessionId }
                    val pending = visibleSession?.pendingRemoteTurn
                    if (
                        pending != null &&
                        pending.deviceId in newlyOnlineDeviceIds &&
                        (_state.value.route as? AppRoute.Chat)?.sessionId == visibleSessionId
                    ) {
                        resumePendingRemoteTurn(visibleSessionId)
                    }
                }
                onlineDeviceIds = currentOnlineDeviceIds
                hadOnlineDevice = hasOnlineDevice
            }
        }
        bootstrap()
    }

    private fun bootstrap() {
        viewModelScope.launch {
            val savedGroup = container.preferences.active567Group
            val savedImageGroup = container.preferences.activeImageGroup
            val savedImageModel = container.preferences.activeImageModel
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
                    quota = (container.preferences.authQuotaUsd * 500000.0 + 0.5).toLong(),
                    quotaUsd = container.preferences.authQuotaUsd,
                )
            } else {
                null
            }

            val initialCachedModels = cachedModels(savedGroup)
            val initialImages = cachedImageModels(savedImageGroup)
            val initialSelected = resolveModelId(container.preferences.lastModelId, initialCachedModels)
                ?: initialCachedModels.firstOrNull()?.id

            _state.update {
                it.copy(
                    active567Group = savedGroup,
                    available567Groups = container.preferences.cachedGroups,
                    activeImageGroup = savedImageGroup,
                    activeImageModel = if (savedImageGroup == null) null else savedImageModel ?: initialImages.firstOrNull(),
                    availableImageModels = initialImages,
                    imageGroupModelIds = savedImageGroup?.let { container.preferences.getCachedGroupModels(it) }.orEmpty(),
                    imageGenEnabled = savedImageEnabled,
                    chatSelectionRemoved = container.preferences.catalogChange(false),
                    imageSelectionRemoved = container.preferences.catalogChange(true),
                    user = cachedUser,
                    models = initialCachedModels,
                    selectedModelId = initialSelected,
                )
            }
            val token = container.tokenStore.accessToken ?: container.preferences.authToken
            val refreshToken = container.tokenStore.refreshToken ?: container.preferences.authRefreshToken ?: token
            if (token.isNullOrBlank()) {
                val visited = container.preferences.welcomed
                _state.update {
                    it.copy(
                        bootstrapped = true,
                        mainAccessGranted = visited,
                        route = if (visited) AppRoute.Main(MainTab.Home) else AppRoute.Welcome,
                    )
                }
                restorePendingQuestion()
                restorePairedDesktopConnection()
                return@launch
            }
            if (container.tokenStore.accessToken.isNullOrBlank() || container.tokenStore.refreshToken.isNullOrBlank()) {
                container.client.auth.installSession(token, refreshToken ?: token)
            }
            if (container.preferences.authToken.isNullOrBlank()) {
                container.preferences.authToken = token
            }
            if (container.preferences.authRefreshToken.isNullOrBlank() && !refreshToken.isNullOrBlank()) {
                container.preferences.authRefreshToken = refreshToken
            }
            // Reuse the persisted session. Authenticated API calls refresh tokens through
            // TokenRefresher, which only falls back to account login after refresh rejection.
            loadWorkspace(openLastSession = container.preferences.autoResumeLastSession.value)
            restorePairedDesktopConnection()
        }
    }

    private suspend fun loadWorkspace(openLastSession: Boolean) {
        container.preferences.welcomed = true
        val lastSessionId = container.preferences.lastSessionId
        val lastSession = if (openLastSession && lastSessionId != null) {
            container.sessionStore.getSession(lastSessionId)
        } else {
            null
        }
        val route = lastSession?.let { session ->
            AppRoute.Chat(
                sessionId = session.id,
                surface = if (session.origin == ConversationOrigin.Desktop) ChatSurface.Desktop else ChatSurface.Cloud,
                title = session.title,
                deviceId = session.remoteDeviceId,
            )
        } ?: AppRoute.Main(MainTab.Home)

        _state.update {
            it.copy(
                bootstrapped = true,
                mainAccessGranted = true,
                route = route,
                currentSessionId = lastSession?.id,
                catalogLoading = true,
            )
        }
        if (lastSession != null) attachSession(lastSession.id)
        restorePendingQuestion()

        workspaceJob?.cancel()
        val client = container.client
        val revision = authRevision
        workspaceJob = viewModelScope.launch(org.agent567.android.app.RequestClientContext(client)) {
            refreshGroupCatalog()
            refreshWorkspaceSnapshot(client, revision)
        }
    }

    private fun isCurrentAccount(client: org.agent567.android.core.Agent567Client, revision: Long): Boolean {
        return authRevision == revision && container.client === client && container.tokenStore.accessToken != null
    }

    private suspend fun refreshWorkspaceSnapshot(client: org.agent567.android.core.Agent567Client, revision: Long) {
        try {
            if (!isCurrentAccount(client, revision)) return
            _state.update { it.copy(accountVerifying = true, accountVerificationMessage = null) }
            val user = try {
                client.auth.me()
            } catch (error: CancellationException) { throw error }
            catch (error: Exception) {
                if (isCurrentAccount(client, revision)) _state.update { it.copy(
                    accountVerifying = false,
                    accountVerificationMessage = if (error is org.agent567.android.core.error.Agent567Exception.Unauthorized)
                        "登录凭据暂时无法恢复，请在账号页重新验证登录" else Str.accountVerificationUnavailable,
                    catalogLoading = false,
                ) }
                return
            }
            if (!isCurrentAccount(client, revision)) return
            _state.update { it.copy(accountVerifying = false, accountVerificationMessage = null) }
            container.preferences.authUsername = user.nickname.ifBlank { user.username }
            container.preferences.authQuotaUsd = user.quotaUsd
            container.preferences.authUserId = user.id
            if (!isCurrentAccount(client, revision)) return
            _state.update { it.copy(user = user) }
            val sub = catalogOrNull { client.subscription.me() }
            if (isCurrentAccount(client, revision)) _state.update { it.copy(subscription = sub, subscriptionLoadFailed = sub == null) }
        } catch (error: CancellationException) { throw error }
        catch (t: Throwable) {
            if (!isCurrentAccount(client, revision)) return
            _state.update {
                it.copy(
                    catalogLoading = false,
                )
            }
        }
    }

    // Navigation events share the active read. A group choice cancels it and starts one for the new selection.
    private var groupCatalogJob: Job? = null
    private var groupCatalogClient: org.agent567.android.core.Agent567Client? = null
    private var groupCatalogRevision = -1L

    private fun cachedModels(group: String?): List<LlmModel> {
        if (group == null) return emptyList()
        val repository = container.client.models
        val cached = container.preferences.getCachedGroupModels(group).map { id -> org.agent567.android.core.model.groupCatalogModel(id, group) }
        return repository.conversationModels(cached).map { repository.resolveContext(it, group) }
    }

    private fun cachedImageModels(group: String?) = if (group == null) emptyList() else
        container.client.models.imageModels(container.preferences.getCachedGroupModels(group))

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
            if (!isCurrentAccount(client, revision)) return@launch
            val current = _state.value
            val chat = current.active567Group?.takeIf { groups == null || it in groups }
            val image = current.activeImageGroup?.takeIf { groups == null || it in groups }
            val cachedChat = if (chat == null) emptyList() else if (chat == current.active567Group) current.models else cachedModels(chat)
            val cachedImages = if (image == current.activeImageGroup) current.availableImageModels else cachedImageModels(image)
            if (groups != null) {
                container.preferences.cachedGroups = groups
                (current.available567Groups.keys + listOfNotNull(current.active567Group, current.activeImageGroup)).filterNot { it in groups }
                    .forEach { container.preferences.setCachedGroupModels(it, emptyList()) }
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
                imageGroupModelIds = if (image == current.activeImageGroup) it.imageGroupModelIds else image?.let { g -> container.preferences.getCachedGroupModels(g) }.orEmpty(),
                availableImageModels = cachedImages, activeImageModel = if (image == current.activeImageGroup) it.activeImageModel else chooseImage(null, cachedImages)) }
            if (image != current.activeImageGroup) container.preferences.activeImageModel = _state.value.activeImageModel
            val chatRead = async {
                if (chat == null) emptyList() else catalogOrNull {
                    client.models.refreshGroupModels(chat, chat in explicitGroups)
                }
            }
            val imageRead = if (image != null && image != chat) async { catalogOrNull { client.models.refreshGroupModels(image, image in explicitGroups) } } else null
            val groupModels = chatRead.await()
            if (!isCurrentAccount(client, revision) || _state.value.active567Group != chat) return@launch
            if (chat != null && groupModels != null) {
                container.preferences.setCachedGroupModels(chat, groupModels.map { it.id })
                val models = client.models.conversationModels(groupModels)
                val previous = _state.value.selectedModelId ?: container.preferences.lastModelId.takeIf { chatGroupRemoved == null && chat !in explicitGroups }
                val chosen = resolveModelId(previous, models)
                container.preferences.lastModelId = chosen
                val removed = previous?.takeIf { it != chosen && chatGroupRemoved == null }?.let { "模型「$it」" }
                if (removed != null) container.preferences.setCatalogChange(false, removed)
                _state.update { it.copy(models = models, selectedModelId = chosen, chatSelectionRemoved = removed ?: it.chatSelectionRemoved) }
            }
            _state.update { it.copy(catalogLoading = false, chatCatalogUnavailable = groupModels == null) }
            // Gateways without named drawing groups can still accept an explicitly configured image model.
            // Only a response for its own group proves that model was removed.
            val images = when { image == null -> null; image == chat -> groupModels; else -> imageRead?.await() }
            if (!isCurrentAccount(client, revision) || _state.value.activeImageGroup != image) return@launch
            if (images != null) {
                val allIds = images.map { it.id }
                if (image != null && image != chat) container.preferences.setCachedGroupModels(image, allIds)
                val ids = client.models.imageModels(allIds)
                val previous = _state.value.activeImageModel
                val chosen = chooseImage(previous, ids, allIds)
                container.preferences.activeImageModel = chosen
                val removed = previous?.takeIf { it != chosen && imageGroupRemoved == null }?.let { "绘图模型「$it」" }
                if (removed != null) container.preferences.setCatalogChange(true, removed)
                _state.update { it.copy(imageGroupModelIds = allIds, availableImageModels = ids, activeImageModel = chosen, imageSelectionRemoved = removed ?: it.imageSelectionRemoved) }
            }
            _state.update { it.copy(imageModelsLoading = false, imageCatalogUnavailable = image != null && images == null) }
        }
    }

    fun retryGroupCatalog() = refreshGroupCatalog()

    fun acknowledgeCatalogChange(image: Boolean) {
        container.preferences.setCatalogChange(image, null)
        _state.update { if (image) it.copy(imageSelectionRemoved = null) else it.copy(chatSelectionRemoved = null) }
    }

    fun openWelcome() {
        if (_state.value.loggingOut) return
        if (_state.value.route == AppRoute.Login) {
            pendingLoginAction = null
            pendingNewChatDraft = ""
        }
        navigate(AppRoute.Welcome)
    }

    fun loginForGroupSelection() {
        pendingLoginAction = PendingLoginAction.GroupSelection
        openLogin()
    }

    fun openLogin() { if (!_state.value.loggingOut) navigate(AppRoute.Login) }

    fun skipWelcome() {
        if (_state.value.loggingOut) return
        container.preferences.welcomed = true
        _state.update {
            it.copy(
                bootstrapped = true,
                mainAccessGranted = true,
                route = AppRoute.Main(MainTab.Home),
                mainTab = MainTab.Home,
                authError = null,
            )
        }
        restorePendingQuestion()
        restorePairedDesktopConnection()
    }

    /** 从本地消息恢复尚未回答的问题，让重启后仍能从主壳进入正确会话。 */
    private fun restorePendingQuestion() {
        viewModelScope.launch {
            var pending: PendingQuestion? = null
            for (session in container.sessionStore.sessions.value) {
                if (session.origin != ConversationOrigin.Desktop) continue
                pending = container.sessionStore.getMessages(session.id).asReversed().firstNotNullOfOrNull { it.pendingQuestion }
                if (pending != null) break
            }
            if (pending != null) _state.update { it.copy(pendingQuestion = pending) }
        }
    }

    fun openPlan() = navigate(AppRoute.Plan)

    fun openSettings() = navigate(AppRoute.Settings)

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
        if (tab == MainTab.Me) refreshGroupCatalog()
        _state.update {
            it.copy(
                mainTab = tab,
                route = AppRoute.Main(tab),
                authError = null,
            )
        }
    }

    fun setToolboxQuery(query: String) {
        _state.update { it.copy(toolboxQuery = query) }
    }

    fun refreshToolbox(deviceId: String? = null) {
        val devices = container.remoteConversationGateway.devices.value
        val device = devices.firstOrNull { it.id == deviceId && it.status == DeviceStatus.Online }
            ?: if (deviceId == null) devices.firstOrNull { it.status == DeviceStatus.Online } else null
        if (device == null) {
            _state.update { it.copy(toolboxAbilities = emptyList(), toolboxLoading = false, toolboxError = "请先连接一台电脑") }
            return
        }
        if (_state.value.toolboxLoading) return
        _state.update { it.copy(toolboxLoading = true, toolboxError = null) }
        viewModelScope.launch {
            try {
                val abilities = container.remoteConversationGateway.readDesktopToolbox(device.id)
                    ?: throw RemoteConversationException("电脑连接已断开，请重新连接后刷新")
                _state.update { it.copy(toolboxAbilities = abilities, toolboxLoading = false, toolboxError = null) }
            } catch (error: Throwable) {
                if (error is CancellationException) throw error
                _state.update { it.copy(toolboxLoading = false, toolboxError = ErrorMapper.from(error).message) }
            }
        }
    }

    fun installToolboxAbility(ability: RemoteToolboxAbility) {
        if (!ability.installable || ability.installed || ability.type !in setOf("skill", "plugin")) return
        val targetDeviceId = (_state.value.route as? AppRoute.DeviceCapabilities)?.deviceId
        val devices = container.remoteConversationGateway.devices.value
        val device = devices.firstOrNull { it.id == targetDeviceId && it.status == DeviceStatus.Online }
            ?: (if (targetDeviceId == null) devices.firstOrNull { it.status == DeviceStatus.Online } else null)
            ?: run {
                _state.update { it.copy(toolboxError = "请先连接一台电脑") }
                return
            }
        viewModelScope.launch {
            _state.update { it.copy(toolboxLoading = true, toolboxError = null) }
            try {
                container.remoteConversationGateway.installDesktopToolboxAbility(device.id, ability.type, ability.slug)
                    ?: throw RemoteConversationException("电脑连接已断开，请重新连接后重试")
                val abilities = container.remoteConversationGateway.readDesktopToolbox(device.id).orEmpty()
                _state.update { it.copy(toolboxAbilities = abilities, toolboxLoading = false, toolboxError = null) }
            } catch (error: Throwable) {
                if (error is CancellationException) throw error
                _state.update { it.copy(toolboxLoading = false, toolboxError = ErrorMapper.from(error).message) }
            }
        }
    }

    fun openDeviceDetail(deviceId: String) {
        val capabilities = _state.value.route as? AppRoute.DeviceCapabilities
        navigate(AppRoute.DeviceDetail(deviceId, capabilities?.takeIf { it.deviceId == deviceId }?.fromChat))
    }

    fun viewChatComputer() {
        val chat = _state.value.route as? AppRoute.Chat ?: return
        if (chat.surface != ChatSurface.Desktop) return
        val deviceId = chat.deviceId ?: container.sessionStore.sessions.value.firstOrNull { it.id == chat.sessionId }?.remoteDeviceId ?: return
        navigate(AppRoute.DeviceDetail(deviceId, fromChat = chat))
    }

    fun openDeviceCapabilities(deviceId: String) {
        val detail = _state.value.route as? AppRoute.DeviceDetail
        navigate(AppRoute.DeviceCapabilities(deviceId, detail?.takeIf { it.deviceId == deviceId }?.fromChat))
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
        val invite = parsePairingInvite(target)
        if (invite == null) {
            _state.update {
                it.copy(route = AppRoute.Welcome, remoteError = UiError(Str.invalidPairingInvite, Str.invalidPairingInviteHint))
            }
            return
        }
        connectDesktop(target, invite)
    }

    fun connectDesktop(target: String) {
        val value = target.trim()
        if (value.startsWith("agent567://") || value.startsWith("vetta://")) handlePairingInvite(value)
        else connectDesktop(value, invite = null)
    }

    private fun connectDesktop(target: String, invite: PairingInvite?) {
        val previousRestore = pairingRestoreJob
        if (_state.value.remoteConnecting && previousRestore == null) return
        pairingRestoreJob = null
        previousRestore?.cancel()
        val routeBeforeConnect = _state.value.route
        _state.update { it.copy(remoteConnecting = true, remoteError = null) }
        val connect = viewModelScope.launch(start = CoroutineStart.LAZY) {
            try {
                previousRestore?.join()
                val connected = if (invite == null) container.remoteConversationGateway.connect(target) else {
                    val saved = container.preferences.pairedDesktop?.takeIf { it.invite.pairingId == invite.pairingId }
                    val pending = container.preferences.pendingDesktopPairing?.takeIf { it.invite.pairingId == invite.pairingId }
                    val existing = saved ?: pending
                    val updated = existing?.refreshAddresses(invite)
                    if (existing != null && updated == null) throw RemotePairingIdentityChanged()
                    if (updated == null && invite.bootstrapSecret == null) {
                        showRemoteConnectError(Str.remoteResumeInviteNeedsPairing)
                        return@launch
                    }
                    val credentials = updated ?: PairedDesktopCredentials.enroll(invite).also {
                        // The relay can bind this secret before the first hello acknowledgement arrives.
                        container.preferences.pendingDesktopPairing = it
                    }
                    connectPairedDesktop(credentials, resumeFirst = updated != null)
                }
                if (!connected) {
                    showRemoteConnectError(Str.remoteConnectFailedHint)
                    return@launch
                }
                container.preferences.welcomed = true
                _state.update { it.copy(mainAccessGranted = true) }
                val device = container.remoteConversationGateway.devices.value.firstOrNull()
                when {
                    routeBeforeConnect is AppRoute.Chat -> Unit
                    (routeBeforeConnect is AppRoute.Welcome ||
                        routeBeforeConnect is AppRoute.Main && routeBeforeConnect.tab == MainTab.Discover) && device != null ->
                        openDeviceDetail(device.id)
                    routeBeforeConnect is AppRoute.Welcome -> navigate(AppRoute.Main(MainTab.Discover))
                }
            } catch (error: Throwable) {
                if (error is CancellationException) throw error
                showRemoteConnectError(if (error is RemotePairingIdentityChanged) Str.remotePairingChangedHint else Str.remoteConnectFailedHint)
                org.agent567.android.domain.remote.connection.PlatformRemoteLogger.warn(
                    "remote pairing connection failed",
                    mapOf("errorType" to error::class.simpleName, "error" to safeRemoteConnectionError(error)),
                )
            } finally {
                if (pairingConnectJob === currentCoroutineContext()[Job]) {
                    pairingConnectJob = null
                    _state.update { it.copy(remoteConnecting = false) }
                }
            }
        }
        pairingConnectJob = connect
        connect.start()
    }

    private fun showRemoteConnectError(message: String) {
        _state.update { it.copy(remoteError = UiError(Str.remoteConnectFailed, message)) }
    }

    private suspend fun connectPairedDesktop(credentials: PairedDesktopCredentials, resumeFirst: Boolean): Boolean {
        var authenticated = credentials
        return container.remoteConversationGateway.connectPaired(credentials.targets(), credentials.mobileDeviceId, resumeFirst) { route ->
            withContext(Dispatchers.Main.immediate) {
                val preferences = container.preferences
                val pairing = preferences.pairedDesktop
                val pending = preferences.pendingDesktopPairing
                val isPending = pending?.mobileDeviceId == credentials.mobileDeviceId
                if (!isPending && pairing?.mobileDeviceId != credentials.mobileDeviceId) return@withContext
                authenticated = authenticated.authenticated(route)
                preferences.pairedDesktop = authenticated
                if (isPending) preferences.pendingDesktopPairing = null
            }
        }
    }

    fun disconnectDesktop(deviceId: String) {
        val restoring = pairingRestoreJob
        val connecting = pairingConnectJob
        pairingRestoreJob = null
        pairingConnectJob = null
        restoring?.cancel()
        connecting?.cancel()
        container.preferences.pendingDesktopPairing = null
        container.preferences.pairedDesktop = null
        _state.update { it.copy(remoteConnecting = false) }
        viewModelScope.launch {
            restoring?.join()
            connecting?.join()
            runCatching { container.remoteConversationGateway.disconnect(deviceId) }
            resultInboxCoordinator.removeDevice(deviceId)
            navigateBackFromSecondary()
        }
    }

    private fun restorePairedDesktopConnection() {
        if (_state.value.remoteConnecting || container.remoteConversationGateway.devices.value.any {
                it.status == org.agent567.android.domain.device.DeviceStatus.Online
            }
        ) return
        val credentials = container.preferences.pairedDesktop ?: container.preferences.pendingDesktopPairing ?: return
        _state.update { it.copy(remoteConnecting = true, remoteError = null) }
        val restore = viewModelScope.launch(start = CoroutineStart.LAZY) {
            try {
                var connected = false
                for (attempt in 0..2) {
                    if (attempt > 0) delay(attempt * 2_000L)
                    connected = try {
                        connectPairedDesktop(credentials, resumeFirst = true)
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (_: RemotePairingIdentityChanged) {
                        _state.update { it.copy(remoteError = UiError(Str.remoteConnectFailed, Str.remotePairingChangedHint, UiErrorAction.None)) }
                        break
                    } catch (_: Throwable) {
                        false
                    }
                    if (connected) break
                }
                if (!connected && _state.value.remoteError == null) {
                    _state.update { it.copy(remoteError = UiError(Str.remoteConnectFailed, Str.remoteConnectFailedHint, UiErrorAction.None)) }
                }
                if (connected) {
                    _state.update { state ->
                        val route = when (state.route) {
                            AppRoute.Boot, AppRoute.Welcome -> AppRoute.Main(MainTab.Home)
                            else -> state.route
                        }
                        state.copy(
                            mainAccessGranted = true,
                            route = route,
                            mainTab = (route as? AppRoute.Main)?.tab ?: state.mainTab,
                        )
                    }
                    val restoredRoute = _state.value.route as? AppRoute.Chat
                    if (restoredRoute?.surface == ChatSurface.Desktop && restoredRoute.sessionId != null) {
                        val session = container.sessionStore.getSession(restoredRoute.sessionId)
                        if (session?.remoteSessionId != null && session.pendingRemoteTurn == null && !isSessionBusy(session.id)) {
                            loadDesktopSessionDetail(session.id, session.remoteSessionId)
                        }
                    }
                }
            } finally {
                if (pairingRestoreJob === currentCoroutineContext()[Job]) {
                    pairingRestoreJob = null
                    _state.update { it.copy(remoteConnecting = false) }
                }
            }
        }
        pairingRestoreJob = restore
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
        _state.update { it.copy(mainTab = MainTab.Sessions, sessionFilterIndex = 1) }
        navigate(AppRoute.Main(MainTab.Sessions))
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
        _state.update { it.copy(draftHandoff = handoff.copy(previewOpen = true, targetDeviceId = device?.id, error = null)) }
        refreshDraftHandoffTarget()
    }

    private fun resolveDraftHandoffDevice(devices: List<DesktopDevice>, preferred: String?): DesktopDevice? =
        devices.filter { it.status == DeviceStatus.Online }.firstOrNull { it.id == preferred }
            ?: devices.firstOrNull { it.status == DeviceStatus.Online }

    fun refreshDraftHandoffTarget() {
        val device = resolveDraftHandoffDevice(_state.value.devices, _state.value.draftHandoff.targetDeviceId)
        if (device == null) {
            _state.update { it.copy(draftHandoff = it.draftHandoff.copy(desktopSupported = false, error = Str.draftHandoffDesktopOffline)) }
            return
        }
        val handoff = _state.value.draftHandoff
        _state.update { it.copy(draftHandoff = handoff.copy(targetDeviceId = device.id, sessionsLoading = true, error = null)) }
        viewModelScope.launch {
            try {
                val supported = container.remoteConversationGateway.supportsDesktopDraftAppend(device.id)
                val sessions = if (handoff.targetType == RemoteDraftTargetType.Existing && supported == true)
                    container.remoteConversationGateway.readDesktopSessionCatalog(device.id)?.sessions.orEmpty() else emptyList()
                _state.update { state -> state.copy(draftHandoff = state.draftHandoff.copy(desktopSupported = supported, availableSessions = sessions, sessionsLoading = false)) }
            } catch (error: Throwable) {
                if (error is CancellationException) throw error
                _state.update { state -> state.copy(draftHandoff = state.draftHandoff.copy(sessionsLoading = false, error = error.message ?: Str.draftHandoffSendFailed)) }
            }
        }
    }

    fun setDraftHandoffTargetType(type: RemoteDraftTargetType) {
        _state.update { it.copy(draftHandoff = it.draftHandoff.copy(targetType = type, targetSessionId = null, error = null, pendingSignature = null, pendingIdempotencyKey = null)) }
        refreshDraftHandoffTarget()
    }

    fun setDraftHandoffTargetSession(sessionId: String) = _state.update { it.copy(draftHandoff = it.draftHandoff.copy(targetSessionId = sessionId, error = null, pendingSignature = null, pendingIdempotencyKey = null)) }

    fun reconnectForDraftHandoff() {
        if (!container.remoteConversationGateway.retryConnection()) restorePairedDesktopConnection()
        refreshDraftHandoffTarget()
    }

    fun sendDraftHandoff() {
        val snapshot = _state.value
        val handoff = snapshot.draftHandoff
        val device = resolveDraftHandoffDevice(snapshot.devices, handoff.targetDeviceId)
        if (device == null || handoff.desktopSupported != true) return
        val text = formatDraftHandoffText(snapshot.messages, handoff.selectedMessageIds)
        val validation = validateDraftHandoffText(text)
        if (validation != null) { _state.update { it.copy(draftHandoff = handoff.copy(error = validation)) }; return }
        val key = handoff.pendingIdempotencyKey ?: newDraftHandoffIdempotencyKey()
        val signature = handoff.pendingSignature ?: DraftHandoffSignature(authRevision, container.preferences.authUserId.toString(), snapshot.currentSessionId.orEmpty(), device.id, handoff.targetType, handoff.targetSessionId, text)
        _state.update { it.copy(draftHandoff = handoff.copy(sending = true, pendingIdempotencyKey = key, pendingSignature = signature, error = null)) }
        viewModelScope.launch {
            try {
                val result = container.remoteConversationGateway.appendDesktopDraft(device.id, key, handoff.targetType, handoff.targetSessionId, text)
                    ?: throw RemoteConversationException(Str.draftHandoffSendFailed)
                if (!result.saved) throw RemoteConversationException(Str.draftHandoffUnconfirmed)
                _state.update { it.copy(draftHandoff = DraftHandoffState(notice = Str.draftHandoffSent, noticeNonce = nowEpochMs())) }
            } catch (error: Throwable) {
                if (error is CancellationException) throw error
                _state.update { it.copy(draftHandoff = it.draftHandoff.copy(sending = false, error = error.message ?: Str.draftHandoffSendFailed)) }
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
        _state.update { it.copy(mainTab = MainTab.Sessions, sessionFilterIndex = 2) }
        navigate(AppRoute.Main(MainTab.Sessions))
    }

    fun openTaskCenter() {
        _state.update { it.copy(route = AppRoute.TaskCenter) }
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

    private fun loadDesktopSessions() {
        if (desktopSessionsJob?.isActive == true) return
        desktopSessionsJob = viewModelScope.launch {
            val devices = container.remoteConversationGateway.devices.value
            val device = devices.firstOrNull {
                it.status == org.agent567.android.domain.device.DeviceStatus.Online
            }
            if (device == null) {
                _state.update {
                    it.copy(
                        // Pair restoration can complete after this screen first renders. Do not
                        // report "connect first" during that window or leave a stale red error.
                        desktopSessionsLoading = devices.any { item -> item.status == org.agent567.android.domain.device.DeviceStatus.Connecting } ||
                            (devices.isEmpty() && container.preferences.remotePairingId != null),
                        desktopSessionsError = if (devices.isEmpty() && container.preferences.remotePairingId == null) {
                            Str.desktopSessionConnectFirst
                        } else null,
                        desktopSessionsWarning = null,
                    )
                }
                return@launch
            }
            _state.update { it.copy(desktopSessionsLoading = true, desktopSessionsError = null, desktopSessionsWarning = null) }
            try {
                val catalog = container.remoteConversationGateway.readDesktopSessionCatalog(device.id)
                    ?: throw RemoteConversationException("电脑暂时无法读取会话列表，请确认设备在线")
                val summaries = catalog.sessions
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
                        container.sessionStore.updateSession(mirror.copy(title = summary.title))
                    }
                }
                _state.update {
                    it.copy(
                        remoteDesktopSessions = visibleSummaries,
                        desktopSessionsLoading = false,
                        desktopSessionsError = null,
                        desktopSessionsWarning = if (catalog.failedDirectoryCount > 0) {
                            Str.desktopSessionPartialLoadWarning
                        } else null,
                    )
                }
            } catch (error: Throwable) {
                val stillOnline = container.remoteConversationGateway.devices.value.any {
                    it.id == device.id && it.status == org.agent567.android.domain.device.DeviceStatus.Online
                }
                _state.update {
                    it.copy(
                        desktopSessionsLoading = false,
                        desktopSessionsWarning = null,
                        desktopSessionsError = if (stillOnline) error.message ?: Str.desktopSessionLoadError else null,
                    )
                }
            }
        }
    }

    fun continueDesktopConversation(deviceId: String, remoteSessionId: String) {
        val device = container.remoteConversationGateway.devices.value.firstOrNull { it.id == deviceId && it.status == org.agent567.android.domain.device.DeviceStatus.Online } ?: return
        val active = device.activeConversation?.takeIf { it.id == remoteSessionId } ?: return
        openDesktopSession(remoteSessionId, active.title, deviceId)
    }

    fun openDesktopSession(remoteSessionId: String, title: String, deviceId: String? = null) {
        viewModelScope.launch {
            val device = container.remoteConversationGateway.devices.value.firstOrNull {
                it.status == org.agent567.android.domain.device.DeviceStatus.Online && (deviceId == null || it.id == deviceId)
            } ?: run {
                _state.update { it.copy(remoteError = ErrorMapper.from(RemoteConversationException("请先连接电脑"))) }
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
    ) {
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
        if (previousSessionId != sessionId) persistCurrentDraft()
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
                title = title,
                deviceId = deviceId,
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
        } else {
            detachSessionMessages()
            _state.update {
                it.copy(
                    currentSessionId = null,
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
                } else org.agent567.android.domain.chat.localSessionWorkbenchDetail(container.sessionStore.getMessages(sid), kind, id)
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

    suspend fun uploadSessionFile(sid: String, file: org.agent567.android.ui.media.PickedFileAttachment, onProgress: (Int, Int) -> Unit): String {
        val revision = authRevision
        val session = container.sessionStore.getSession(sid) ?: error(Str.workbenchUnavailable)
        requireDesktopContextDevice(session)
        val deviceId = session.remoteDeviceId ?: throw org.agent567.android.domain.session.RemoteFilesUnsupportedException()
        val remoteId = session.remoteSessionId ?: throw org.agent567.android.domain.session.RemoteFilesUnsupportedException()
        return container.remoteConversationGateway.uploadDesktopFile(deviceId, remoteId,
            org.agent567.android.domain.conversation.RemotePromptFileAttachment(file.fileName, file.mimeType, file.bytes)) { done, total ->
            if (revision != authRevision || _state.value.currentSessionId != sid) throw CancellationException("Upload scope changed")
            requireDesktopContextDevice(session)
            onProgress(done, total)
        }
    }

    fun appendUploadedPath(sid: String, path: String) {
        if (_state.value.currentSessionId != sid) return
        onDraftChange(listOf(_state.value.draft, path).filter { it.isNotBlank() }.joinToString("\n\n"))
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

    suspend fun readWorkbenchAttachment(sid: String, id: String): ByteArray {
        val session = container.sessionStore.getSession(sid) ?: error("会话已删除")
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
            automaticInferenceApi = org.agent567.android.core.chat.InferenceApi.DefaultChat.wireValue,
            modelName = modelAtRead?.name, automaticContextWindow = automaticAtRead?.contextWindow,
            referenceModel = reference?.modelId, referenceUrl = reference?.sourceUrl, referenceCheckedAt = reference?.checkedAt,
            referenceIsAlias = reference?.alias == true,
            referenceContextWindow = reference?.capacity, referenceMaxOutput = reference?.maxOutputTokens,
            referenceMaxInput = reference?.maxInputTokens, referenceCapabilities = reference?.capabilities,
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
        _state.update { it.copy(contextNotice = Str.contextCapacitySaved, contextError = null) }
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
            _state.update { it.copy(desktopHistoryLoading = true) }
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
                                it.content == item.text ||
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
                        // Tool traces and usage arrive live and are cached locally; the
                        // compact remote history endpoint only returns text and timestamps.
                        sources = item.sources.orEmpty().ifEmpty { receiptMessage?.sources.orEmpty() },
                        images = cached?.images.orEmpty(),
                        files = cached?.takeIf { it.id == messageId || (it.role == ChatRole.User && it.content == item.text &&
                            localUserTexts[item.text] == 1 && remoteUserTexts[item.text] == 1) }?.files.orEmpty(),
                        toolEvents = cached?.toolEvents.orEmpty(),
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
                _state.update { it.copy(desktopHistoryLoading = false) }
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
        val returnChat = (_state.value.route as? AppRoute.DeviceDetail)?.fromChat
        if (returnChat != null && returnChat.sessionId == _state.value.currentSessionId) {
            navigate(returnChat)
            return
        }
        val exitingSessionId = (_state.value.route as? AppRoute.Chat)?.sessionId
        // QR pairing is an independent entry path; a connected Desktop is enough to use the main shell.
        if (_state.value.mainAccessGranted || _state.value.user != null || _state.value.devices.isNotEmpty()) {
            navigate(AppRoute.Main(_state.value.mainTab))
        } else {
            navigate(AppRoute.Welcome)
        }
        if (exitingSessionId != null) deleteEmptyDraftSessionOnExit(exitingSessionId)
    }

    private fun deleteEmptyDraftSessionOnExit(sessionId: String) {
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
            if (container.preferences.lastSessionId == sessionId) container.preferences.lastSessionId = null
        }
    }

    private suspend fun isEmptyRemoteDraftStillDisposable(sessionId: String): Boolean {
        if (runCatching { container.sessionStore.hasDraft(sessionId) }.getOrDefault(true)) return false
        val current = _state.value
        return !isSessionBusy(sessionId) &&
            container.sessionStore.getSession(sessionId)?.pendingRemoteTurn == null &&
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
        if (_state.value.groupWizardOpen) { setGroupWizardOpen(false); return }
        if (_state.value.imagePickerOpen) {
            setImagePickerOpen(false)
            return
        }
        if (_state.value.groupPickerOpen) {
            setGroupPickerOpen(false)
            return
        }
        if (_state.value.modelPickerOpen) {
            setModelPicker(false)
            return
        }
        when (_state.value.route) {
            AppRoute.Login -> openWelcome()
            is AppRoute.DeviceCapabilities -> {
                val deviceId = (_state.value.route as AppRoute.DeviceCapabilities).deviceId
                openDeviceDetail(deviceId)
            }
            AppRoute.Boot,
            AppRoute.Welcome,
            is AppRoute.Main,
            -> Unit
            else -> navigateBackFromSecondary()
        }
    }

    private fun navigate(route: AppRoute) {
        if (route is AppRoute.NewConversation || route is AppRoute.Chat && route.surface == ChatSurface.Cloud ||
            route == AppRoute.Plan || route == AppRoute.Settings || route == AppRoute.Account) refreshGroupCatalog()
        if (_state.value.route is AppRoute.Chat && _state.value.route != route) flushComposerDrafts()
        _state.update {
            it.copy(
                route = route,
                authError = null,
                groupPickerOpen = false,
                imagePickerOpen = false,
            )
        }
    }

    fun setModelPicker(open: Boolean) {
        _state.update { it.copy(modelPickerOpen = open) }
        if (open) {
            if ((_state.value.route as? AppRoute.Chat)?.surface == ChatSurface.Desktop) refreshDesktopSessionModels() else refreshGroupCatalog()
        }
    }

    fun refreshDesktopSessionModels(sessionId: String? = _state.value.currentSessionId) {
        val localSessionId = sessionId ?: return
        viewModelScope.launch {
            _state.update { it.copy(desktopCatalogLoading = true) }
            try {
                ensureDesktopSessionModels(localSessionId)
            } catch (error: Throwable) {
                setSessionError(localSessionId, error, desktopOnly = true)
            } finally { if (_state.value.currentSessionId == localSessionId) _state.update { it.copy(desktopCatalogLoading = false) } }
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
            val (remoteSessionId, catalog) = result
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
            _state.update {
                it.copy(desktopModels = catalog.models, desktopSelectedModelId = catalog.currentModelId, desktopServiceRoute = catalog.serviceRoute, desktopServiceRouteSessionId = localSessionId)
            }
            result
        }.also { created ->
            desktopSessionModelJobs[localSessionId] = created
            created.invokeOnCompletion {
                if (desktopSessionModelJobs[localSessionId] === created) desktopSessionModelJobs.remove(localSessionId)
            }
        }
        return job.await()
    }

    val sessionListItems: StateFlow<List<SessionListItem>> =
        combine(container.sessionStore.sessions, _state) { sessionList, s ->
            val remoteUpdatedAt = s.remoteDesktopSessions.associate { it.id to it.updatedAtEpochMs }
            val now = nowEpochMs()
            val localItems = sessionList.map { session ->
                val remoteDevice = session.remoteDeviceId?.let { id -> s.devices.firstOrNull { it.id == id } }
                val updated = maxOf(session.updatedAtEpochMs, remoteUpdatedAt[session.remoteSessionId] ?: 0L)
                SessionListItem(
                    updatedAtEpochMs = updated,
                    id = session.id,
                    title = session.title,
                    subtitle =
                        if (session.origin == ConversationOrigin.Desktop) {
                            remoteDevice?.host.orEmpty()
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
                )
            }
            val knownRemoteIds = sessionList.mapNotNull { it.remoteSessionId }.toSet()
            val remoteItems = s.remoteDesktopSessions
                .filterNot { it.id in knownRemoteIds }
                .map { summary ->
                    SessionListItem(
                        id = "remote:${summary.id}",
                        title = summary.title,
                        subtitle = Str.desktopDevice,
                        sourceLabel = Str.desktopDevice,
                        updatedAtEpochMs = summary.updatedAtEpochMs,
                        timeLabel = org.agent567.android.ui.formatting.formatRelativeTime(summary.updatedAtEpochMs, now),
                        isCloud = false,
                        remoteSessionId = summary.id,
                    )
                }
            (localItems + remoteItems).sortedByDescending { it.updatedAtEpochMs }
        }.stateIn(viewModelScope, SharingStarted.Eagerly, emptyList())

    fun sessionListItems(): List<SessionListItem> = sessionListItems.value


    fun setLoginModeEmail(email: Boolean) {
        _state.update { it.copy(loginModeEmail = email) }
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
        _state.update { it.copy(remoteError = null) }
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

    fun setGroupWizardOpen(open: Boolean) {
        _state.update { it.copy(groupWizardOpen = open) }
        if (open && container.tokenStore.accessToken != null) refreshGroupCatalog()
    }

    fun applyGroupWizard(chatGroup: String?, imageGroup: String?, enableImageGen: Boolean) {
        val current = _state.value
        if (container.tokenStore.accessToken == null || current.loggingOut) return
        val chatSelection = chatGroup?.takeIf { it != current.active567Group && it in current.available567Groups }
        val imageSelection = imageGroup?.takeIf { it != current.activeImageGroup && it in current.available567Groups }
        if (chatSelection != null) updateChatGroupSelection(chatSelection)
        if (imageSelection != null) updateImageGroupSelection(imageSelection)
        setImageGenEnabled(enableImageGen)
        setGroupWizardOpen(false)
        val selected = setOfNotNull(chatSelection, imageSelection)
        if (selected.isNotEmpty()) refreshGroupCatalog(restart = true, explicitGroups = selected)
    }

    fun setActive567Group(group: String?) {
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
        val allIds = if (group == oldGroup) _state.value.imageGroupModelIds else group?.let { container.preferences.getCachedGroupModels(it) }.orEmpty()
        val ids = if (group != oldGroup) cachedImageModels(group) else _state.value.availableImageModels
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

    fun selectModel(model: LlmModel) {
        val sid = _state.value.currentSessionId
        if (sid != null) {
            viewModelScope.launch {
                val session = container.sessionStore.getSession(sid) ?: return@launch
                if (session.origin == ConversationOrigin.Desktop) {
                    try {
                        val ready = ensureDesktopSessionModels(sid)
                            ?: throw RemoteConversationException("电脑会话尚未准备好，请稍后重试")
                        val catalog = container.remoteConversationGateway.selectDesktopSessionModel(
                            sid,
                            ready.first,
                            model.id,
                        ) ?: throw RemoteConversationException("无法切换电脑端模型，请确认电脑仍在线")
                        val selected = catalog.models.firstOrNull { it.id == catalog.currentModelId } ?: model
                        // ensureDesktopSessionModels may have just persisted the remote session id.
                        // Re-read before updating model metadata so this copy does not overwrite it.
                        val latestSession = container.sessionStore.getSession(sid) ?: session
                        container.sessionStore.updateSession(latestSession.copy(modelId = selected.id, modelName = selected.name))
                        _state.update {
                            it.copy(
                                desktopModels = catalog.models,
                                desktopSelectedModelId = catalog.currentModelId ?: selected.id,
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
                container.preferences.lastModelId = model.id
                container.preferences.setCatalogChange(false, null)
                _state.update { it.copy(selectedModelId = model.id, modelPickerOpen = false, chatSelectionRemoved = null) }
                container.sessionStore.updateSession(session.copy(modelId = model.id, modelName = model.name))
            }
            return
        }
        container.preferences.lastModelId = model.id
        container.preferences.setCatalogChange(false, null)
        _state.update { it.copy(selectedModelId = model.id, modelPickerOpen = false, chatSelectionRemoved = null) }
    }

    fun setThemeMode(mode: ThemeMode) {
        container.preferences.setThemeMode(mode)
    }

    fun setAutoResumeLastSession(enabled: Boolean) {
        container.preferences.setAutoResumeLastSession(enabled)
    }

    fun setMotionEnabled(enabled: Boolean) {
        container.preferences.setMotionEnabled(enabled)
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
            container.sessionStore.sessions.value.map { it.id }.forEach { id ->
                draftWriter.forget(id)
                container.sessionStore.deleteSession(id)
            }
            drafts.clear()
            composerDrafts.clear()
            draftReadJob?.cancel()
            container.preferences.lastSessionId = null
            _state.update {
                it.copy(
                    currentSessionId = null,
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
        passphrase: String,
        onProgress: (String) -> Unit = {},
        onComplete: (Boolean, String?) -> Unit,
    ) {
        viewModelScope.launch {
            val device = container.remoteConversationGateway.devices.value.firstOrNull {
                it.status == DeviceStatus.Online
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
                container.preferences.authAccount = accountOrEmail.trim()
                container.preferences.authPassword = if (password.isBlank()) null else password
                container.preferences.authToken = session.accessToken
                container.preferences.authRefreshToken = session.refreshToken
                container.preferences.authUsername = session.user.nickname.ifBlank { session.user.username }
                container.preferences.authQuotaUsd = session.user.quotaUsd
                container.preferences.authUserId = session.user.id
                } }
                if (revision != authRevision) return@launch
                _state.update { it.copy(user = session.user, authLoading = false) }

                val pendingAction = pendingLoginAction
                pendingLoginAction = null
                loadWorkspace(openLastSession = true)
                when (pendingAction) {
                    PendingLoginAction.CloudConversation -> newChat()
                    PendingLoginAction.GroupSelection -> setGroupWizardOpen(true)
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
                container.preferences.authQuotaUsd = session.user.quotaUsd
                container.preferences.authUserId = session.user.id
                } }
                if (revision != authRevision) return@launch

                _state.update { it.copy(user = session.user, authLoading = false) }
                val pendingAction = pendingLoginAction
                pendingLoginAction = null
                loadWorkspace(openLastSession = true)
                when (pendingAction) {
                    PendingLoginAction.CloudConversation -> newChat()
                    PendingLoginAction.GroupSelection -> setGroupWizardOpen(true)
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
        onUrlReady: (org.agent567.android.core.PayOrderResult, Double) -> Unit,
        onError: (String) -> Unit,
    ) {
        viewModelScope.launch {
            _state.update { it.copy(topupLoading = true, topupMessage = null) }
            try {
                val freshUser = container.client.auth.me()
                container.preferences.authUsername = freshUser.nickname.ifBlank { freshUser.username }
                container.preferences.authQuotaUsd = freshUser.quotaUsd
                container.preferences.authUserId = freshUser.id
                _state.update { it.copy(user = freshUser) }
                val payResult = container.client.subscription.createPayOrder(amount, method)
                _state.update { it.copy(topupLoading = false) }
                onUrlReady(payResult, freshUser.quotaUsd)
            } catch (t: Throwable) {
                val err = t.message ?: Str.topupCreateFailed
                _state.update { it.copy(topupLoading = false, topupMessage = err) }
                onError(err)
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
        groupCatalogJob?.cancel()
        container.invalidateSharedContent()
        failedSessionDeletion = null
        sharedContentQueue.clear()
        _state.update { it.copy(sessionDeletionError = null) }
        authJob?.cancel()
        workspaceJob?.cancel()
        cancelAllStreams()
        _state.update {
            it.copy(
                mainAccessGranted = false,
                authLoading = true,
                loggingOut = true,
                groupWizardOpen = false,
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
                draftHandoff = DraftHandoffState(),
                messages = emptyList(),
                draft = "",
                pendingImages = emptyList(),
                pendingFiles = emptyList(),
                isStreaming = false,
                streamingStatus = null,
                pendingQuestion = null,
                route = AppRoute.Login,
                mainTab = MainTab.Home,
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
                    container.sessionStore.sessions.value.map { it.id }.forEach { container.sessionStore.deleteSession(it) }
                }
                container.preferences.lastSessionId = null
            } }
            drafts.clear()
            composerDrafts.clear()
            draftReadJob?.cancel()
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
        if (_state.value.quotaRefreshing || _state.value.user == null) return
        val client = container.client
        val revision = authRevision
        _state.update { it.copy(quotaRefreshing = true) }
        viewModelScope.launch(org.agent567.android.app.RequestClientContext(client)) {
            _state.update { it.copy(quotaRefreshing = true) }
            try {
                val user = withContext(Dispatchers.IO) { client.auth.me() }
                if (!isCurrentAccount(client, revision)) return@launch
                container.preferences.authUsername = user.nickname.ifBlank { user.username }
                container.preferences.authQuotaUsd = user.quotaUsd
                container.preferences.authUserId = user.id
                _state.update { it.copy(user = user, accountVerificationMessage = null) }
                refreshGroupCatalog()
                refreshWorkspaceSnapshot(client, revision)
            } catch (error: Throwable) {
                if (error is CancellationException) throw error
                if (isCurrentAccount(client, revision)) _state.update { it.copy(accountVerificationMessage = Str.accountVerificationUnavailable) }
            } finally {
                if (authRevision == revision) _state.update { it.copy(quotaRefreshing = false) }
            }
        }
    }

    fun newChat(initialDraft: String = pendingNewChatDraft.also { pendingNewChatDraft = "" }) {
        if (container.tokenStore.accessToken == null) {
            openLogin()
            return
        }
        viewModelScope.launch {
            val model = currentModel() ?: _state.value.models.firstOrNull()
            val session =
                container.sessionStore.createSession(
                    title = SessionStore.DEFAULT_TITLE,
                    modelId = model?.id,
                    modelName = model?.name,
                )
            if (_state.value.selectedModelId == null && model != null) {
                _state.update { it.copy(selectedModelId = model.id) }
            }
            container.preferences.lastSessionId = session.id
            saveComposerDraft(session.id, org.agent567.android.domain.session.SessionDraft(initialDraft))
            openChat(
                sessionId = session.id,
                surface = ChatSurface.Cloud,
                title = session.title,
            )
            if (_state.value.active567Group == null) setGroupWizardOpen(true)
        }
    }

    fun startDesktopConversation(deviceId: String) {
        viewModelScope.launch {
            val device = _state.value.devices.firstOrNull { it.id == deviceId }
            if (device == null) {
                _state.update {
                    it.copy(
                        remoteError =
                            UiError(
                                title = Str.desktopUnavailable,
                                message = Str.desktopUnavailableHint,
                                action = UiErrorAction.None,
                            ),
                    )
                }
                return@launch
            }
            _state.update { it.copy(mainAccessGranted = true) }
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
            val remoteSessionId = session?.remoteSessionId
                ?: sessionId.removePrefix("remote:").takeIf { sessionId.startsWith("remote:") }
            if (remoteSessionId != null) {
                val deviceId = session?.remoteDeviceId ?: container.remoteConversationGateway.devices.value
                    .firstOrNull { it.status == org.agent567.android.domain.device.DeviceStatus.Online }
                    ?.id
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
                    if (_state.value.currentSessionId == it.id) {
                        navigateBackFromSecondary()
                    }
                    draftWriter.forget(it.id)
                    container.sessionStore.deleteSession(it.id)
                    drafts.remove(it.id)
                    composerDrafts.remove(it.id)
                    if (container.preferences.lastSessionId == it.id) {
                        container.preferences.lastSessionId = null
                    }
                }
                // Remove the local inbox entry after the session deletion succeeds. This
                // preserves the retryable deletion behavior if inbox cleanup is busy.
                resultInboxCoordinator.removeSession(deviceId, remoteSessionId)
                _state.update { state ->
                    state.copy(
                        remoteDesktopSessions = state.remoteDesktopSessions.filterNot { it.id == remoteSessionId },
                        sessionDeletionError = null,
                        pendingQuestion = state.pendingQuestion?.takeIf { it.sessionId != sessionId },
                    )
                }
                return@launch
            }
            cancelStream(sessionId)
            draftWriter.forget(sessionId)
            container.sessionStore.deleteSession(sessionId)
            resultInboxCoordinator.removeSession(null, sessionId)
            drafts.remove(sessionId)
            composerDrafts.remove(sessionId)
            if (container.preferences.lastSessionId == sessionId) {
                container.preferences.lastSessionId = null
            }
            if (_state.value.currentSessionId == sessionId) {
                navigateBackFromSecondary()
            }
            _state.update { state ->
                state.copy(pendingQuestion = state.pendingQuestion?.takeIf { it.sessionId != sessionId })
            }
        }
    }

    fun renameSession(sessionId: String, title: String) {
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

    private fun sendMessage(retryPreviousTurn: Boolean) {
        val stateAtSend = _state.value
        if ((stateAtSend.route as? AppRoute.Chat)?.surface == ChatSurface.Cloud) {
            if (stateAtSend.active567Group == null) { setGroupWizardOpen(true); return }
            if (stateAtSend.chatSelectionRemoved != null) { setModelPicker(true); return }
            if (stateAtSend.imageGenEnabled && stateAtSend.imageSelectionRemoved != null) { setImagePickerOpen(true); return }
        }
        val requestClient = container.client
        val requestRouter = container.conversationRouterFor(requestClient)
        val documents = stateAtSend.pendingFiles
        val text = stateAtSend.draft
        val images = stateAtSend.pendingImages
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
            if (documents.isNotEmpty() && !isDesktop) {
                val error = UiError(
                    title = Str.sendFileUnsupportedTitle,
                    message = Str.sendFileUnsupportedMessage,
                    action = UiErrorAction.None,
                )
                if (activeSessionId == null) _state.update {
                    if (it.route == route && it.currentSessionId == null) it.copy(chatError = error) else it
                } else updateVisibleSession(activeSessionId) { it.copy(chatError = error) }
                pendingSendReservations.remove(sendReservation)
                return@launch
            }
            if (!isDesktop && container.tokenStore.accessToken.isNullOrBlank()) {
                openLogin()
                return@launch
            }
            val model = (stateAtSend.models.firstOrNull { it.id == stateAtSend.selectedModelId }
                ?: stateAtSend.models.firstOrNull())?.let { requestClient.models.resolveContext(it, stateAtSend.active567Group) }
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
                val session =
                    container.sessionStore.createSession(
                        modelId = model?.id,
                        modelName = model?.name,
                        origin = origin,
                        remoteDeviceId = route.deviceId,
                    )
                sessionId = session.id
                if (_state.value.route == route && _state.value.currentSessionId == null) {
                    attachSession(sessionId)
                    _state.update {
                        it.copy(
                            route = route.copy(sessionId = sessionId),
                        )
                    }
                }
            }

            val sid = sessionId
            var session = container.sessionStore.getSession(sid) ?: return@launch
            if (session.pendingRemoteTurn != null) return@launch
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
            if (session.origin == ConversationOrigin.Cloud && model == null) {
                showNoModelError()
                return@launch
            }
            val modelWindow = model?.contextWindow?.takeIf { it > 0 }
            if (session.origin == ConversationOrigin.Cloud && session.context.autoCompactionEnabled && model != null && modelWindow != null) {
                val newInputTokens = MobileContextManager.estimateText(text) + images.size * 2048L + 32L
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
            val persistedImages = try {
                container.sessionStore.persistMessageImages(images)
            } catch (error: Exception) {
                pendingSendReservations.remove(sendReservation)
                setSessionError(sid, error)
                return@launch
            }
            val userMsg =
                LocalMessage(
                    id = newMessageId(),
                    sessionId = sid,
                    role = ChatRole.User,
                    content = text,
                    status = MessageStatus.Complete,
                    createdAtEpochMs = nowEpochMs(),
                    images = persistedImages,
                    files = if (documents.isEmpty()) emptyList() else withContext(Dispatchers.Default) {
                        documents.map { file -> MessageFileAttachment(file.id, file.fileName, file.mimeType, file.bytes.size.toLong(),
                            org.agent567.android.data.session.sha256MigrationArchive(file.bytes), file.readScope) }
                    },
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
            container.sessionStore.upsertMessage(userMsg)
            container.sessionStore.upsertMessage(assistantMsg)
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
            val latestDraft = composerDrafts[sid]
            val consumeDraft = latestDraft == null || (latestDraft.text == text && latestDraft.images.map { it.id } == images.map { it.id } && latestDraft.files.map { it.id } == documents.map { it.id })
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
                    var toolEvents = emptyList<ToolTrace>()
                    var assistantSources = assistantMsg.sources
                    var assistantImages = assistantMsg.images
                    var usage: TokenUsage? = null
                    var contextPercent: Int? = null
                    var pendingQuestion: PendingQuestion? = null
                    var hasPublishedDelta = false
                    var responseTruncated = false
                    var generationError: String? = null
                    var recoveryNeedsHistory = false
                    var historyRequired = false
                    var remoteSessionSynced = session.remoteSessionId != null
                    var latestReplayState: AssistantReplayState? = null
                    val handledLocalImageToolIds = mutableSetOf<String>()

                    var terminalPublished = false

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
                            errorMessage = generationError,
                            processingDurationMs = if (status == MessageStatus.Streaming) null else elapsedSince(assistantMsg.createdAtEpochMs),
                            images = assistantImages,
                            sources = assistantSources,
                            toolEvents = toolEvents,
                            usage = usage,
                            contextPercent = contextPercent,
                            pendingQuestion = pendingQuestion,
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
                            } else {
                                container.sessionStore.finishStreamingMessage(snapshot)
                                terminalPublished = true
                            }
                        }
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
                                    append(stateAtSend.draft)
                                    documents.filter { it.readScope.isNotBlank() }.forEach { document -> append("\n\n[Attachment reading scope requested by user] ").append(document.fileName).append(": ").append(document.readScope) }
                                },
                                desktopFiles = documents.map { document ->
                                    RemotePromptFileAttachment(
                                        fileName = document.fileName,
                                        mimeType = document.mimeType,
                                        bytes = document.bytes,
                                    )
                                },
                            )
                            .collect { event ->
                                if (terminalPublished) return@collect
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
                                        assembledBuilder.clear()
                                        assembledBuilder.append(event.text.take(MAX_ASSISTANT_MESSAGE_CHARS))
                                        if (event.truncated) assembledBuilder.append(RECOVERY_TRUNCATION_NOTICE)
                                        hasPublishedDelta = assembledBuilder.isNotEmpty()
                                        toolEvents = event.tools.map { tool ->
                                            ToolTrace(tool.phase, tool.toolCallId, tool.toolName, tool.detail?.boundedForStorage(), tool.durationMs, tool.arguments?.boundedForStorage(), tool.result?.boundedForStorage(), tool.phaseLabel)
                                        }
                                        val localQuestion = _state.value.pendingQuestion?.takeIf { it.sessionId == sid }
                                            ?: container.sessionStore.getMessages(sid).lastOrNull { it.id == assistantId }?.pendingQuestion
                                        pendingQuestion = event.input?.takeIf { event.state !in setOf("completed", "error", "aborted") && (sid to it.requestId) !in answeredQuestionRequests }?.let {
                                            if (localQuestion?.requestId == it.requestId && localQuestion.questions == it.questions) localQuestion
                                            else PendingQuestion(sid, it.requestId, it.questions)
                                        }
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
                                        updateVisibleSession(sid) { it.copy(pendingQuestion = pendingQuestion, chatError = null) }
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
                                                ),
                                            )
                                            flushAllImmediate(MessageStatus.Streaming)
                                        }
                                    }
                                    is ChatStreamEvent.UserInputRequired -> {
                                        container.conversationRouter.resolvedRemoteSessionId(session.id)?.let { remoteId ->
                                            container.sessionStore.updateSession(session.copy(remoteSessionId = remoteId))
                                        }
                                        taskNotifications.needsInput(sid, event.requestId)
                                        pendingQuestion = PendingQuestion(sid, event.requestId, event.questions)
                                        flushAllImmediate()
                                        updateVisibleSession(sid) { it.copy(pendingQuestion = pendingQuestion) }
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
                                                }
                                            }
                                            "usage" -> {
                                                usage = event.usage
                                                contextPercent = event.contextPercent
                                                flushAllImmediate()
                                            }
                                            "error" -> {
                                                generationError = event.detail ?: "桌面执行失败"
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
                                            "thinking", "reconnecting", "waiting_response" -> setStreamStatus(sid, event.value)
                                            "running" -> setStreamStatus(sid, if (hasPublishedDelta) "running" else "waiting_response")
                                            "retrying", "compacting", "preparing", "background" -> setStreamStatus(sid, event.value)
                                            "aborted" -> {
                                                taskNotifications.interrupted(sid)
                                                pendingQuestion = null
                                                flushAllImmediate(MessageStatus.Aborted)
                                                if (!historyRequired) clearPendingRemoteTurn(sid, pendingTurnId)
                                                updateVisibleSession(sid) { it.copy(pendingQuestion = null) }
                                                setStreamStatus(sid, null)
                                            }
                                            "completed" -> setStreamStatus(sid, null)
                                        }
                                    }
                                    is ChatStreamEvent.Finished -> event.usage?.let {
                                        usage = it
                                        flushAllImmediate()
                                    }
                                    is ChatStreamEvent.ReplayState -> {
                                        latestReplayState = event.replayState
                                    }
                                    ChatStreamEvent.Done -> {
                                        pendingQuestion = null
                                        flushAllImmediate(MessageStatus.Complete)
                                        if (!historyRequired) clearPendingRemoteTurn(sid, pendingTurnId)
                                        if (generationError != null) taskNotifications.interrupted(sid) else taskNotifications.finished(sid, assistantImages.isNotEmpty())
                                        updateVisibleSession(sid) { it.copy(pendingQuestion = null) }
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
                        val builtHistory = buildChatHistory(selectedHistory)
                        val history = if (session.origin == ConversationOrigin.Cloud) mobileContext.referenceMessages(context) + builtHistory else builtHistory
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
                                if (documents.isNotEmpty()) {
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
            updateRunningSessions()
            pendingSendReservations.remove(sendReservation)
            streamJob.start()
        }.invokeOnCompletion { pendingSendReservations.remove(sendReservation) }
    }

    fun toggleQuestionOption(question: String, label: String) {
        val pending = _state.value.pendingQuestion ?: return
        val item = pending.questions.firstOrNull { it.question == question } ?: return
        val current = pending.selections[question].orEmpty()
        val next = if (label in current) current - label else if (item.multiSelect) current + label else listOf(label)
        val updated = pending.copy(selections = pending.selections + (question to next))
        _state.update { it.copy(pendingQuestion = updated) }
        viewModelScope.launch {
            val message = container.sessionStore.getMessages(pending.sessionId).lastOrNull { it.pendingQuestion?.requestId == pending.requestId }
            if (message != null) container.sessionStore.upsertMessage(message.copy(pendingQuestion = updated))
        }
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
                )
        }
    }

    private suspend fun buildChatHistory(messages: List<LocalMessage>): List<ChatMessage> {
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
            message.copy(images = resolvedImages).toChatMessage()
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

    private val answeredQuestionRequests = mutableSetOf<Pair<String, String>>()

    fun submitQuestion() {
        val pending = _state.value.pendingQuestion ?: return
        if (_state.value.isQuestionSubmitting) return
        val sessionId = pending.sessionId.ifBlank { _state.value.currentSessionId ?: return }
        _state.update { it.copy(isQuestionSubmitting = true) }
        viewModelScope.launch {
            try {
                val session = container.sessionStore.getSession(sessionId) ?: return@launch
                runCatching {
                    container.remoteConversationGateway.respond(
                        localSessionId = session.id,
                        deviceId = session.remoteDeviceId.orEmpty(),
                        remoteSessionId = session.remoteSessionId,
                        requestId = pending.requestId,
                        answers = pending.selections.map { it.key to it.value },
                    )
                }.onSuccess {
                    answeredQuestionRequests.add(session.id to pending.requestId)
                    val message = container.sessionStore.getMessages(session.id).lastOrNull { it.pendingQuestion?.requestId == pending.requestId }
                    if (message != null) container.sessionStore.upsertMessage(message.copy(pendingQuestion = null))
                    updateVisibleSession(session.id) { state -> state.copy(pendingQuestion = state.pendingQuestion?.takeIf { it.requestId != pending.requestId }) }
                }
                    .onFailure { error -> setSessionError(session.id, error, desktopOnly = true) }
            } finally {
                _state.update { it.copy(isQuestionSubmitting = false) }
            }
        }
    }

    fun stopStreaming() {
        val sid = _state.value.currentSessionId ?: return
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

    suspend fun restoreRetryFiles(selection: org.agent567.android.ui.chat.RetryFileSelection, picked: List<org.agent567.android.ui.media.PickedFileAttachment>): String? {
        val sid = selection.sessionId
        fun ready(): String? {
            val state = _state.value
            if (state.retryFileSelection !== selection || state.route !is AppRoute.Chat || state.currentSessionId != sid ||
                authRevision != selection.authRevision || composerOwner() != selection.owner || state.isStreaming || state.contextBusy || sid in pendingSendReservations) return Str.retryPickExpired
            if (!state.canRestoreRetry(selection.files)) return Str.retryDraftOccupied
            return null
        }
        ready()?.let { return it }
        if (picked.size != selection.files.size || picked.size !in 1..MAX_MESSAGE_FILE_COUNT ||
            picked.any { it.bytes.size !in 1..org.agent567.android.ui.media.MAX_MESSAGE_FILE_BYTES } ||
            picked.sumOf { it.bytes.size.toLong() } > MAX_MESSAGE_FILE_TOTAL_BYTES) return Str.retryPickMismatch
        return try {
            val matched = withContext(Dispatchers.Default) {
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
                updateVisibleSession(sid) { it.copy(retryFileSelection = selection, chatError = null) }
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
            running = { (streamJobs.keys + remoteRecoveryJobs.keys).toSet() }, canRefresh = { _state.value.mainAccessGranted && !_state.value.loggingOut })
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
                if (revision != authRevision) return@launch
                openChat(session.id, if (result.deviceId == null) ChatSurface.Cloud else ChatSurface.Desktop, session.title, result.deviceId)
                resultInboxCoordinator.markRead(result.key)
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) { if (revision == authRevision) _state.update { it.copy(desktopSessionsError = Str.resultInboxFailed) } }
        }
    }

    val sessions =
        container.sessionStore.sessions
            .stateIn(viewModelScope, SharingStarted.Eagerly, emptyList())

    private fun attachSession(
        sessionId: String,
        clearPendingImages: Boolean = true,
    ) {
        messagesCollectJob?.cancel()
        container.preferences.lastSessionId = sessionId
        draftReadJob?.cancel()
        val cachedDraft = composerDrafts[sessionId]
        val draft = cachedDraft?.text ?: drafts[sessionId].orEmpty()
        _state.update {
            it.copy(
                currentSessionId = sessionId,
                messages = if (it.currentSessionId == sessionId) it.messages else emptyList(),
                chatError = null,
                draft = draft,
                contextBusy = sessionId in contextOperations,
                isStreaming = isSessionBusy(sessionId),
                streamingStatus = streamStatuses[sessionId],
                inputPredictions = if (draft.isBlank()) inputPredictionsBySession[sessionId].orEmpty() else emptyList(),
                inputPredictionLoading = sessionId in inputPredictionLoadingSessions && draft.isBlank(),
                pendingQuestion = null,
                pendingImages = if (clearPendingImages) cachedDraft?.images.orEmpty() else it.pendingImages,
                pendingFiles = if (clearPendingImages) cachedDraft?.files.orEmpty() else it.pendingFiles,
            )
        }
        if (cachedDraft == null) {
            val revision = authRevision
            val owner = composerOwner()
            if (owner != null) draftReadJob = viewModelScope.launch {
                try {
                    val restored = draftPersistence.withLock { container.sessionStore.getDraft(sessionId, owner) }
                    if (authRevision != revision || composerOwner() != owner || _state.value.currentSessionId != sessionId || composerDrafts.containsKey(sessionId)) return@launch
                    composerDrafts[sessionId] = restored
                    drafts[sessionId] = restored.text
                    _state.update { it.copy(draft = restored.text, pendingImages = restored.images, pendingFiles = restored.files) }
                } catch (error: CancellationException) { throw error }
                catch (_: Throwable) {
                    if (authRevision == revision && _state.value.currentSessionId == sessionId) _state.update {
                        it.copy(chatError = UiError(Str.draftRestoreFailed, Str.draftRestoreFailedHint, UiErrorAction.None))
                    }
                }
            }
        }
        messagesCollectJob =
            viewModelScope.launch {
                container.sessionStore.observeMessages(sessionId).collect { list ->
                    val persistedPending = list.asReversed().firstNotNullOfOrNull { message ->
                        message.pendingQuestion?.takeIf { it.sessionId == sessionId }
                    }
                    _state.update { state ->
                        if (state.currentSessionId != sessionId) state else state.copy(
                            messages = list,
                            pendingQuestion = persistedPending ?: state.pendingQuestion?.takeIf { it.sessionId != sessionId },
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
                var persistedStreaming = assistant.status == MessageStatus.Streaming
                var recoveryNeedsHistory = false
                var historyRequired = false
                var terminalStatus: MessageStatus? = null
                container.remoteConversationGateway
                    .recoverRemoteTurn(sessionId, pending.deviceId, remoteSessionId, pending.turnId)
                    .collect { event ->
                        when (event) {
                            is ChatStreamEvent.Snapshot -> {
                                if (remoteSessionId == null) {
                                    remoteSessionId = event.remoteSessionId?.takeIf(String::isNotBlank)
                                        ?: throw RemoteTurnUnresolvedException(accepted = true)
                                    syncResolvedRemoteSessionMetadata(sessionId, pending.turnId, fetchTitle = false, recoveredRemoteId = remoteSessionId)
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
                                val localQuestion = _state.value.pendingQuestion?.takeIf { it.sessionId == sessionId } ?: assistant.pendingQuestion
                                val question = event.input
                                    ?.takeIf { event.state !in setOf("completed", "error", "aborted") && (sessionId to it.requestId) !in answeredQuestionRequests }
                                    ?.let { input ->
                                        if (localQuestion?.requestId == input.requestId && localQuestion.questions == input.questions) localQuestion
                                        else PendingQuestion(sessionId, input.requestId, input.questions)
                                    }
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
                                        )
                                    },
                                    usage = event.usage?.usage ?: assistant.usage,
                                    contextPercent = event.usage?.contextPercent ?: assistant.contextPercent,
                                    pendingQuestion = question,
                                )
                                if (!persistedStreaming) {
                                    container.sessionStore.upsertMessage(assistant)
                                    persistedStreaming = true
                                } else {
                                    container.sessionStore.upsertStreamingMessage(assistant)
                                }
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
                                        pendingQuestion = question,
                                        chatError = null,
                                    )
                                }
                            }
                            is ChatStreamEvent.State -> when (event.value) {
                                "reconnecting", "waiting_response", "thinking", "running", "retrying", "compacting", "preparing", "background" -> {
                                    val mapped = if (event.value == "running" && assistant.content.isEmpty()) "waiting_response" else event.value
                                    updateVisibleSession(sessionId) { it.copy(isStreaming = true, streamingStatus = mapped) }
                                }
                                "error" -> {
                                    val failureDetail = event.detail ?: "桌面执行失败"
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
                                            pendingQuestion = null,
                                            chatError = UiError(
                                                title = "桌面执行失败",
                                                message = event.detail ?: "请在电脑端检查模型配置和运行日志后重试",
                                                action = UiErrorAction.Retry,
                                            ),
                                        )
                                    }
                                }
                                "aborted" -> {
                                    assistant = assistant.copy(
                                        status = MessageStatus.Aborted,
                                        pendingQuestion = null,
                                        processingDurationMs = elapsedSince(assistant.createdAtEpochMs),
                                    )
                                    container.sessionStore.upsertMessage(assistant)
                                    if (!historyRequired) clearPendingRemoteTurn(sessionId, pending.turnId)
                                    terminalStatus = MessageStatus.Aborted
                                    updateVisibleSession(sessionId) {
                                        it.copy(isStreaming = false, streamingStatus = null, pendingQuestion = null)
                                    }
                                }
                                "completed" -> updateVisibleSession(sessionId) { it.copy(streamingStatus = null) }
                                else -> Unit
                            }
                            ChatStreamEvent.Done -> {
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
                                        it.copy(isStreaming = false, streamingStatus = null, pendingQuestion = null, chatError = null)
                                    }
                                }
                            }
                            is ChatStreamEvent.Error -> throw event.exception
                            else -> Unit
                        }
                    }
                val currentPending = container.sessionStore.getSession(sessionId)?.pendingRemoteTurn
                if (terminalStatus == null && currentPending?.turnId == pending.turnId) {
                    assistant = assistant.copy(
                        status = MessageStatus.Complete,
                        pendingQuestion = null,
                        processingDurationMs = assistant.processingDurationMs ?: elapsedSince(assistant.createdAtEpochMs),
                    )
                    container.sessionStore.upsertMessage(assistant)
                    if (!historyRequired) clearPendingRemoteTurn(sessionId, pending.turnId)
                    updateVisibleSession(sessionId) {
                        it.copy(isStreaming = false, streamingStatus = null, pendingQuestion = null, chatError = null)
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

    private fun currentModel(): LlmModel? {
        val id = _state.value.selectedModelId
        return (_state.value.models.firstOrNull { it.id == id } ?: _state.value.models.firstOrNull())
            ?.let { container.client.models.resolveContext(it, _state.value.active567Group) }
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
