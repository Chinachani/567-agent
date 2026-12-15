package org.agent567.android.domain.device

enum class DeviceStatus {
    Online,
    Offline,
    Connecting,
}

enum class ConnectChannel {
    Lan,
    Remote,
    Cloud,
}

data class DesktopActiveConversation(val id: String, val title: String, val status: String)

data class DesktopDevice(
    val id: String,
    val name: String,
    val osLabel: String,
    val host: String,
    val status: DeviceStatus,
    val channel: ConnectChannel = ConnectChannel.Lan,
    val activeConversation: DesktopActiveConversation? = null,
    val latencyMs: Int? = null,
    val connectedDuration: String? = null,
    val cpu: String? = null,
    val ram: String? = null,
    val temporary: Boolean = false,
)

data class SessionListItem(
    val id: String,
    val title: String,
    val subtitle: String,
    val sourceLabel: String,
    val timeLabel: String,
    val isCloud: Boolean,
    val favorite: Boolean = false,
    val remoteSessionId: String? = null,
    val remoteDeviceId: String? = null,
    val updatedAtEpochMs: Long = 0,
    val workspaceProjectId: String? = null,
    val workspaceProjectName: String? = null,
    val draftPreview: String? = null,
    val titleManuallyEdited: Boolean = false,
)
