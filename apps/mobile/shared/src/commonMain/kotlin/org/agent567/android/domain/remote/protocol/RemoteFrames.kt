package org.agent567.android.domain.remote.protocol

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

const val REMOTE_PROTOCOL_VERSION = 1

@Serializable
enum class RemoteRole {
    @SerialName("mobile")
    Mobile,

    @SerialName("desktop")
    Desktop,
}

@Serializable
data class RemoteCapabilities(
    val chat: Boolean,
    val sessionRead: Boolean,
    val fileRead: Boolean? = null,
    val fileWrite: Boolean? = null,
    val terminal: Boolean? = null,
    val screen: Boolean? = null,
    val input: Boolean? = null,
)

@Serializable
sealed interface RemoteFrame

@Serializable
@SerialName("hello")
data class RemoteHello(
    val protocolVersion: Int = REMOTE_PROTOCOL_VERSION,
    val role: RemoteRole,
    val deviceId: String,
    val deviceName: String,
    val capabilities: RemoteCapabilities,
    val connectionId: String,
) : RemoteFrame

@Serializable
@SerialName("hello_ack")
data class RemoteHelloAck(
    val protocolVersion: Int = REMOTE_PROTOCOL_VERSION,
    val connectionId: String,
    val peerDeviceId: String,
) : RemoteFrame

@Serializable
enum class RemoteRequestMethod {
    @SerialName("file.list")
    FileList,
    @SerialName("file.stat")
    FileStat,
    @SerialName("file.read")
    FileRead,

    @SerialName("session.list")
    SessionList,

    @SerialName("session.results.list")
    SessionResultsList,

    @SerialName("session.delete")
    SessionDelete,

    @SerialName("session.delete.empty")
    SessionDeleteEmpty,

    @SerialName("session.create")
    SessionCreate,

    @SerialName("session.open")
    SessionOpen,

    @SerialName("session.history")
    SessionHistory,

    @SerialName("session.prompt")
    SessionPrompt,

    @SerialName("session.context")
    SessionContext,

    @SerialName("session.turn.read")
    SessionTurnRead,

    @SerialName("session.context.compact")
    SessionContextCompact,

    @SerialName("session.context.cancel")
    SessionContextCancel,

    @SerialName("session.workbench")
    SessionWorkbench,

    @SerialName("session.workbench.detail")
    SessionWorkbenchDetail,

    @SerialName("session.collaboration.read")
    SessionCollaborationRead,

    @SerialName("session.collaboration.update")
    SessionCollaborationUpdate,

    @SerialName("session.collaboration.control")
    SessionCollaborationControl,

    @SerialName("session.attachment.read")
    SessionAttachmentRead,

    @SerialName("session.context.selection")
    SessionContextSelection,

    @SerialName("session.context.auto")
    SessionContextAuto,

    @SerialName("session.models")
    SessionModels,

    @SerialName("session.model.select")
    SessionModelSelect,

    @SerialName("session.suggestions")
    SessionSuggestions,

    @SerialName("session.suggestions.cancel")
    SessionSuggestionsCancel,

    @SerialName("session.image.read")
    SessionImageRead,

    @SerialName("session.attachment.transfer.start")
    SessionAttachmentTransferStart,

    @SerialName("session.attachment.transfer.chunk")
    SessionAttachmentTransferChunk,

    @SerialName("session.file.transfer.start")
    SessionFileTransferStart,

    @SerialName("session.file.transfer.finish")
    SessionFileTransferFinish,

    @SerialName("session.attachment.transfer.finish")
    SessionAttachmentTransferFinish,

    @SerialName("session.attachment.transfer.cancel")
    SessionAttachmentTransferCancel,

    @SerialName("session.migration.receive.start")
    SessionMigrationReceiveStart,

    @SerialName("session.migration.receive.chunk")
    SessionMigrationReceiveChunk,

    @SerialName("session.migration.receive.finish")
    SessionMigrationReceiveFinish,

    @SerialName("session.migration.receive.import")
    SessionMigrationReceiveImport,

    @SerialName("session.migration.receive.cancel")
    SessionMigrationReceiveCancel,

    @SerialName("session.respond")
    SessionRespond,

    @SerialName("session.abort")
    SessionAbort,

    @SerialName("session.resume")
    SessionResume,

    @SerialName("session.draft.append")
    SessionDraftAppend,

    @SerialName("toolbox.list")
    ToolboxList,

    @SerialName("toolbox.install")
    ToolboxInstall,

    @SerialName("diagnostics.snapshot")
    DiagnosticsSnapshot,
}

@Serializable
@SerialName("request")
data class RemoteRequest(
    val requestId: String,
    val method: RemoteRequestMethod,
    val sessionId: String? = null,
    val payload: JsonElement? = null,
) : RemoteFrame

@Serializable
enum class RemoteErrorCode {
    @SerialName("forbidden")
    Forbidden,
    @SerialName("file_changed")
    FileChanged,
    @SerialName("too_large")
    TooLarge,

    @SerialName("invalid_frame")
    InvalidFrame,

    @SerialName("unsupported_version")
    UnsupportedVersion,

    @SerialName("unauthorized")
    Unauthorized,

    @SerialName("not_found")
    NotFound,

    @SerialName("busy")
    Busy,

    @SerialName("request_timeout")
    RequestTimeout,

    @SerialName("transport_closed")
    TransportClosed,

    @SerialName("internal_error")
    InternalError,
}

@Serializable
data class RemoteError(
    val code: RemoteErrorCode,
    val message: String,
    val retryable: Boolean,
)

@Serializable
@SerialName("response")
data class RemoteResponse(
    val requestId: String,
    val success: Boolean,
    val payload: JsonElement? = null,
    val error: RemoteError? = null,
) : RemoteFrame

@Serializable
enum class RemoteEventName {
    @SerialName("device.status")
    DeviceStatus,

    @SerialName("session.state")
    SessionState,

    @SerialName("session.message")
    SessionMessage,

    @SerialName("session.tool")
    SessionTool,

    @SerialName("session.input")
    SessionInput,

    @SerialName("diagnostics.updated")
    DiagnosticsUpdated,
}

@Serializable
@SerialName("event")
data class RemoteEvent(
    val eventId: String,
    val sequence: Long,
    val name: RemoteEventName,
    val sessionId: String? = null,
    val payload: JsonElement? = null,
) : RemoteFrame

@Serializable
@SerialName("ack")
data class RemoteAck(val sequence: Long) : RemoteFrame

@Serializable
@SerialName("resume")
data class RemoteResume(val lastEventSequence: Long) : RemoteFrame
