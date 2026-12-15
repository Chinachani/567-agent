package org.agent567.android.ui.navigation

import org.agent567.android.domain.device.ConnectChannel

enum class MainTab {
    Devices,
    Sessions,
    Assistant,
    Programming,
}

enum class ChatSurface {
    /** 对接 Desktop 会话 */
    Desktop,
    /** 云端 AI */
    Cloud,
}

sealed class AppRoute {
    data object Boot : AppRoute()

    data object Login : AppRoute()

    companion object {
        val NewChat = Chat(sessionId = null, isEntry = true)
    }

    data object Programming : AppRoute()

    data object Sessions : AppRoute()

    data object Me : AppRoute()

    data object ModelGroups : AppRoute()

    /** 聚合桌面任务、待确认事项和连接状态的跟进页。 */
    data object TaskCenter : AppRoute()

    /** Connected computer discovery and pairing, also reachable from pairing requests. */
    data object RemoteDevices : AppRoute()

    data class DeviceDetail(val deviceId: String) : AppRoute()

    data class DeviceCapabilities(val deviceId: String) : AppRoute()

    data class NewConversation(
        val channel: ConnectChannel = ConnectChannel.Lan,
    ) : AppRoute()

    data class Chat(
        val sessionId: String?,
        val surface: ChatSurface = ChatSurface.Cloud,
        val title: String = "",
        val deviceId: String? = null,
        val isAssistant: Boolean = false,
        val isEntry: Boolean = false,
    ) : AppRoute()

    data object Plan : AppRoute()

    data object Settings : AppRoute()

    data object SettingsData : AppRoute()

    /** 手机本地项目工作区，独立于电脑配对和云端会话。 */
    data object Workspace : AppRoute()

    data object Extensions : AppRoute()

    data object Account : AppRoute()

    data object About : AppRoute()
}

/** Ordinary chats open above their source. The assistant has its own persistent destination. */
val AppRoute.tab: MainTab?
    get() = when (this) {
        AppRoute.RemoteDevices -> MainTab.Devices
        AppRoute.Sessions -> MainTab.Sessions
        AppRoute.Programming -> MainTab.Programming
        is AppRoute.Chat -> when {
            isAssistant -> MainTab.Assistant
            isEntry -> MainTab.Sessions
            else -> null
        }
        else -> null
    }

/** Keep the assistant as a return destination when a separate conversation opens above it. */
internal fun List<AppRoute>.pushPage(current: AppRoute, next: AppRoute): List<AppRoute> {
    if (current == next) return this
    if (next == AppRoute.Boot || next is AppRoute.Chat && (next.isAssistant || next.isEntry)) return emptyList()
    val parents = when {
        current == AppRoute.Boot -> this
        else -> this + current
    }
    if (next is AppRoute.Chat) {
        return parents.filterNot { it is AppRoute.Chat && !it.isAssistant && !it.isEntry || it is AppRoute.NewConversation }
    }
    val previous = parents.indexOf(next)
    return if (previous >= 0) parents.take(previous) else parents
}
