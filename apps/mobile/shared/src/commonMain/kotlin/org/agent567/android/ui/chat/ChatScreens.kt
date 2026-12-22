package org.agent567.android.ui.chat

import androidx.compose.ui.text.TextRange
import org.agent567.android.domain.session.QueuedInput
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.material.icons.outlined.FolderOpen
import androidx.compose.material.icons.outlined.Computer

import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties

import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.filled.MoreHoriz
import androidx.compose.material.icons.filled.Language
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Switch
import org.agent567.android.ui.components.Agent567BrandIcon
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.HorizontalDivider
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.core.tween
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.HelpOutline
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.AttachFile
import androidx.compose.material.icons.filled.PhotoCamera
import androidx.compose.material.icons.filled.PhotoLibrary
import androidx.compose.material.icons.outlined.Layers
import androidx.compose.material.icons.filled.Build
import androidx.compose.material.icons.filled.Brush
import androidx.compose.material3.Switch
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.ui.window.Dialog
import androidx.compose.material.icons.filled.Check
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.filled.ContentCopy
import kotlinx.coroutines.delay

import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Code
import androidx.compose.material.icons.filled.ArrowDownward
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Stop
import androidx.compose.material.icons.automirrored.filled.VolumeUp
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.SheetValue
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.key
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.foundation.layout.WindowInsets
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.first
import org.agent567.android.core.model.ChatRole
import org.agent567.android.core.model.LlmModel
import org.agent567.android.core.model.isImageOnlyGroup
import org.agent567.android.domain.error.UiError
import org.agent567.android.domain.error.UiErrorAction
import org.agent567.android.domain.session.LocalMessage
import org.agent567.android.domain.session.MessageImage
import org.agent567.android.domain.session.MessageStatus
import org.agent567.android.domain.chat.continuableAssistantId
import org.agent567.android.domain.chat.prepareRetryTurn
import org.agent567.android.domain.session.PendingQuestion
import org.agent567.android.domain.session.ToolTrace
import org.agent567.android.domain.session.formatLocalMessageTime
import org.agent567.android.domain.device.DesktopDevice
import org.agent567.android.domain.workspace.LocalWorkspaceProject
import org.agent567.android.ui.components.EmptyState
import org.agent567.android.ui.components.TourStep
import org.agent567.android.ui.components.tourTarget
import org.agent567.android.ui.components.ListRow
import org.agent567.android.ui.components.MobileIconTile
import org.agent567.android.ui.components.Agent567ErrorBanner
import org.agent567.android.ui.LocalMotionEnabled
import org.agent567.android.ui.i18n.Str
import org.agent567.android.ui.media.rememberMessageImageBitmap
import org.agent567.android.domain.session.PendingFileAttachment
import org.agent567.android.ui.media.rememberFileAttachmentPicker
import org.agent567.android.ui.media.MessageImageLoadState
import org.agent567.android.ui.media.rememberImagePicker
import org.agent567.android.ui.media.rememberImageCapture
import org.agent567.android.ui.media.MAX_MESSAGE_IMAGE_TOTAL_BYTES
import org.agent567.android.ui.media.MAX_PICKED_IMAGE_COUNT
import org.agent567.android.ui.media.MAX_MESSAGE_FILE_BYTES
import org.agent567.android.ui.media.MAX_MESSAGE_FILE_COUNT
import org.agent567.android.ui.media.MAX_MESSAGE_FILE_TOTAL_BYTES
import org.agent567.android.ui.media.byteSize
import org.agent567.android.ui.media.pickedByteSize
import org.agent567.android.ui.navigation.ChatSurface
import org.agent567.android.ui.theme.agent567Extra

internal fun chatImeScrollTarget(imeBottomPx: Int, lastMessageIndex: Int): Int? =
    lastMessageIndex.takeIf { imeBottomPx > 0 && it >= 0 }

@Composable
fun RotatingRefreshIcon(
    isRefreshing: Boolean,
    contentDescription: String? = null,
    modifier: Modifier = Modifier,
) {
    val rotation by if (isRefreshing && LocalMotionEnabled.current) {
        val transition = rememberInfiniteTransition()
        transition.animateFloat(
            initialValue = 0f,
            targetValue = 360f,
            animationSpec = infiniteRepeatable(
                animation = tween(800, easing = LinearEasing),
                repeatMode = RepeatMode.Restart,
            ),
        )
    } else {
        remember { mutableStateOf(0f) }
    }
    Icon(
        imageVector = Icons.Default.Refresh,
        contentDescription = contentDescription,
        modifier = modifier.graphicsLayer { rotationZ = rotation },
    )
}

class ChatReadingPosition(val list: androidx.compose.foundation.lazy.LazyListState, val following: androidx.compose.runtime.MutableState<Boolean>) {
    internal val replies = ReplyMarkdownCache()
}

@Composable
fun rememberChatReadingPosition(initialIndex: Int = 0): ChatReadingPosition {
    val list = rememberLazyListState(initialFirstVisibleItemIndex = initialIndex)
    val following = androidx.compose.runtime.saveable.rememberSaveable { mutableStateOf(true) }
    return remember(list, following) { ChatReadingPosition(list, following) }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ChatScreen(
    title: String,
    surface: ChatSurface,
    messages: List<LocalMessage>,
    draft: String,
    pendingImages: List<MessageImage>,
    pendingFiles: List<PendingFileAttachment> = emptyList(),
    isStreaming: Boolean,
    streamingStatus: String? = null,
    inputPredictions: List<String> = emptyList(),
    inputPredictionLoading: Boolean = false,
    onSelectInputPrediction: (String) -> Unit = {},
    desktopHistoryLoading: Boolean = false,
    localHistoryLoading: Boolean = false,
    models: List<LlmModel>,
    selectedModel: LlmModel?,
    modelPickerOpen: Boolean,
    onSelectReasoning: ((LlmModel, String?) -> Unit)? = null,
    reasoningSaving: Boolean = false,
    modelPickerNotice: String? = null,
    onOpenServiceRoute: () -> Unit = {},
    desktopServiceRoute: String? = null,
    workspaceProject: LocalWorkspaceProject? = null,
    workspaceProjects: List<LocalWorkspaceProject> = emptyList(),
    onSelectProject: (String?) -> Unit = {},
    composerProjectId: String? = workspaceProject?.id,
    installedCommands: List<MobileSlashCommand> = emptyList(),
    listProjectFiles: suspend (String) -> List<String> = { emptyList() },
    workspaceAiWriteEnabled: Boolean = false,
    workspaceAiExecuteEnabled: Boolean = false,
    workspaceWebSearchEnabled: Boolean = false,
    onWebSearchEnabled: (Boolean) -> Unit = {},
    onOpenWorkspace: () -> Unit = {},
    activeGroup: String? = null,
    availableGroups: Map<String, org.agent567.android.core.api.ApiGroupInfoDto> = emptyMap(),
    groupPickerOpen: Boolean = false,
    onOpenContext: () -> Unit = {},
    onOpenWorkbench: () -> Unit = {},
    onOpenGroupPicker: () -> Unit = {},
    onCloseGroupPicker: () -> Unit = {},
    onSelectGroup: ((String) -> Unit)? = null,
    onRefreshCatalog: () -> Unit = {},
    catalogLoading: Boolean = false,
    groupDirectoryUnavailable: Boolean = false,
    chatCatalogUnavailable: Boolean = false,
    imageCatalogUnavailable: Boolean = false,
    chatSelectionRemoved: String? = null,
    imageSelectionRemoved: String? = null,
    onAcknowledgeCatalog: (Boolean) -> Unit = {},
    chatError: UiError?,
    pendingRemoteTurn: Boolean = false,
    onCancelPendingRemoteTurn: () -> Unit = {},
    onDraftChange: (String) -> Unit,
    onSend: () -> Unit,
    onStop: () -> Unit,
    onRetryAssistant: (String) -> Unit = {},
    onContinueAssistant: (String) -> Unit = {},
    onBack: () -> Unit,
    onOpenModelPicker: () -> Unit,
    onCloseModelPicker: () -> Unit,
    onSelectModel: (LlmModel) -> Unit,
    onErrorAction: (UiErrorAction) -> Unit,
    onDismissError: () -> Unit,
    onImagesPicked: (List<MessageImage>) -> Unit,
    onRemovePendingImage: (String) -> Unit,
    onAddPendingFile: (PendingFileAttachment) -> Unit = {},
    onRemovePendingFile: (String) -> Unit = {},
    pendingQuestion: PendingQuestion? = null,
    questionSubmitting: Boolean = false,
    onToggleQuestionOption: (String, String) -> Unit = { _, _ -> },
    onSubmitQuestion: () -> Unit = {},
    onCustomAnswer: (String, String) -> Unit = { _, _ -> },
    activeImageGroup: String? = null,
    activeImageModel: String? = null,
    imageGenEnabled: Boolean = true,
    imagePickerOpen: Boolean = false,
    availableImageModels: List<String> = emptyList(),
    imageGroupModelIds: List<String> = availableImageModels,
    imageModelsLoading: Boolean = false,
    imageGroupExpanded: Boolean = false,
    onOpenImagePicker: () -> Unit = {},
    onCloseImagePicker: () -> Unit = {},
    onToggleGroupExpanded: (Boolean) -> Unit = {},
    onToggleImageGen: (Boolean) -> Unit = {},
    onSelectImageGroup: (String) -> Unit = {},
    onSelectImageModel: (String) -> Unit = {},
    sessionId: String? = null,
    dictationDeviceId: String? = null,
    onViewComputer: (() -> Unit)? = null,
    readingPosition: ChatReadingPosition = key(sessionId ?: messages.firstOrNull()?.sessionId) { rememberChatReadingPosition() },
    onDictated: ((DictationDraftSnapshot, Long, String) -> DictationApplyResult)? = null,
    draftHandoff: DraftHandoffState = DraftHandoffState(),
    onStartDraftHandoff: (() -> Unit)? = null,
    onToggleDraftHandoffMessage: (String) -> Unit = {},
    onClearDraftHandoffSelection: () -> Unit = {},
    onExitDraftHandoff: () -> Unit = {},
    onOpenDraftHandoffPreview: () -> Unit = {},
    onDismissDraftHandoffPreview: () -> Unit = {},
    onSelectDraftHandoffDevice: (String) -> Unit = {},
    onSelectDraftHandoffTargetType: (org.agent567.android.domain.conversation.RemoteDraftTargetType) -> Unit = {},
    onSelectDraftHandoffTargetSession: (String) -> Unit = {},
    onRefreshDraftHandoffTarget: () -> Unit = {},
    onReconnectDraftHandoff: () -> Unit = {},
    onConfirmDraftHandoff: () -> Unit = {},
    draftHandoffDevices: List<DesktopDevice> = emptyList(),
    draftHandoffHasSavedPairing: Boolean = false,
    draftHandoffCurrentRemoteSessionId: String? = null,
    onOpenDrawer: (() -> Unit)? = null,
    onNewChat: () -> Unit = {},
    assistantAction: (@Composable () -> Unit)? = null,
    queuedInputs: List<QueuedInput> = emptyList(),
    onQueueMessage: ((Boolean) -> Unit)? = null,
    onRemoveQueuedInput: (String) -> Unit = {},
    onResumeQueue: () -> Unit = {},
) {
    val idle = !pendingRemoteTurn && !isStreaming
    val retryableAssistantId = if (idle) remember(messages) { prepareRetryTurn(messages)?.assistantMessageId } else null
    val continueId = if (idle && surface == ChatSurface.Cloud) remember(messages) { continuableAssistantId(messages) } else null
    val listState = readingPosition.list
    val scope = rememberCoroutineScope()
    val imeBottomPx = WindowInsets.ime.getBottom(LocalDensity.current)
    var toastNotice by remember { mutableStateOf<String?>(null) }
    var attachmentChooserOpen by remember { mutableStateOf(false) }
    val attachmentSheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val currentSessionId = sessionId ?: messages.firstOrNull()?.sessionId
    var dictatingBusy by remember(surface, currentSessionId, dictationDeviceId) { mutableStateOf(false) }
    var draftVersion by remember(surface, currentSessionId, dictationDeviceId) { mutableLongStateOf(0L) }
    var dictationSnapshot by remember(surface, currentSessionId, dictationDeviceId) { mutableStateOf<DictationDraftSnapshot?>(null) }
    var textFieldValue by remember(surface, currentSessionId, dictationDeviceId) {
        mutableStateOf(TextFieldValue(draft, TextRange(draft.length)))
    }
    if (textFieldValue.text != draft) {
        draftVersion++
        textFieldValue = TextFieldValue(draft, TextRange(draft.length))
    }
    val reader = rememberReplyReader(currentSessionId) { toastNotice = Str.replyVoiceUnavailable }

    fun appendPickedImages(picked: List<org.agent567.android.ui.media.PickedImage>) {
        var remainingBytes = (MAX_MESSAGE_IMAGE_TOTAL_BYTES - pendingImages.sumOf { it.pickedByteSize() }).coerceAtLeast(0)
        val availableCount = (MAX_PICKED_IMAGE_COUNT - pendingImages.size).coerceAtLeast(0)
        val accepted = mutableListOf<MessageImage>()
        var rejectedCount = (picked.size - availableCount).coerceAtLeast(0)
        for (image in picked.take(availableCount)) {
            if (image.bytes.isEmpty() || image.bytes.size > remainingBytes) {
                rejectedCount++
                continue
            }
            accepted += MessageImage(
                id = "pending-${image.fileName}-${image.bytes.size}-${image.bytes.hashCode()}",
                mimeType = image.mimeType,
                fileName = image.fileName,
                pendingBytes = image.bytes,
            )
            remainingBytes -= image.bytes.size
        }
        if (accepted.isNotEmpty()) onImagesPicked(accepted)
        if (rejectedCount > 0) toastNotice = Str.imageAttachmentRejected
    }

    val launchPicker =
        rememberImagePicker(
            onPicked = ::appendPickedImages,
            onRejected = { toastNotice = Str.imageAttachmentRejected },
        )

    val launchCamera = rememberImageCapture(
        onPicked = { appendPickedImages(listOf(it)) },
        onRejected = { toastNotice = Str.imageAttachmentRejected },
    )

    val launchFilePicker = rememberFileAttachmentPicker(
        onPicked = { pickedFiles ->
            var countRemaining = (MAX_MESSAGE_FILE_COUNT - pendingFiles.size).coerceAtLeast(0)
            var bytesRemaining = (MAX_MESSAGE_FILE_TOTAL_BYTES - pendingFiles.sumOf { it.byteSize() }).coerceAtLeast(0)
            pickedFiles.forEach { picked ->
                if (countRemaining <= 0) {
                    toastNotice = Str.documentAttachmentLimit
                } else if (picked.bytes.isEmpty() || picked.bytes.size > MAX_MESSAGE_FILE_BYTES || picked.bytes.size > bytesRemaining) {
                    toastNotice = Str.documentAttachmentRejected
                } else {
                    onAddPendingFile(
                        PendingFileAttachment(
                            id = "file-${picked.fileName.hashCode()}-${picked.bytes.size}-${picked.bytes.hashCode()}",
                            fileName = picked.fileName,
                            mimeType = picked.mimeType,
                            bytes = picked.bytes,
                        ),
                    )
                    countRemaining--
                    bytesRemaining -= picked.bytes.size
                }
            }
        },
        onRejected = { toastNotice = Str.documentAttachmentRejected },
    )

    var followTail by readingPosition.following
    val showJumpToBottom = messages.isNotEmpty() && !followTail && listState.canScrollForward
    // A bottom overlay can intercept taps on a tool row just scrolled into a short viewport.
    val compactHeight = 190.dp
    val compactHeightPx = with(LocalDensity.current) { compactHeight.roundToPx() }
    val compactViewport by remember(listState, compactHeightPx) {
        derivedStateOf { listState.layoutInfo.viewportSize.height < compactHeightPx }
    }
    val readingScroll = remember(listState, currentSessionId) {
        object : NestedScrollConnection {
            override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
                if (source == NestedScrollSource.UserInput && available.y > 0 && listState.canScrollBackward) followTail = false
                return Offset.Zero
            }
            override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
                if (consumed.y < 0 && !listState.canScrollForward) followTail = true
                return Offset.Zero
            }
        }
    }
    // Accessibility and keyboard scrolling can bypass nested touch scroll dispatch.
    LaunchedEffect(listState) {
        snapshotFlow { listState.lastScrolledBackward && listState.canScrollForward }.collect { reviewing ->
            if (reviewing) followTail = false
        }
    }
    val tailIndex = messages.size + if (desktopHistoryLoading) 1 else 0
    val imeScrollTarget = chatImeScrollTarget(imeBottomPx, tailIndex)
    LaunchedEffect(currentSessionId, tailIndex, imeScrollTarget, followTail) {
        if (followTail && messages.isNotEmpty()) {
            // The zero-height footer anchors the end even when one answer is taller than the screen.
            snapshotFlow {
                val layout = listState.layoutInfo
                val last = layout.visibleItemsInfo.lastOrNull()
                if (!listState.canScrollForward || listState.isScrollInProgress || layout.totalItemsCount <= tailIndex || last == null) null
                else Triple(last.index, last.offset + last.size, layout.viewportEndOffset)
            }.collect { geometry ->
                if (geometry != null && followTail && !listState.isScrollInProgress) listState.scrollToItem(tailIndex)
            }
        }
    }

    val imageSaver = org.agent567.android.ui.media.rememberImageSaver()
    var previewImage by remember { mutableStateOf<MessageImage?>(null) }

    val canSend =
        !isStreaming &&
            !pendingRemoteTurn &&
            !dictatingBusy &&
            (draft.isNotBlank() || pendingImages.isNotEmpty() || pendingFiles.isNotEmpty())
    val query = if (surface == ChatSurface.Cloud && pendingQuestion == null && textFieldValue.selection.collapsed) {
        composerQuery(textFieldValue.text, textFieldValue.selection.start)
    } else null
    var dismissed by remember(currentSessionId, query, draft) { mutableStateOf(false) }
    var pendingSearch by remember(surface, currentSessionId, draft) { mutableStateOf<TextFieldValue?>(null) }
    var choosingProject by remember(surface, currentSessionId) { mutableStateOf(false) }
    if (choosingProject) {
        ChatProjectDialog(
            projects = workspaceProjects,
            selectedId = composerProjectId,
            allowWrites = workspaceAiWriteEnabled,
            allowExecution = workspaceAiExecuteEnabled,
            onSelect = { id ->
                choosingProject = false
                onSelectProject(id)
            },
            onOpenWorkspace = {
                choosingProject = false
                onOpenWorkspace()
            },
            onDismiss = { choosingProject = false },
        )
    }
    fun insertCommand(value: TextFieldValue) {
        draftVersion++
        textFieldValue = value
        onDraftChange(value.text)
        dismissed = true
    }
    pendingSearch?.let { replacement ->
        AlertDialog(
            onDismissRequest = { pendingSearch = null },
            title = { Text("开启联网搜索？") },
            text = { Text("所有手机对话都可使用联网搜索。搜索词将发给必应，必要时改用 DuckDuckGo。可在「对话选项」中关闭。") },
            confirmButton = {
                TextButton(onClick = {
                    pendingSearch = null
                    onWebSearchEnabled(true)
                    insertCommand(replacement)
                }) { Text("开启并填入") }
            },
            dismissButton = { TextButton(onClick = { pendingSearch = null }) { Text("取消") } },
        )
    }
    val maxInputHeight = (LocalConfiguration.current.screenHeightDp * 0.35f).dp.coerceAtLeast(100.dp)

    Scaffold(
        containerColor = MaterialTheme.agent567Extra.pageBackground,
        topBar = {
            val phone = surface == ChatSurface.Cloud
            var optionsOpen by remember(currentSessionId) { mutableStateOf(false) }
            val chooseModel = if (phone && activeGroup == null) onOpenGroupPicker else onOpenModelPicker
            TopAppBar(
                title = {
                    Column {
                        if (phone) {
                            Row(Modifier.heightIn(min = 48.dp).clickable(onClick = chooseModel),
                                verticalAlignment = Alignment.CenterVertically) {
                                Column(Modifier.weight(1f, fill = false)) {
                                    val modelLabel = if (activeGroup == null) Str.mobileChooseMainGroup else selectedModel?.displayNameWithEffort() ?: Str.mobileChooseModel
                                    val assistant = assistantAction != null
                                    Text(
                                        title.ifBlank { if (assistant) Str.tabAssistant else Str.newConversation },
                                        style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis,
                                    )
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        val detail = when {
                                            isStreaming -> streamingStatusLabel(streamingStatus)
                                            assistant && title != Str.tabAssistant -> Str.tabAssistant
                                            !assistant && messages.isNotEmpty() -> Str.sessionsTitle
                                            else -> null
                                        }
                                        if (detail != null) Text("$detail · ", style = MaterialTheme.typography.labelSmall,
                                            maxLines = 1, color = MaterialTheme.agent567Extra.secondaryText)
                                        Text(modelLabel, style = MaterialTheme.typography.labelSmall, modifier = Modifier.weight(1f, fill = false),
                                            maxLines = 1, overflow = TextOverflow.Ellipsis, color = MaterialTheme.agent567Extra.secondaryText)
                                        Icon(Icons.Default.ExpandMore, null, Modifier.size(16.dp), tint = MaterialTheme.agent567Extra.secondaryText)
                                    }
                                }
                            }
                        } else {
                            Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleMedium)
                            Text(if (isStreaming) streamingStatusLabel(streamingStatus) else Str.generatedByDesktop,
                                style = MaterialTheme.typography.labelSmall, color = MaterialTheme.agent567Extra.secondaryText,
                                maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                },
                navigationIcon = {
                    if (onOpenDrawer != null) {
                        IconButton(onClick = onOpenDrawer, modifier = Modifier.tourTarget(TourStep.Menu)) { Icon(Icons.Default.Menu, "打开导航") }
                    } else IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, Str.back) }
                },
                actions = {
                    if (showJumpToBottom && compactViewport) {
                        IconButton(onClick = { followTail = true }) {
                            Icon(Icons.Default.ArrowDownward, contentDescription = Str.newContent)
                        }
                    } else if (phone && workspaceProject != null && !draftHandoff.selectionMode) {
                        IconButton(onClick = { choosingProject = true }) {
                            Icon(Icons.Outlined.FolderOpen, contentDescription = "切换绑定项目，当前为${workspaceProject.name}")
                        }
                    }
                    if (phone && draftHandoff.selectionMode) {
                        IconButton(onClick = onExitDraftHandoff) { Icon(Icons.Default.Close, Str.cancel) }
                    } else if (phone && currentSessionId != null) {
                        assistantAction?.invoke()
                    }
                    if (!phone && onViewComputer != null) {
                        IconButton(onClick = onViewComputer) { Icon(Icons.Outlined.Computer, Str.remoteViewChatDevice) }
                    }
                    Box {
                        IconButton(onClick = { optionsOpen = true }) { Icon(Icons.Default.MoreHoriz, "对话选项") }
                        DropdownMenu(expanded = optionsOpen, onDismissRequest = { optionsOpen = false }) {
                            fun choose(action: () -> Unit) {
                                optionsOpen = false
                                action()
                            }
                            if (phone) {
                                DropdownMenuItem(text = { Text(Str.mobileChooseGroup) }, leadingIcon = { Icon(Icons.Default.Tune, null) },
                                    onClick = { choose(onOpenGroupPicker) })
                                DropdownMenuItem(text = { Text(if (!imageGenEnabled) Str.mobileDrawingOff else
                                    activeImageModel?.let { Str.mobileDrawingModel(it) } ?: Str.mobileDrawingSetup) },
                                    leadingIcon = { Icon(Icons.Default.Brush, null) }, onClick = { choose(onOpenImagePicker) })
                                DropdownMenuItem(
                                    text = {
                                        Column {
                                            Text("联网搜索")
                                            Text("必应 · DuckDuckGo", style = MaterialTheme.typography.labelSmall,
                                                color = MaterialTheme.agent567Extra.secondaryText)
                                        }
                                    },
                                    leadingIcon = { Icon(Icons.Default.Language, null) },
                                    trailingIcon = { Switch(checked = workspaceWebSearchEnabled, onCheckedChange = null) },
                                    onClick = { choose { onWebSearchEnabled(!workspaceWebSearchEnabled) } },
                                )
                                DropdownMenuItem(
                                    text = {
                                        Column {
                                            Text("绑定项目")
                                            Text(workspaceProject?.name ?: if (composerProjectId == null) Str.chatWorkspaceUnbound else "项目暂不可用",
                                                style = MaterialTheme.typography.labelSmall,
                                                color = MaterialTheme.agent567Extra.secondaryText,
                                                maxLines = 1, overflow = TextOverflow.Ellipsis)
                                        }
                                    },
                                    leadingIcon = { Icon(Icons.Default.FolderOpen, null) },
                                    onClick = { choose { choosingProject = true } },
                                )
                                HorizontalDivider(color = MaterialTheme.agent567Extra.border)
                                if (currentSessionId != null) DropdownMenuItem(
                                    text = { Text("新建普通对话") },
                                    leadingIcon = { Icon(Icons.Default.Add, null) },
                                    onClick = { choose(onNewChat) },
                                )
                            }
                            DropdownMenuItem(text = { Text(Str.workbenchTitle) }, leadingIcon = { Icon(Icons.Outlined.FolderOpen, null) },
                                onClick = { choose(onOpenWorkbench) })
                            DropdownMenuItem(text = { Text(Str.contextManage) }, leadingIcon = { Icon(Icons.Outlined.Layers, null) },
                                onClick = { choose(onOpenContext) })
                            if (phone && onStartDraftHandoff != null && !draftHandoff.selectionMode) {
                                DropdownMenuItem(text = { Text(Str.draftHandoffStart) }, leadingIcon = { Icon(Icons.Default.ContentCopy, null) },
                                    onClick = { choose(onStartDraftHandoff) })
                            }
                        }
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.agent567Extra.pageBackground),
            )
        },
        bottomBar = {
            Column(
                Modifier
                    .fillMaxWidth()
                    .wrapContentWidth()
                    .widthIn(max = 760.dp)
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .imePadding(),
            ) {
                draftHandoff.notice?.let { notice ->
                    Text(
                        text = notice,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.agent567Extra.amberAccent,
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
                    )
                }
                if (surface == ChatSurface.Cloud && draftHandoff.selectionMode) {
                    DraftHandoffSelectionBar(
                        selectedCount = draftHandoff.selectedMessageIds.size,
                        formattedText = formatDraftHandoffText(messages, draftHandoff.selectedMessageIds),
                        onCancel = onExitDraftHandoff,
                        onPreviewSend = onOpenDraftHandoffPreview,
                    )
                }
                if (surface == ChatSurface.Cloud) {
                    chatSelectionRemoved?.let { removed ->
                        RemovedCatalogSelection(removed, selectedModel?.id, { onAcknowledgeCatalog(false) }, onOpenModelPicker)
                    }
                    if (imageGenEnabled) imageSelectionRemoved?.let { removed ->
                        RemovedCatalogSelection(removed, activeImageModel, { onAcknowledgeCatalog(true) }, onOpenImagePicker)
                    }
                }
                if (chatError != null) {
                    Agent567ErrorBanner(
                        error = chatError,
                        onDismiss = onDismissError,
                        onAction = onErrorAction,
                        retryAction = continueId?.let { id ->
                            org.agent567.android.ui.components.ErrorBannerAction(Str.continueResponse) { onContinueAssistant(id) }
                        },
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                        secondaryAction = when {
                            pendingRemoteTurn -> org.agent567.android.ui.components.ErrorBannerAction(Str.remoteTurnCancel, onCancelPendingRemoteTurn)
                            surface == ChatSurface.Cloud && chatError.action == UiErrorAction.Retry ->
                                org.agent567.android.ui.components.ErrorBannerAction(Str.serviceRouteErrorAction, onOpenServiceRoute)
                            else -> null
                        },
                    )
                }
                if (pendingImages.isNotEmpty()) {
                    PendingImageRow(
                        images = pendingImages,
                        onRemove = onRemovePendingImage,
                    )
                }
                if (pendingFiles.isNotEmpty()) {
                    LazyRow(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        items(pendingFiles, key = { it.id }) { document ->
                            Surface(
                                shape = RoundedCornerShape(12.dp),
                                color = MaterialTheme.colorScheme.surface,
                                border = BorderStroke(1.dp, MaterialTheme.agent567Extra.border.copy(alpha = 0.8f)),
                            ) {
                                Row(
                                    modifier = Modifier.padding(start = 10.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    Icon(Icons.Default.AttachFile, contentDescription = null, modifier = Modifier.size(16.dp), tint = MaterialTheme.agent567Extra.amberAccent)
                                    Column(Modifier.widthIn(max = 180.dp)) {
                                        Text(document.fileName, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                        Text("${document.mimeType} · ${formatAttachmentSize(document.bytes.size.toLong())}", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.agent567Extra.secondaryText, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    }
                                    IconButton(onClick = { onRemovePendingFile(document.id) }, modifier = Modifier.size(48.dp)) {
                                        Icon(Icons.Default.Close, contentDescription = Str.removeDocumentAttachment, modifier = Modifier.size(16.dp))
                                    }
                                }
                            }
                        }
                    }
                }
                if (query != null && !dismissed) {
                    key(currentSessionId, composerProjectId) {
                        ComposerMenu(
                            query = query,
                            commands = composerCommands(installedCommands, !isStreaming && query.start == 0,
                                workspaceProject != null, workspaceWebSearchEnabled, selectedModel?.tools != false),
                            projectId = composerProjectId,
                            listFiles = listProjectFiles,
                            onDismiss = { dismissed = true },
                            onSelect = { command ->
                                val (next, cursor) = query.insert(textFieldValue.text, command)
                                val replacement = TextFieldValue(next, TextRange(cursor))
                                when {
                                    command.id == "web_search" && selectedModel?.tools == false -> onOpenModelPicker()
                                    command.id == "web_search" && !workspaceWebSearchEnabled -> pendingSearch = replacement
                                    else -> insertCommand(replacement)
                                }
                            },
                            modifier = Modifier.weight(1f, fill = false),
                        )
                    }
                }
                AnimatedVisibility(
                    visible = pendingQuestion != null,
                    modifier = Modifier.weight(1f, fill = false),
                    enter = fadeIn(tween(200)) + expandVertically(tween(200)),
                    exit = fadeOut(tween(180)) + shrinkVertically(tween(180)),
                ) {
                    pendingQuestion?.let { request ->
                        key(request.sessionId, request.requestId) {
                            QuestionPrompt(
                                pending = request,
                                submitting = questionSubmitting,
                                onToggle = onToggleQuestionOption,
                                onSubmit = onSubmitQuestion,
                                onCustomAnswer = onCustomAnswer,
                            )
                        }
                    }
                }
                if (queuedInputs.isEmpty() && draft.isBlank() && (inputPredictions.isNotEmpty() || inputPredictionLoading)) {
                    Row(
                        modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 4.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        if (inputPredictionLoading) {
                            Surface(
                                shape = RoundedCornerShape(50),
                                color = MaterialTheme.colorScheme.surface,
                                border = BorderStroke(1.dp, MaterialTheme.agent567Extra.border.copy(alpha = 0.8f)),
                            ) {
                                Text(
                                    Str.inputPredictionLoading,
                                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.agent567Extra.secondaryText,
                                    maxLines = 1,
                                )
                            }
                        }
                        inputPredictions.forEach { suggestion ->
                            Surface(
                                onClick = { onSelectInputPrediction(suggestion) },
                                shape = RoundedCornerShape(50),
                                color = MaterialTheme.colorScheme.surface,
                                border = BorderStroke(1.dp, MaterialTheme.agent567Extra.border.copy(alpha = 0.8f)),
                            ) {
                                Text(
                                    suggestion,
                                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                                    style = MaterialTheme.typography.labelSmall,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                }
                key(currentSessionId) {
                    val phone = surface == ChatSurface.Cloud
                    val queueable = isStreaming && draft.isNotBlank() && pendingImages.isEmpty() && pendingFiles.isEmpty() &&
                        (!phone || parseMobileSlashRequest(draft)?.command == null)
                    ChatQueueBar(
                        inputs = queuedInputs,
                        allowInsert = phone && streamingStatus != "tool:generate_image",
                        onQueue = onQueueMessage.takeIf { queueable },
                        onRemove = onRemoveQueuedInput,
                        onResume = onResumeQueue.takeIf { idle && !desktopHistoryLoading && pendingQuestion == null },
                    )
                }
                InputDock(
                    value = textFieldValue,
                    isStreaming = isStreaming,
                    sendEnabled = canSend,
                    onValueChange = { nextValue ->
                        val textChanged = nextValue.text != textFieldValue.text
                        textFieldValue = nextValue
                        if (textChanged) {
                            draftVersion++
                            onDraftChange(nextValue.text)
                        }
                    },
                    onSend = {
                        if (canSend) {
                            if (surface == ChatSurface.Cloud && activeGroup != null && selectedModel == null &&
                                parseMobileSlashRequest(draft)?.command?.id != "image") onOpenModelPicker()
                            else onSend()
                        }
                    },
                    onStop = onStop,
                    onAttach = { attachmentChooserOpen = true },
                    maxHeight = maxInputHeight,
                    dictation = {
                        if (!isStreaming && onDictated != null) androidx.compose.runtime.key(surface, currentSessionId, dictationDeviceId) {
                            DraftDictationButton(
                                onStart = {
                                    reader.stop()
                                    dictationSnapshot = DictationDraftSnapshot(
                                        sessionId = currentSessionId,
                                        draftVersion = draftVersion,
                                        baseDraft = textFieldValue.text,
                                        selectionStart = textFieldValue.selection.min,
                                        selectionEnd = textFieldValue.selection.max,
                                    )
                                },
                                onResult = { text ->
                                    val result = dictationSnapshot?.let { onDictated(it, draftVersion, text) } ?: DictationApplyResult.Ignored
                                    dictationSnapshot = null
                                    when (result) {
                                        is DictationApplyResult.Success -> {
                                            draftVersion++
                                            textFieldValue = TextFieldValue(result.newDraft, TextRange(result.newSelectionCursor))
                                        }
                                        is DictationApplyResult.TooLong -> {
                                            toastNotice = Str.dictationTooLong
                                        }
                                        is DictationApplyResult.Ignored -> Unit
                                    }
                                },
                                onNotice = { toastNotice = it },
                                onBusyChange = { busy ->
                                    if (busy) reader.stop()
                                    dictatingBusy = busy
                                },
                            )
                        }
                    },
                    modelControls = if (surface == ChatSurface.Cloud) null else {
                        {
                            Row(
                                modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp),
                            ) {
                                Surface(
                                    onClick = onOpenModelPicker,
                                    shape = RoundedCornerShape(12.dp),
                                    color = Color.Transparent,
                                    modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                                ) {
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                                    ) {
                                        Icon(Icons.Default.AutoAwesome, contentDescription = null, modifier = Modifier.size(14.dp))
                                        Spacer(Modifier.width(6.dp))
                                        Text(
                                            selectedModel?.let { "${it.displayGroupName()} · ${it.displayNameWithEffort()}" }
                                                ?: if (catalogLoading) "正在读取电脑模型" else "选择电脑对话模型",
                                            style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                            modifier = Modifier.weight(1f),
                                        )
                                        Icon(Icons.Default.ArrowDropDown, contentDescription = null, modifier = Modifier.size(16.dp))
                                    }
                                }
                            }
                        }
                    },
                )
            }
        },
    ) { padding ->
        BoxWithConstraints(
            Modifier.padding(padding).fillMaxSize(),
            contentAlignment = Alignment.TopCenter,
        ) {
            val compact = maxHeight < compactHeight
            if (messages.isEmpty() && localHistoryLoading && !desktopHistoryLoading) return@BoxWithConstraints
            if (messages.isEmpty()) {
                Column(
                    Modifier
                        .fillMaxSize()
                        .verticalScroll(rememberScrollState())
                        .padding(horizontal = 24.dp, vertical = 20.dp),
                    verticalArrangement = Arrangement.Center,
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    if (desktopHistoryLoading) {
                        CircularProgressIndicator()
                        Spacer(Modifier.height(12.dp))
                        Text(Str.loadingDesktopHistory, color = MaterialTheme.agent567Extra.secondaryText)
                    } else if (surface == ChatSurface.Cloud && workspaceProject != null) {
                        Text(
                            workspaceProject.name,
                            style = if (compact) MaterialTheme.typography.titleLarge else MaterialTheme.typography.headlineSmall,
                            fontWeight = FontWeight.Medium,
                            textAlign = TextAlign.Center,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Spacer(Modifier.height(8.dp))
                        Text(
                            "输入 @ 选择项目文件",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.agent567Extra.secondaryText,
                            textAlign = TextAlign.Center,
                        )
                    } else if (surface == ChatSurface.Cloud) {
                        if (!compact) {
                            Agent567BrandIcon(Modifier.size(68.dp))
                            Spacer(Modifier.height(20.dp))
                        }
                        Text("今天想聊点什么？", style = if (compact) MaterialTheme.typography.titleLarge else MaterialTheme.typography.headlineSmall,
                            fontWeight = FontWeight.Medium, textAlign = TextAlign.Center)
                    } else {
                        MobileIconTile(
                            icon = Icons.Outlined.Computer,
                            accent = true,
                            modifier = Modifier.size(48.dp),
                        )
                        Spacer(Modifier.height(14.dp))
                        Text(
                            text = Str.pairDesktop,
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.SemiBold,
                            textAlign = TextAlign.Center,
                        )
                        Spacer(Modifier.height(6.dp))
                        Text(
                            text = "输入消息，开始在电脑上处理任务。",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.agent567Extra.secondaryText,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.widthIn(max = 300.dp),
                        )
                    }
                }
            } else {
                val ready = key(readingPosition) {
                    readingPosition.replies.readyForFirstLayout {
                        if (followTail) messages.lastLongReplySection() else null
                    }
                }
                if (!ready) return@BoxWithConstraints
                LazyColumn(
                    state = listState,
                    modifier = Modifier.widthIn(max = 760.dp).fillMaxSize().nestedScroll(readingScroll),
                    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 14.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    if (desktopHistoryLoading) {
                        item {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center) {
                                CircularProgressIndicator(modifier = Modifier.size(18.dp))
                                Spacer(Modifier.width(8.dp))
                                Text(Str.loadingDesktopHistory, color = MaterialTheme.agent567Extra.secondaryText)
                            }
                        }
                    }
                    items(messages, key = { it.id }) { msg ->
                        androidx.compose.runtime.CompositionLocalProvider(LocalReplyMarkdownCache provides readingPosition.replies) {
                            MessageBubble(
                                message = msg,
                                streamingStatus = streamingStatus,
                                onImageClick = { previewImage = it },
                                onCopyToast = { toastNotice = it },
                                onEdit = { onDraftChange(it) },
                                reader = if (dictatingBusy) null else reader,
                                hasDraft = draft.isNotBlank() || pendingImages.isNotEmpty() || pendingFiles.isNotEmpty(),
                                canRetry = msg.id == retryableAssistantId,
                                onContinue = if (msg.id == continueId) ({ onContinueAssistant(msg.id) }) else null,
                                onRetry = { onRetryAssistant(msg.id) },
                                onLongClick = if (surface == ChatSurface.Cloud && draftHandoff.selectionMode && isMessageSelectableForDraftHandoff(msg))
                                    { id -> onToggleDraftHandoffMessage(id) } else null,
                                selectedForDraftHandoff = msg.id in draftHandoff.selectedMessageIds,
                            )
                        }
                    }
                    item { Spacer(Modifier.height(0.dp)) }
                }
                if (showJumpToBottom && !compactViewport) {
                    Surface(
                        onClick = { followTail = true },
                        shape = RoundedCornerShape(20.dp),
                        color = MaterialTheme.colorScheme.surface,
                        border = BorderStroke(1.dp, MaterialTheme.agent567Extra.border),
                        shadowElevation = 2.dp,
                        modifier = Modifier.align(Alignment.BottomCenter).padding(bottom = 10.dp).heightIn(min = 48.dp),
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Icon(
                                Icons.Default.ArrowDownward,
                                contentDescription = null,
                                modifier = Modifier.size(16.dp),
                                tint = MaterialTheme.agent567Extra.amberAccent,
                            )
                            Text(
                                Str.newContent,
                                style = MaterialTheme.typography.labelMedium,
                                fontWeight = FontWeight.Medium,
                            )
                        }
                    }
                }
            }
        }
    }


    if (draftHandoff.previewOpen) {
        DraftHandoffSheet(
            state = draftHandoff,
            messages = messages,
            devices = draftHandoffDevices,
            hasSavedPairing = draftHandoffHasSavedPairing,
            currentRemoteSessionId = draftHandoffCurrentRemoteSessionId,
            onDismiss = onDismissDraftHandoffPreview,
            onSelectDevice = onSelectDraftHandoffDevice,
            onSelectTargetType = onSelectDraftHandoffTargetType,
            onSelectTargetSession = onSelectDraftHandoffTargetSession,
            onRefreshTarget = onRefreshDraftHandoffTarget,
            onReconnectDesktop = onReconnectDraftHandoff,
            onConfirmSend = onConfirmDraftHandoff,
        )
    }

    if (imagePickerOpen) {
        ModalBottomSheet(
            onDismissRequest = onCloseImagePicker,
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        ) {
            Column(
                Modifier
                    .padding(horizontal = 16.dp, vertical = 8.dp)
                    .verticalScroll(rememberScrollState()),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("智能绘图配置", style = MaterialTheme.typography.titleMedium)
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            if (imageGenEnabled) "已启用" else "已关闭",
                            style = MaterialTheme.typography.labelMedium,
                            color = if (imageGenEnabled) MaterialTheme.colorScheme.primary else MaterialTheme.agent567Extra.secondaryText,
                        )
                        Spacer(Modifier.width(8.dp))
                        Switch(
                            checked = imageGenEnabled,
                            onCheckedChange = onToggleImageGen,
                        )
                    }
                }
                Text(
                    "开启后，对话时主模型可自动调用画图工具扩写提示词并生成画面",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.agent567Extra.secondaryText,
                )
                Spacer(Modifier.height(16.dp))

                if (imageGenEnabled) {
                    if (groupDirectoryUnavailable) CatalogReadFailure("分组", availableGroups.isNotEmpty(), onRefreshCatalog)
                    if (imageCatalogUnavailable) CatalogReadFailure("绘图模型", availableImageModels.isNotEmpty(), onRefreshCatalog)
                    // 第一级：画图分组（支持自动折叠联动）
                    Card(
                        shape = RoundedCornerShape(10.dp),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.4f)),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(Modifier.padding(12.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column {
                                    Text("画图分组", style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.Bold))
                                    Text(
                                        if (activeImageGroup != null) "当前：${activeImageGroup.ifEmpty { Str.mobileDefaultGroup }}" else "未选择分组（请点击选择）",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.primary,
                                    )
                                }
                                TextButton(onClick = { onToggleGroupExpanded(!imageGroupExpanded) }) {
                                    Text(if (imageGroupExpanded) "收起分组" else "更改分组")
                                }
                            }

                            AnimatedVisibility(
                                visible = imageGroupExpanded || activeImageGroup == null,
                                enter = fadeIn() + expandVertically(),
                                exit = fadeOut() + shrinkVertically(),
                            ) {
                                Column(Modifier.padding(top = 8.dp)) {
                                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.3f))
                                    Spacer(Modifier.height(6.dp))
                                    availableGroups.keys.forEach { groupName ->
                                        val isSelected = groupName == activeImageGroup
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .clip(RoundedCornerShape(6.dp))
                                                .background(if (isSelected) MaterialTheme.colorScheme.primary.copy(alpha = 0.12f) else Color.Transparent)
                                                .clickable {
                                                    onSelectImageGroup(groupName)
                                                }
                                                .padding(horizontal = 8.dp, vertical = 8.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                        ) {
                                            Text(
                                                groupName.ifEmpty { Str.mobileDefaultGroup },
                                                style = MaterialTheme.typography.bodyMedium.copy(fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Normal),
                                                color = if (isSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
                                            )
                                            if (isSelected) {
                                                Icon(Icons.Default.Check, contentDescription = null, modifier = Modifier.size(16.dp), tint = MaterialTheme.colorScheme.primary)
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }

                    Spacer(Modifier.height(16.dp))

                    // 第二级：展现该分组下的生图模型
                    Text("绘图模型", style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.Bold))
                    Text("选择生成画面的底层模型", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.agent567Extra.secondaryText)
                    Spacer(Modifier.height(8.dp))

                    if (activeImageGroup == null) {
                        Text("请先在上方选择画图分组", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.agent567Extra.secondaryText)
                    } else {
                        if (imageModelsLoading) androidx.compose.material3.LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                        ImageModelChoices(activeImageGroup, availableImageModels, imageGroupModelIds, activeImageModel, onSelectImageModel)
                    }
                }
                Spacer(Modifier.height(28.dp))
            }
        }
    }

    if (attachmentChooserOpen) {
        ModalBottomSheet(
            onDismissRequest = { attachmentChooserOpen = false },
            sheetState = attachmentSheetState,
            shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
        ) {
            Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 20.dp)) {
                AttachmentActionRow(
                    icon = Icons.Default.PhotoLibrary,
                    title = Str.choosePhoto,
                    subtitle = Str.choosePhotoHint,
                    onClick = {
                        scope.launch { attachmentSheetState.hide(); attachmentChooserOpen = false; launchPicker() }
                    },
                )
                AttachmentActionRow(
                    icon = Icons.Default.PhotoCamera,
                    title = Str.takePhoto,
                    subtitle = Str.takePhotoHint,
                    onClick = {
                        scope.launch { attachmentSheetState.hide(); attachmentChooserOpen = false; launchCamera() }
                    },
                )
                AttachmentActionRow(
                    icon = Icons.Default.AttachFile,
                    title = Str.importDocument,
                    subtitle = Str.importDocumentHint,
                    onClick = {
                        scope.launch { attachmentSheetState.hide(); attachmentChooserOpen = false; launchFilePicker() }
                    },
                )
            }
        }
    }

    if (groupPickerOpen) {
        val groupSheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        var groupSheetClosing by remember { mutableStateOf(false) }
        val finishClosingGroupPicker = {
            if (!groupSheetClosing) {
                groupSheetClosing = true
                scope.launch {
                    if (groupSheetState.targetValue != SheetValue.Hidden) {
                        groupSheetState.hide()
                    }
                    snapshotFlow { groupSheetState.currentValue }
                        .first { it == SheetValue.Hidden }
                    onCloseGroupPicker()
                }
            }
        }
        ModalBottomSheet(
            // A drag may already be animating toward Hidden when this callback runs.
            // Reuse that transition instead of starting a competing hide animation.
            onDismissRequest = finishClosingGroupPicker,
            sheetState = groupSheetState,
        ) {
            Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("567 API 接入分组", style = MaterialTheme.typography.titleMedium)
                    IconButton(onClick = onRefreshCatalog) {
                        RotatingRefreshIcon(isRefreshing = catalogLoading, contentDescription = "刷新缓存")
                    }
                }
                Spacer(Modifier.height(4.dp))
                Text("纵向选择分组，切换后立即自动加载对应模型", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.agent567Extra.secondaryText)
                if (groupDirectoryUnavailable) CatalogReadFailure("分组", availableGroups.isNotEmpty(), onRefreshCatalog)
                Spacer(Modifier.height(12.dp))

                val sortedGroups = remember(availableGroups, activeGroup) {
                    val list = availableGroups.keys.filterNot(::isImageOnlyGroup)
                    if (activeGroup != null && activeGroup in list) {
                        listOf(activeGroup) + list.filter { it != activeGroup }
                    } else {
                        list
                    }
                }

                Column(Modifier.verticalScroll(rememberScrollState())) {
                    sortedGroups.forEach { groupName ->
                        val isSelected = groupName == activeGroup
                        val info = availableGroups[groupName]
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(8.dp))
                                .background(if (isSelected) MaterialTheme.colorScheme.primary.copy(alpha = 0.08f) else Color.Transparent)
                                .clickable {
                                    onSelectGroup?.invoke(groupName)
                                    finishClosingGroupPicker()
                                }
                                .padding(vertical = 12.dp, horizontal = 10.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(Modifier.weight(1f)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(
                                        groupName.ifEmpty { Str.mobileDefaultGroup },
                                        style = MaterialTheme.typography.bodyMedium.copy(
                                            fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Medium
                                        ),
                                        color = if (isSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
                                    )
                                    Spacer(Modifier.width(8.dp))
                                    Text(
                                        "${info?.ratio ?: 1.0}x 倍率",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.primary,
                                    )
                                    if (isSelected) {
                                        Spacer(Modifier.width(6.dp))
                                        Text(
                                            "当前选择",
                                            style = MaterialTheme.typography.labelSmall,
                                            color = MaterialTheme.colorScheme.primary,
                                        )
                                    }
                                }
                                if (!info?.desc.isNullOrBlank()) {
                                    Spacer(Modifier.height(2.dp))
                                    Text(info?.desc.orEmpty(), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.agent567Extra.secondaryText)
                                }
                            }
                            if (isSelected) {
                                Icon(Icons.Default.Check, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                            }
                        }
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.3f))
                    }
                }
                Spacer(Modifier.height(24.dp))
            }
        }
    }

    if (modelPickerOpen) {
        ModalBottomSheet(
            onDismissRequest = onCloseModelPicker,
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        ) {
            Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
                if (surface == ChatSurface.Desktop) Text(Str.desktopServiceRoute(desktopServiceRoute), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        if (surface == ChatSurface.Desktop) "电脑当前会话 · 模型列表" else "${activeGroup?.ifEmpty { Str.mobileDefaultGroup } ?: "未选分组"} · 模型列表",
                        modifier = Modifier.weight(1f), maxLines = 2, overflow = TextOverflow.Ellipsis,
                        style = MaterialTheme.typography.titleMedium,
                    )
                    IconButton(onClick = onRefreshCatalog, enabled = !catalogLoading && !reasoningSaving) {
                        RotatingRefreshIcon(isRefreshing = catalogLoading, contentDescription = "刷新")
                    }
                }
                modelPickerNotice?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
                if (reasoningSaving) LinearProgressIndicator(Modifier.fillMaxWidth())
                if (surface == ChatSurface.Cloud && chatCatalogUnavailable) CatalogReadFailure("模型", models.isNotEmpty(), onRefreshCatalog)
                if (models.isEmpty() && !(surface == ChatSurface.Cloud && chatCatalogUnavailable)) {
                    EmptyState(title = Str.noModels, subtitle = "正在拉取或该分组暂无模型，点击右上角刷新")
                } else {
                    val grouped = remember(models, surface) {
                        if (surface == ChatSurface.Desktop) models.groupBy { it.displayGroupName() }
                        else mapOf("" to models)
                    }
                    LazyColumn(Modifier.fillMaxWidth()) {
                        if (selectedModel != null && onSelectReasoning != null && selectedModel.reasoningLevels.isNotEmpty()) {
                            item {
                                ReasoningSelector(selectedModel, !isStreaming && !reasoningSaving &&
                                    (surface != ChatSurface.Desktop || !catalogLoading), onSelectReasoning)
                            }
                        }
                        grouped.forEach { (group, entries) ->
                            if (group.isNotBlank()) item {
                                Text(group, style = MaterialTheme.typography.titleSmall,
                                    color = MaterialTheme.colorScheme.primary,
                                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp))
                            }
                            items(entries.size) { index ->
                                val model = entries[index]
                                val selected = model.id == selectedModel?.id
                                ListRow(
                                    title = model.name,
                                    subtitle = model.capabilitySummary(),
                                    trailing = if (selected) {
                                        { Icon(Icons.Default.Check, contentDescription = null, tint = MaterialTheme.colorScheme.primary) }
                                    } else {
                                        null
                                    },
                                    onClick = { if (!reasoningSaving) onSelectModel(model) },
                                    showDivider = index < entries.lastIndex,
                                )
                            }
                        }
                    }
                }
                Spacer(Modifier.height(24.dp))
            }
        }
    }

    if (previewImage != null) {
        ImagePreviewModal(
            image = previewImage!!,
            onDismiss = { previewImage = null },
            imageSaver = imageSaver,
        )
    }

    if (toastNotice != null) {
        Box(
            modifier = Modifier.fillMaxSize(),
            contentAlignment = Alignment.BottomCenter,
        ) {
            androidx.compose.material3.Snackbar(
                modifier = Modifier
                    .padding(bottom = 72.dp, start = 16.dp, end = 16.dp),
                action = {
                    TextButton(onClick = { toastNotice = null }) {
                        Text("确定", color = MaterialTheme.colorScheme.inversePrimary)
                    }
                },
            ) {
                Text(toastNotice!!)
            }
        }
        LaunchedEffect(toastNotice) {
            kotlinx.coroutines.delay(2500)
            toastNotice = null
        }
    }
}

@Composable
private fun RemovedCatalogSelection(removed: String, replacement: String?, accept: () -> Unit, choose: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(if (replacement == null) "$removed 已不可用。" else "$removed 已不可用。下次使用 $replacement？",
            Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
        TextButton(onClick = accept) { Text(if (replacement == null) "知道了" else "使用") }
        TextButton(onClick = choose) { Text("重选") }
    }
}

@Composable
private fun CatalogReadFailure(kind: String, cached: Boolean, retry: () -> Unit) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(if (cached) "暂时无法刷新$kind，显示上次的列表。" else "暂时无法取得${kind}列表。",
            Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
        TextButton(onClick = retry) { Text("重试") }
    }
}

@Composable
private fun AttachmentActionRow(
    icon: ImageVector,
    title: String,
    subtitle: String,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = null, modifier = Modifier.size(24.dp), tint = MaterialTheme.colorScheme.primary)
        Spacer(Modifier.width(14.dp))
        Column {
            Text(title, style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Medium))
            Text(subtitle, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.agent567Extra.secondaryText)
        }
    }
}

@Composable
private fun ImagePreviewModal(
    image: MessageImage,
    onDismiss: () -> Unit,
    imageSaver: (MessageImage, (Boolean, String) -> Unit) -> Unit,
) {
    var scale by remember(image.id) { mutableStateOf(1f) }
    var offset by remember(image.id) { mutableStateOf(Offset.Zero) }
    var saveStatus by remember { mutableStateOf<String?>(null) }
    var isSaving by remember { mutableStateOf(false) }
    var saveSucceeded by remember { mutableStateOf(false) }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color.Black),
        ) {
            val imageState = rememberMessageImageBitmap(image)
            when (imageState) {
                is MessageImageLoadState.Loaded -> {
                val bmp = imageState.bitmap
                BoxWithConstraints(Modifier.fillMaxSize()) {
                    val density = LocalDensity.current
                    val viewportWidthPx = with(density) { maxWidth.toPx() }
                    val viewportHeightPx = with(density) { maxHeight.toPx() }
                    val imageSize = generatedImageSize(maxWidth, maxHeight, bmp.width, bmp.height)
                    val imageWidthPx = with(density) { imageSize.width.toPx() }
                    val imageHeightPx = with(density) { imageSize.height.toPx() }
                    LaunchedEffect(image.id, imageWidthPx, imageHeightPx, viewportWidthPx, viewportHeightPx) {
                        val initialScale = initialImagePreviewScale(viewportWidthPx, imageWidthPx, imageHeightPx)
                        scale = initialScale
                        offset = initialImagePreviewOffset(
                            scale = initialScale,
                            imageWidthPx = imageWidthPx,
                            imageHeightPx = imageHeightPx,
                            viewportWidthPx = viewportWidthPx,
                            viewportHeightPx = viewportHeightPx,
                        )
                    }
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .pointerInput(imageSize, maxWidth, maxHeight) {
                                detectTransformGestures { centroid, pan, zoom, _ ->
                                    val nextScale = (scale * zoom).coerceIn(1f, 5f)
                                    val factor = nextScale / scale
                                    val center = Offset(size.width / 2f, size.height / 2f)
                                    val nextOffset =
                                        Offset(
                                            x = (offset.x + center.x - centroid.x) * factor + centroid.x - center.x + pan.x,
                                            y = (offset.y + center.y - centroid.y) * factor + centroid.y - center.y + pan.y,
                                        )
                                    scale = nextScale
                                    offset = clampImagePreviewOffset(
                                        nextOffset,
                                        nextScale,
                                        imageWidthPx,
                                        imageHeightPx,
                                        viewportWidthPx,
                                        viewportHeightPx,
                                    )
                                }
                            }
                            .pointerInput(image.id, imageSize, maxWidth, maxHeight) {
                                detectTapGestures(onDoubleTap = {
                                    if (scale > 1.05f) {
                                        scale = 1f
                                        offset = Offset.Zero
                                    } else {
                                        val fillHeightScale = viewportHeightPx / imageHeightPx
                                        val fillWidthScale = viewportWidthPx / imageWidthPx
                                        scale = minOf(2.4f, maxOf(1.7f, minOf(fillHeightScale, fillWidthScale)))
                                    }
                                })
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        Image(
                            bitmap = bmp,
                            contentDescription = "查看大图，双击缩放，双指缩放和拖动",
                            modifier = Modifier
                                .width(imageSize.width)
                                .height(imageSize.height)
                                .graphicsLayer(
                                    scaleX = scale,
                                    scaleY = scale,
                                    translationX = offset.x,
                                    translationY = offset.y,
                                ),
                            contentScale = androidx.compose.ui.layout.ContentScale.Fit,
                        )
                    }
                }
                }
                MessageImageLoadState.Loading -> CircularProgressIndicator(
                    modifier = Modifier.align(Alignment.Center),
                    color = Color.White,
                )
                MessageImageLoadState.Failed -> Text(
                    text = "图片暂时无法读取",
                    color = Color.White,
                    modifier = Modifier.align(Alignment.Center),
                )
            }

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 24.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IconButton(
                    onClick = onDismiss,
                    modifier = Modifier.background(Color.Black.copy(alpha = 0.5f), RoundedCornerShape(50)),
                ) {
                    Icon(Icons.Default.Close, contentDescription = "关闭", tint = Color.White)
                }
                val isSuccess = saveSucceeded
                val saveButtonContentColor =
                    if (isSuccess) Color.White else MaterialTheme.colorScheme.onPrimary
                androidx.compose.material3.FilledTonalButton(
                    onClick = {
                        if (!isSaving) {
                            isSaving = true
                            imageSaver(image) { ok, msg ->
                                isSaving = false
                                saveSucceeded = ok
                                saveStatus = msg
                            }
                        }
                    },
                    shape = RoundedCornerShape(20.dp),
                    colors = androidx.compose.material3.ButtonDefaults.filledTonalButtonColors(
                        containerColor = if (isSuccess) Color(0xFF2E7D32) else MaterialTheme.colorScheme.primary,
                        contentColor = saveButtonContentColor,
                    ),
                ) {
                if (isSuccess) {
                        Icon(Icons.Default.Check, contentDescription = null, modifier = Modifier.size(16.dp), tint = saveButtonContentColor)
                        Spacer(Modifier.width(4.dp))
                    }
                    Text(
                        text = when {
                            isSaving -> "正在保存…"
                            isSuccess -> "已保存至相册"
                            else -> "保存到相册"
                        },
                        style = MaterialTheme.typography.labelMedium,
                    )
                }
            }

            if (saveStatus != null) {
                Surface(
                    shape = RoundedCornerShape(24.dp),
                    color = Color.Black.copy(alpha = 0.85f),
                    contentColor = Color.White,
                    modifier = Modifier.align(Alignment.Center).padding(horizontal = 32.dp),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 20.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        val isSuccess = saveSucceeded
                        if (isSuccess) {
                            Icon(Icons.Default.Check, contentDescription = null, tint = Color(0xFF81C784), modifier = Modifier.size(20.dp))
                        }
                        Text(
                            text = saveStatus!!,
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    }
                }
                LaunchedEffect(saveStatus) {
                    kotlinx.coroutines.delay(2000)
                    saveStatus = null
                    saveSucceeded = false
                }
            }
        }
    }
}

@Composable
private fun PendingImageRow(
    images: List<MessageImage>,
    onRemove: (String) -> Unit,
    onImageClick: (MessageImage) -> Unit = {},
) {
    LazyRow(
        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        items(images, key = { it.id }) { image ->
            Box {
                val imageState = rememberMessageImageBitmap(image)
                when (imageState) {
                    is MessageImageLoadState.Loaded -> {
                    Image(
                        bitmap = imageState.bitmap,
                        contentDescription = image.fileName ?: Str.attach,
                        modifier =
                            Modifier
                                .size(72.dp)
                                .clip(RoundedCornerShape(10.dp))
                                .clickable { onImageClick(image) },
                        contentScale = ContentScale.Crop,
                    )
                    }
                    MessageImageLoadState.Loading, MessageImageLoadState.Failed -> {
                    Surface(
                        modifier = Modifier.size(72.dp),
                        shape = RoundedCornerShape(10.dp),
                        color = MaterialTheme.colorScheme.surfaceVariant,
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            if (imageState == MessageImageLoadState.Loading) {
                                CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                            } else {
                                Text(Str.imageUnavailable, style = MaterialTheme.typography.labelSmall)
                            }
                        }
                    }
                    }
                }
                IconButton(
                    onClick = { onRemove(image.id) },
                    modifier =
                        Modifier
                            .align(Alignment.TopEnd)
                            .size(48.dp),
                ) {
                    Icon(
                        Icons.Default.Close,
                        contentDescription = Str.removeAttachment,
                        modifier = Modifier.size(16.dp),
                    )
                }
            }
        }
    }
}

@Composable
@OptIn(ExperimentalFoundationApi::class)
internal fun MessageBubble(
    message: LocalMessage,
    streamingStatus: String? = null,
    onImageClick: (MessageImage) -> Unit = {},
    onCopyToast: (String) -> Unit = {},
    onEdit: ((String) -> Unit)? = null,
    hasDraft: Boolean = false,
    canRetry: Boolean = false,
    onContinue: (() -> Unit)? = null,
    onRetry: () -> Unit = {},
    reader: ReplyReader? = null,
    onLongClick: ((String) -> Unit)? = null,
    selectedForDraftHandoff: Boolean = false,
) {
    var confirmEdit by remember(message.id) { mutableStateOf(false) }
    val isUser = message.role == ChatRole.User
    val displayContent = remember(message.content, message.role) { message.conversationText }
    val shouldShowTextBubble =
        displayContent.isNotBlank() ||
            message.status == MessageStatus.Streaming ||
            message.status == MessageStatus.Error ||
            message.status == MessageStatus.Aborted
    if (confirmEdit) androidx.compose.material3.AlertDialog(
        onDismissRequest = { confirmEdit = false },
        title = { Text(Str.editMessage) },
        text = { Text(Str.editMessageOverwrite) },
        confirmButton = { TextButton(onClick = { confirmEdit = false; onEdit?.invoke(displayContent) }) { Text(Str.confirm) } },
        dismissButton = { TextButton(onClick = { confirmEdit = false }) { Text(Str.cancel) } },
    )

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .then(if (onLongClick != null) Modifier.combinedClickable(
                onClick = {},
                onLongClick = { onLongClick(message.id) },
            ) else Modifier)
            .background(if (selectedForDraftHandoff) MaterialTheme.agent567Extra.amberContainer.copy(alpha = 0.65f) else Color.Transparent),
        horizontalArrangement = if (isUser) Arrangement.End else Arrangement.Start,
    ) {
        Column(
            modifier = Modifier.widthIn(max = 560.dp),
            horizontalAlignment = if (isUser) Alignment.End else Alignment.Start,
        ) {
            if (message.images.isNotEmpty()) {
                val referenceImages = message.images.filterNot { it.id.startsWith("gen-") }
                val generatedImages = message.images.filter { it.id.startsWith("gen-") }
                if (referenceImages.isNotEmpty()) {
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        items(referenceImages, key = { it.id }) { image ->
                        val imageState = rememberMessageImageBitmap(image)
                        when (imageState) {
                        is MessageImageLoadState.Loaded -> {
                            Image(
                                bitmap = imageState.bitmap,
                                contentDescription = image.fileName ?: Str.attach,
                                modifier =
                                    Modifier
                                        .size(120.dp)
                                        .clip(RoundedCornerShape(12.dp))
                                        .clickable { onImageClick(image) },
                                contentScale = ContentScale.Crop,
                            )
                        }
                        MessageImageLoadState.Loading, MessageImageLoadState.Failed -> {
                            Surface(
                                modifier = Modifier
                                    .size(width = 180.dp, height = 120.dp)
                                    .clip(RoundedCornerShape(12.dp)),
                                color = MaterialTheme.colorScheme.surfaceVariant,
                            ) {
                                Box(contentAlignment = Alignment.Center) {
                                    if (imageState == MessageImageLoadState.Loading) {
                                        CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
                                    } else {
                                        Text("图片暂时无法读取", color = MaterialTheme.agent567Extra.secondaryText)
                                    }
                                }
                            }
                        }
                        }
                    }
                    }
                }
                generatedImages.forEach { image ->
                    when (val imageState = rememberMessageImageBitmap(image)) {
                        is MessageImageLoadState.Loaded -> {
                            val bitmap = imageState.bitmap
                            BoxWithConstraints(Modifier.fillMaxWidth()) {
                                val imageSize = generatedImageSize(
                                    maxWidth = maxWidth,
                                    maxHeight = 460.dp,
                                    imageWidthPx = bitmap.width,
                                    imageHeightPx = bitmap.height,
                                )
                                Image(
                                    bitmap = bitmap,
                                    contentDescription = image.fileName ?: Str.attach,
                                    modifier = Modifier
                                        .width(imageSize.width)
                                        .height(imageSize.height)
                                        .align(if (isUser) Alignment.CenterEnd else Alignment.CenterStart)
                                        .clip(RoundedCornerShape(16.dp))
                                        .clickable { onImageClick(image) },
                                    contentScale = ContentScale.Fit,
                                )
                            }
                        }
                        MessageImageLoadState.Loading, MessageImageLoadState.Failed -> {
                            Surface(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 180.dp, max = 280.dp)
                                    .clip(RoundedCornerShape(16.dp)),
                                color = MaterialTheme.colorScheme.surfaceVariant,
                            ) {
                                Box(contentAlignment = Alignment.Center) {
                                    if (imageState == MessageImageLoadState.Loading) {
                                        CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
                                    } else {
                                        Text("图片暂时无法读取", color = MaterialTheme.agent567Extra.secondaryText)
                                    }
                                }
                            }
                        }
                    }
                }
                if (displayContent.isNotBlank() || message.status == MessageStatus.Streaming) {
                    Spacer(Modifier.height(6.dp))
                }
            }
            if (!isUser && message.thinking.isNotBlank()) {
                RemoteThinkingSummary(message.thinking)
            }
            val hasInlineTools = !isUser && message.toolEvents.any { it.textOffset != null }
            if (!isUser && message.toolEvents.isNotEmpty() && !hasInlineTools) {
                ToolTraceGroup(message.toolEvents)
                Spacer(Modifier.height(6.dp))
            }
            if (message.files.isNotEmpty()) {
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = MaterialTheme.colorScheme.surface,
                    contentColor = MaterialTheme.colorScheme.onSurface,
                    border = BorderStroke(1.dp, MaterialTheme.agent567Extra.border.copy(alpha = 0.75f)),
                ) {
                    Column(Modifier.padding(horizontal = 12.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        message.files.forEach { file ->
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Icon(Icons.Default.AttachFile, contentDescription = null, modifier = Modifier.size(16.dp), tint = MaterialTheme.agent567Extra.amberAccent)
                                Column(Modifier.weight(1f)) {
                                    Text(file.fileName, style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    Text("${file.mimeType} · ${formatAttachmentSize(file.sizeBytes)}", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.agent567Extra.secondaryText, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                }
                            }
                        }
                    }
                }
                Spacer(Modifier.height(4.dp))
            }
            if (hasInlineTools) {
                InlineReply(displayContent, message.toolEvents, message.status == MessageStatus.Streaming)
            }
            if (shouldShowTextBubble && (!hasInlineTools || displayContent.isBlank() && message.status != MessageStatus.Streaming)) {
                SelectionContainer {
                    Surface(
                        shape =
                            RoundedCornerShape(
                                topStart = 16.dp,
                                topEnd = 16.dp,
                                bottomStart = if (isUser) 16.dp else 4.dp,
                                bottomEnd = if (isUser) 4.dp else 16.dp,
                            ),
                        color =
                            if (isUser) MaterialTheme.agent567Extra.chipBackground else Color.Transparent,
                        contentColor =
                            MaterialTheme.colorScheme.onSurface,
                        border =
                            if (isUser) BorderStroke(1.dp, MaterialTheme.agent567Extra.border.copy(alpha = 0.6f))
                            else null,
                    ) {
                        when {
                            isUser -> {
                                var isExpanded by remember(message.id) { mutableStateOf(false) }
                                val lineCount = remember(displayContent) { displayContent.lines().size }
                                val isLong = remember(displayContent) { lineCount > 8 || displayContent.length > 240 }

                                Column(modifier = Modifier.padding(horizontal = 14.dp, vertical = 9.dp)) {
                                    Text(
                                        text =
                                            displayContent.ifBlank {
                                                if (message.images.isNotEmpty() || message.files.isNotEmpty()) " " else ""
                                            },
                                        maxLines = if (isExpanded) Int.MAX_VALUE else 8,
                                        overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                                        style = MaterialTheme.typography.bodyLarge,
                                    )
                                    if (isLong) {
                                        Spacer(Modifier.height(6.dp))
                                        androidx.compose.foundation.text.selection.DisableSelection {
                                            Row(
                                                modifier = Modifier
                                                    .clip(RoundedCornerShape(6.dp))
                                                    .clickable { isExpanded = !isExpanded }
                                                    .padding(horizontal = 6.dp, vertical = 4.dp),
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                                            ) {
                                                Text(
                                                    text = if (isExpanded) "收起" else "展开全文",
                                                    style = MaterialTheme.typography.labelSmall,
                                                    fontWeight = FontWeight.Medium,
                                                    color = MaterialTheme.agent567Extra.amberAccent,
                                                )
                                                Icon(
                                                    imageVector = if (isExpanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                                                    contentDescription = if (isExpanded) "收起" else "展开",
                                                    tint = MaterialTheme.agent567Extra.amberAccent,
                                                    modifier = Modifier.size(16.dp),
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                            displayContent.isBlank() && message.status == MessageStatus.Streaming -> {
                                ThinkingTypewriter(streamingPlaceholderLabel(streamingStatus))
                            }
                            displayContent.isBlank() && message.status == MessageStatus.Error -> {
                                Text(
                                    Str.responseFailed,
                                    modifier = Modifier.padding(horizontal = 4.dp, vertical = 6.dp),
                                    style = MaterialTheme.typography.bodyLarge,
                                )
                            }
                            displayContent.isBlank() && message.status == MessageStatus.Aborted -> {
                                Text(
                                    message.errorMessage?.takeIf { it.isNotBlank() } ?: Str.responseStopped,
                                    modifier = Modifier.padding(horizontal = 4.dp, vertical = 6.dp),
                                    style = MaterialTheme.typography.bodyLarge,
                                )
                            }
                            else -> {
                                MarkdownContent(
                                    source = displayContent,
                                    streaming = message.status == MessageStatus.Streaming,
                                    modifier = Modifier.padding(horizontal = 4.dp, vertical = 4.dp),
                                )
                            }
                        }
                    }
                }
            }

            if (!isUser && message.sources.isNotEmpty()) {
                key(message.id) { ReplySources(message.sources, onCopyToast) }
            }
            Row(
                modifier = Modifier.padding(top = 3.dp, start = 4.dp, end = 4.dp),
                horizontalArrangement = if (isUser) Arrangement.End else Arrangement.Start,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    modifier = Modifier.weight(1f, fill = false),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = formatLocalMessageTime(message.createdAtEpochMs),
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.agent567Extra.secondaryText,
                        maxLines = 1,
                    )
                    if (!isUser && message.processingDurationMs != null && message.status != MessageStatus.Streaming) {
                        Spacer(Modifier.width(8.dp))
                        Text(
                            text = "本次处理 ${org.agent567.android.ui.formatting.formatElapsedDuration(message.processingDurationMs)}",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.agent567Extra.secondaryText,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                if (displayContent.isNotBlank() && message.status != MessageStatus.Streaming) {
                    val clipboard = androidx.compose.ui.platform.LocalClipboardManager.current
                    var copied by remember(message.id) { mutableStateOf(false) }
                    LaunchedEffect(copied) { if (copied) { delay(1500); copied = false } }
                    // Reduce the layout height only. Compose clickable still expands the touch
                    // bounds to ViewConfiguration.minimumTouchTargetSize (48 dp on Android).
                    androidx.compose.runtime.CompositionLocalProvider(
                        androidx.compose.material3.LocalMinimumInteractiveComponentSize provides 0.dp,
                    ) {
                        IconButton(onClick = {
                            copied = try {
                                clipboard.setText(androidx.compose.ui.text.AnnotatedString(displayContent))
                                true
                            } catch (_: RuntimeException) { false }
                            onCopyToast(if (copied) Str.copiedContent else Str.copyUnavailable)
                        }, modifier = Modifier.size(48.dp)) {
                            Icon(if (copied) Icons.Default.Check else Icons.Default.ContentCopy,
                                contentDescription = Str.copyContent, modifier = Modifier.size(16.dp), tint = MaterialTheme.agent567Extra.secondaryText)
                        }
                    }
                }
                if (isUser && displayContent.isNotBlank() && onEdit != null) {
                    androidx.compose.runtime.CompositionLocalProvider(androidx.compose.material3.LocalMinimumInteractiveComponentSize provides 0.dp) {
                        IconButton(onClick = { if (hasDraft) confirmEdit = true else onEdit(displayContent) }, modifier = Modifier.size(48.dp)) {
                            Icon(Icons.Default.Edit, contentDescription = Str.editMessage, modifier = Modifier.size(16.dp), tint = MaterialTheme.agent567Extra.secondaryText)
                        }
                    }
                }
                if (reader != null && message.role == ChatRole.Assistant && message.status == MessageStatus.Complete && displayContent.isNotBlank()) {
                    val playing = reader.activeId == message.id
                    androidx.compose.runtime.CompositionLocalProvider(androidx.compose.material3.LocalMinimumInteractiveComponentSize provides 0.dp) {
                        IconButton(onClick = { reader.toggle(message.id, displayContent) }, modifier = Modifier.size(48.dp)) {
                            Icon(if (playing) Icons.Default.Stop else Icons.AutoMirrored.Filled.VolumeUp,
                                contentDescription = if (playing) Str.stopReadingReply else Str.readReply, modifier = Modifier.size(17.dp), tint = if (playing) MaterialTheme.agent567Extra.amberAccent else MaterialTheme.agent567Extra.secondaryText)
                        }
                    }
                }
            }

            if (message.usage != null) {
                val usage = message.usage
                Text(
                    text = buildString {
                        append(Str.tokensUsed)
                        usage.totalTokens?.let { append(" $it") }
                        message.contextPercent?.let { append(" · ${Str.contextUsed} ${org.agent567.android.ui.formatting.formatContextPercent(it)}") }
                    },
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.agent567Extra.secondaryText,
                    modifier = Modifier.padding(top = 4.dp, start = 4.dp, end = 4.dp),
                )
            }
            if (message.status == MessageStatus.Error && displayContent.isNotBlank() && !message.errorMessage.isNullOrBlank()) {
                Text(
                    Str.responseInterrupted,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.agent567Extra.secondaryText,
                    modifier = Modifier.padding(top = 4.dp, start = 4.dp, end = 4.dp),
                )
            }
            if (message.status == MessageStatus.Aborted && displayContent.isNotBlank() && !message.errorMessage.isNullOrBlank()) {
                Text(message.errorMessage, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.agent567Extra.secondaryText)
            }
            if (!isUser && canRetry && message.status in setOf(MessageStatus.Error, MessageStatus.Aborted)) {
                androidx.compose.foundation.layout.FlowRow(
                    modifier = Modifier.padding(top = 2.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    if (onContinue != null) {
                        androidx.compose.material3.FilledTonalButton(onClick = onContinue) { Text(Str.continueResponse) }
                    }
                    TextButton(onClick = onRetry) {
                        Icon(Icons.Default.Refresh, contentDescription = null, modifier = Modifier.size(14.dp))
                        Spacer(Modifier.width(4.dp))
                        Text(Str.retry)
                    }
                }
            }
        }
    }
}


private fun formatAttachmentSize(sizeBytes: Long): String =
    when {
        sizeBytes < 1024 -> "$sizeBytes B"
        sizeBytes < 1024 * 1024 -> "${sizeBytes / 1024} KB"
        else -> {
            val tenths = sizeBytes * 10 / (1024 * 1024)
            "${tenths / 10}.${tenths % 10} MB"
        }
    }

/** Only visible text separates tool runs. Keep the trailing text available for streaming Markdown. */
private inline fun forEachReplySection(
    text: String,
    tools: List<ToolTrace>,
    visit: (start: Int, end: Int, calls: List<ToolTrace>) -> Unit,
) {
    val positioned = tools.filter { it.textOffset != null }
    var groupStart = 0
    var sectionStart = 0
    var sectionEnd = 0
    var cursor = 0
    positioned.forEachIndexed { index, tool ->
        var end = requireNotNull(tool.textOffset).coerceIn(cursor, text.length)
        if (end in 1 until text.length && text[end].isLowSurrogate() && text[end - 1].isHighSurrogate()) end++
        if (index > 0 && (cursor until end).any { !text[it].isWhitespace() }) {
            visit(sectionStart, sectionEnd, positioned.subList(groupStart, index))
            sectionStart = cursor
            groupStart = index
        }
        if (index == groupStart) sectionEnd = end
        cursor = end
    }
    if (positioned.isNotEmpty()) visit(sectionStart, sectionEnd, positioned.subList(groupStart, positioned.size))
    if (cursor < text.length) visit(cursor, text.length, emptyList())
}

private fun List<LocalMessage>.lastLongReplySection(): String? {
    // The latest turn may end in a user question. Only prepare the reply nearest the viewport.
    val reply = takeLast(2).lastOrNull { it.role == ChatRole.Assistant } ?: return null
    if (reply.status == MessageStatus.Streaming || reply.content.length <= IMMEDIATE_REPLY_LENGTH) return null
    val text = reply.conversationText
    var section: IntRange? = null
    forEachReplySection(text, reply.toolEvents) { start, end, _ ->
        if (end - start > IMMEDIATE_REPLY_LENGTH) section = start until end
    }
    return section?.let { text.substring(it) }
}

@Composable
internal fun InlineReply(text: String, tools: List<ToolTrace>, streaming: Boolean) {
    val unpositioned = tools.filter { it.textOffset == null }
    if (unpositioned.isNotEmpty()) ToolTraceGroup(unpositioned)
    forEachReplySection(text, tools) { start, end, calls ->
        if (end > start) {
            val section = text.substring(start, end)
            if (section.isNotBlank()) SelectionContainer {
                MarkdownContent(source = section, streaming = streaming && calls.isEmpty(), modifier = Modifier.padding(4.dp))
            }
        }
        if (calls.isNotEmpty()) {
            key(calls.first().toolCallId) {
                if (calls.size == 1) ToolTraceRow(calls.first()) else ToolTraceGroup(calls)
            }
        }
    }
}

@Composable
private fun ToolTraceGroup(tools: List<ToolTrace>) {
    // A reply can contain several tools at the same text offset, or no offsets in older history.
    // Keep the answers in reading order even when the surrounding tool activity is collapsed.
    var start = 0
    tools.forEachIndexed { index, tool ->
        if (tool.toolName == "ask_user_question") {
            if (start < index) CollapsibleToolTraceGroup(tools.subList(start, index))
            key(tool.toolCallId) { ToolTraceRow(tool) }
            start = index + 1
        }
    }
    if (start < tools.size) CollapsibleToolTraceGroup(tools.subList(start, tools.size))
}

@Composable
private fun CollapsibleToolTraceGroup(tools: List<ToolTrace>) {
    var expanded by remember(tools.firstOrNull()?.toolCallId) { mutableStateOf(false) }
    val activeCount = tools.count { it.phase !in setOf("completed", "error", "failed", "cancelled") }
    Surface(
        shape = RoundedCornerShape(12.dp),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, MaterialTheme.agent567Extra.border.copy(alpha = 0.75f)),
        modifier = Modifier.fillMaxWidth().animateContentSize(),
    ) {
        Column {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 48.dp)
                    .clickable { expanded = !expanded }
                    .padding(horizontal = 12.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Icon(
                    Icons.Default.Build,
                    contentDescription = null,
                    modifier = Modifier.size(18.dp),
                    tint = if (activeCount > 0) MaterialTheme.agent567Extra.amberAccent else MaterialTheme.agent567Extra.secondaryText,
                )
                Text(
                    Str.toolActivity,
                    style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
                    modifier = Modifier.weight(1f),
                )
                Text(
                    if (activeCount > 0) Str.toolActivityActive else Str.toolActivityComplete,
                    style = MaterialTheme.typography.labelSmall,
                    color = if (activeCount > 0) MaterialTheme.agent567Extra.amberAccent else MaterialTheme.agent567Extra.secondaryText,
                )
                Text(
                    tools.size.toString(),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.agent567Extra.secondaryText,
                )
                Icon(
                    if (expanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                    contentDescription = if (expanded) Str.hideToolDetails else Str.showToolDetails,
                    tint = MaterialTheme.agent567Extra.secondaryText,
                )
            }
            if (expanded) {
                HorizontalDivider(color = MaterialTheme.agent567Extra.border.copy(alpha = 0.6f))
                Column(
                    modifier = Modifier.padding(bottom = 4.dp),
                ) {
                    tools.forEachIndexed { index, tool ->
                        ToolTraceRow(tool)
                        if (index < tools.lastIndex) {
                            HorizontalDivider(
                                modifier = Modifier.padding(horizontal = 12.dp),
                                color = MaterialTheme.agent567Extra.border.copy(alpha = 0.5f),
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun ToolTraceRow(tool: ToolTrace) {
    if (tool.toolName == "ask_user_question") {
        val history = remember(tool.result, tool.detail) { questionHistory(tool.result ?: tool.detail) }
        if (history != null) {
            QuestionHistory(history)
            return
        }
    }
    var expanded by remember(tool.toolCallId) { mutableStateOf(false) }
    val hasDetail = !tool.arguments.isNullOrBlank() || !tool.result.isNullOrBlank() || !tool.detail.isNullOrBlank()
    Column(
        modifier =
            Modifier
                .fillMaxWidth()
                .animateContentSize(),
    ) {
        val presentation = presentTool(tool.toolName, tool.arguments)
        val isImageTool = tool.toolName == "generate_image"
        val isActive = tool.phase !in setOf("completed", "error", "failed", "cancelled")
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = 44.dp)
                .clickable(enabled = hasDetail) { expanded = !expanded }
                .padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                imageVector = toolIcon(tool.toolName),
                contentDescription = presentation.label,
                tint = toolTint(tool.phase),
                modifier = Modifier.size(18.dp),
            )
            Spacer(Modifier.width(8.dp))
            if (isImageTool) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            text = presentation.label,
                            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                            color = MaterialTheme.colorScheme.onSurface,
                            modifier = Modifier.weight(1f),
                        )
                        if (isActive) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(15.dp),
                                strokeWidth = 2.dp,
                                color = MaterialTheme.colorScheme.primary,
                            )
                            Spacer(Modifier.width(5.dp))
                            Text(
                                Str.toolImageGenerating,
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.primary,
                            )
                        } else {
                            Text(
                                if (tool.phase == "completed") Str.toolCompleted else Str.toolIncomplete,
                                style = MaterialTheme.typography.labelSmall,
                                color = toolTint(tool.phase),
                            )
                        }
                    }
                    Text(
                        text = tool.phaseLabel?.takeIf { it.isNotBlank() }
                            ?: if (isActive) Str.toolImageProgress else toolPhaseLabel(tool.phase),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.agent567Extra.secondaryText,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            } else {
                Text(
                    text = buildString {
                        append(presentation.label)
                        presentation.summary?.let {
                            append(" · ")
                            append(it)
                        }
                        append(" · ")
                        append(toolPhaseLabel(tool.phase))
                        tool.phaseLabel?.takeIf { it.isNotBlank() }?.let {
                            append(" · ")
                            append(it)
                        }
                    },
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurface,
                    modifier = Modifier.weight(1f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (hasDetail) {
                Icon(
                    imageVector = if (expanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                    contentDescription = if (expanded) Str.hideToolDetails else Str.showToolDetails,
                    tint = MaterialTheme.agent567Extra.secondaryText,
                )
            }
        }
        AnimatedVisibility(
            visible = expanded && hasDetail,
            enter = fadeIn(tween(180)),
            exit = fadeOut(tween(140)),
        ) {
            Column(
                modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                ToolDetailSection(if (tool.toolName == "generate_image") Str.toolImagePrompt else Str.toolArguments, tool.arguments)
                ToolDetailSection(Str.toolResult, tool.result)
                tool.detail?.takeIf { it.isNotBlank() && it.trim() != tool.result?.trim() }?.let { detail ->
                    MarkdownContent(source = detail)
                }
                tool.durationMs?.let { duration ->
                    Text(
                        text = "${Str.toolDuration} ${duration}ms",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.agent567Extra.secondaryText,
                    )
                }
            }
        }
    }
}

@Composable
private fun ToolDetailSection(label: String, value: String?) {
    val content = value?.trim()?.takeIf { it.isNotBlank() && !it.equals("null", ignoreCase = true) } ?: return
    @Suppress("DEPRECATION")
    val clipboard = LocalClipboardManager.current
    var copied by remember(content) { mutableStateOf(false) }
    LaunchedEffect(copied) {
        if (copied) {
            delay(1600)
            copied = false
        }
    }

    val textToCopy = remember(content) {
        if (content.trimStart().startsWith('{')) {
            try {
                val obj = org.agent567.android.core.net.Agent567Json.parseToJsonElement(content) as? kotlinx.serialization.json.JsonObject
                (obj?.get("prompt") as? kotlinx.serialization.json.JsonPrimitive)?.content ?: content
            } catch (_: Exception) {
                content
            }
        } else {
            content
        }
    }

    Column(
        modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                color = MaterialTheme.agent567Extra.secondaryText,
            )
            Surface(
                onClick = {
                    clipboard.setText(AnnotatedString(textToCopy))
                    copied = true
                },
                shape = RoundedCornerShape(6.dp),
                color = if (copied) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.6f),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        imageVector = if (copied) Icons.Default.Check else Icons.Default.ContentCopy,
                        contentDescription = if (copied) "已复制" else "复制",
                        modifier = Modifier.size(13.dp),
                        tint = if (copied) MaterialTheme.colorScheme.primary else MaterialTheme.agent567Extra.secondaryText,
                    )
                    Spacer(Modifier.width(3.dp))
                    Text(
                        text = if (copied) "已复制" else "复制",
                        style = MaterialTheme.typography.labelSmall,
                        color = if (copied) MaterialTheme.colorScheme.primary else MaterialTheme.agent567Extra.secondaryText,
                    )
                }
            }
        }

        Surface(
            shape = RoundedCornerShape(8.dp),
            color = MaterialTheme.agent567Extra.chipBackground.copy(alpha = 0.7f),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Box(Modifier.padding(8.dp)) {
                SelectionContainer {
                    if (content.trimStart().startsWith('{') || content.trimStart().startsWith('[')) {
                        CodeBlockChrome(language = "json", code = content)
                    } else {
                        MarkdownContent(source = content)
                    }
                }
            }
        }
    }
}

private fun toolIcon(name: String): ImageVector =
    when {
        name.startsWith("mcp_") -> Icons.Default.Build
        name == "read" || name == "read_file" -> Icons.Default.FolderOpen
        name == "write" || name == "write_file" || name == "edit" || name == "edit_file" -> Icons.Default.Edit
        name == "bash" || name == "shell" -> Icons.Default.Code
        name == "ask_user_question" -> Icons.AutoMirrored.Filled.HelpOutline
        name == "grep" || name == "find" || name == "ls" || name == "dir_tree" || name == "tree" -> Icons.Default.Search
        else -> Icons.Default.Build
    }

@Composable
private fun toolTint(phase: String) =
    when (phase) {
        "completed" -> MaterialTheme.colorScheme.primary
        "failed", "error" -> MaterialTheme.colorScheme.error.copy(alpha = 0.72f)
        else -> MaterialTheme.colorScheme.onSurfaceVariant
    }

private fun toolPhaseLabel(phase: String): String =
    when (phase) {
        "generating", "arguments" -> Str.toolPreparing
        "started", "updated", "phase" -> Str.toolRunning
        "completed" -> Str.toolCompleted
        "failed" -> Str.toolIncomplete
        else -> phase
    }

private fun streamingStatusLabel(status: String?): String =
    when {
        status == "tool:generate_image" -> Str.toolImageGenerating
        status?.startsWith("tool:") == true -> "正在处理：${status.removePrefix("tool:").take(48)}"
        status == "thinking" -> Str.thinking
        status == "waiting_response" -> Str.waitingResponse
        status == "reconnecting" -> Str.reconnecting
        status == "retrying" -> Str.retrying
        status == "compacting" -> Str.compacting
        status == "preparing" -> Str.preparing
        status == "background" -> Str.backgroundWork
        else -> Str.streaming
    }

private fun streamingPlaceholderLabel(status: String?): String =
    when {
        status == "waiting_response" -> "${Str.waitingResponse}…"
        status == "reconnecting" -> "${Str.reconnecting}…"
        status == "tool:generate_image" -> "${Str.toolImageGenerating}…"
        status?.startsWith("tool:") == true -> "正在处理：${status.removePrefix("tool:").take(48)}"
        else -> Str.thinkingPlaceholder
    }

@Composable
private fun ThinkingTypewriter(label: String) {
    val motionEnabled = LocalMotionEnabled.current
    var visibleCharacters by remember(label, motionEnabled) { mutableStateOf(if (motionEnabled) 0 else label.length) }

    LaunchedEffect(label, motionEnabled) {
        if (!motionEnabled) return@LaunchedEffect
        while (true) {
            for (count in 1..label.length) {
                delay(110L)
                visibleCharacters = count
            }
            delay(650L)
            visibleCharacters = 0
            delay(160L)
        }
    }

    Text(
        text = label.take(visibleCharacters),
        modifier = Modifier.padding(horizontal = 4.dp, vertical = 6.dp),
        style = MaterialTheme.typography.bodyLarge,
        color = MaterialTheme.agent567Extra.secondaryText,
    )
}

@Composable
private fun InputDock(
    value: TextFieldValue,
    isStreaming: Boolean,
    sendEnabled: Boolean,
    onValueChange: (TextFieldValue) -> Unit,
    onSend: () -> Unit,
    onStop: () -> Unit,
    onAttach: () -> Unit,
    maxHeight: androidx.compose.ui.unit.Dp,
    dictation: @Composable () -> Unit,
    modelControls: (@Composable () -> Unit)?,
) {
    Surface(
        shape = MaterialTheme.shapes.extraLarge,
        color = MaterialTheme.colorScheme.surface,
        tonalElevation = 0.dp,
        shadowElevation = 0.dp,
        border = BorderStroke(1.dp, MaterialTheme.agent567Extra.border.copy(alpha = 0.85f)),
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp).tourTarget(TourStep.Phone),
    ) {
        Column {
            if (modelControls != null) {
                modelControls()
                HorizontalDivider(color = MaterialTheme.agent567Extra.border, modifier = Modifier.padding(horizontal = 12.dp))
            }
            Row(Modifier.fillMaxWidth().padding(4.dp), verticalAlignment = Alignment.Bottom) {
                IconButton(onClick = onAttach, enabled = !isStreaming, modifier = Modifier.size(48.dp)) {
                    Icon(Icons.Default.Add, contentDescription = Str.attach)
                }
                Box(
                    modifier = Modifier.weight(1f).heightIn(min = 44.dp, max = maxHeight).padding(horizontal = 4.dp, vertical = 10.dp),
                    contentAlignment = Alignment.CenterStart,
                ) {
                    if (value.text.isEmpty()) Text(Str.chatPlaceholder, color = MaterialTheme.agent567Extra.secondaryText, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    BasicTextField(
                        value = value, onValueChange = onValueChange, modifier = Modifier.fillMaxWidth(),
                        textStyle = MaterialTheme.typography.bodyLarge.copy(color = MaterialTheme.colorScheme.onSurface),
                        cursorBrush = SolidColor(MaterialTheme.colorScheme.primary), maxLines = 6,
                    )
                }
                dictation()
                val buttonColors =
                    IconButtonDefaults.filledIconButtonColors(
                        containerColor = MaterialTheme.colorScheme.primary,
                        contentColor = MaterialTheme.colorScheme.onPrimary,
                        disabledContainerColor = MaterialTheme.agent567Extra.chipBackground,
                        disabledContentColor = MaterialTheme.agent567Extra.secondaryText,
                    )
                if (isStreaming) {
                    FilledIconButton(onClick = onStop, colors = buttonColors, modifier = Modifier.size(48.dp)) { Icon(Icons.Default.Stop, contentDescription = Str.stop, modifier = Modifier.size(20.dp)) }
                } else {
                    FilledIconButton(onClick = onSend, enabled = sendEnabled, colors = buttonColors, modifier = Modifier.size(48.dp)) { Icon(Icons.Default.ArrowUpward, contentDescription = Str.send, modifier = Modifier.size(22.dp)) }
                }
            }
        }
    }
}


@Composable
internal fun RemoteThinkingSummary(thinking: String) {
    var expanded by remember { mutableStateOf(false) }
    Column {
        TextButton(onClick = { expanded = !expanded }) { Text(Str.thinkingSummary) }
        if (expanded) {
            SelectionContainer {
                Column(Modifier.heightIn(max = 240.dp).verticalScroll(rememberScrollState())) {
                    Text(thinking, style = MaterialTheme.typography.bodySmall)
                    if (thinking.length >= 32_000) Text(Str.thinkingSummaryLimit, style = MaterialTheme.typography.bodySmall)
                }
            }
        }
    }
}
