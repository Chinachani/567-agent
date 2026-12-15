package org.agent567.android.domain.conversation

import kotlinx.coroutines.flow.Flow
import org.agent567.android.core.model.ChatMessage
import org.agent567.android.core.model.ChatStreamEvent
import org.agent567.android.core.chat.ChatToolExecutor
import org.agent567.android.domain.session.ChatSession
import org.agent567.android.domain.session.ConversationOrigin

class ConversationRouter(
    private val cloudStream: (modelId: String, messages: List<ChatMessage>, groupName: String?, imageGenModel: String?, toolExecutor: ChatToolExecutor?) -> Flow<ChatStreamEvent>,
    private val remoteGateway: RemoteConversationGateway,
) {
    fun stream(
        session: ChatSession,
        selectedModelId: String?,
        messages: List<ChatMessage>,
        groupName: String? = null,
        imageGenModel: String? = null,
        retryPreviousTurn: Boolean = false,
        remoteTurnId: String? = null,
        desktopPromptText: String? = null,
        desktopFiles: List<RemotePromptFileAttachment> = emptyList(),
        toolExecutor: ChatToolExecutor? = null,
    ): Flow<ChatStreamEvent> =
        when (session.origin) {
            ConversationOrigin.Cloud -> {
                val modelId = selectedModelId ?: session.modelId
                    ?: throw RemoteConversationException("当前没有可用的直接对话模型")
                cloudStream(modelId, messages, groupName, imageGenModel, toolExecutor)
            }
            ConversationOrigin.Desktop -> {
                val deviceId = session.remoteDeviceId
                    ?: throw RemoteConversationException("此会话缺少桌面设备信息，请重新创建")
                remoteGateway.streamWithAttachments(
                    session.id,
                    deviceId,
                    session.remoteSessionId,
                    messages,
                    retryPreviousTurn,
                    desktopPromptText ?: messages.lastOrNull()?.textContent.orEmpty(),
                    desktopFiles,
                    remoteTurnId,
                )
            }
        }

    suspend fun abort(session: ChatSession) {
        if (session.origin != ConversationOrigin.Desktop) return
        val deviceId = session.remoteDeviceId ?: return
        remoteGateway.abort(session.id, deviceId, session.remoteSessionId)
    }

    fun resolvedRemoteSessionId(localSessionId: String): String? =
        remoteGateway.resolvedRemoteSessionId(localSessionId)
}
