package org.agent567.android.domain.error

import org.agent567.android.core.error.Agent567Exception
import org.agent567.android.core.error.isContextLimitError
import org.agent567.android.core.net.ChatNetworkLostException
import org.agent567.android.domain.conversation.RemoteConversationException
import org.agent567.android.domain.conversation.RemoteTurnUnresolvedException
import org.agent567.android.domain.remote.connection.RemoteRequestException
import org.agent567.android.domain.remote.protocol.RemoteErrorCode
import org.agent567.android.ui.i18n.Str

enum class UiErrorAction {
    None,
    Retry,
    ResumeRemoteTurn,
    OpenPlan,
    ReLogin,
    OpenSettings,
    OpenContext,
}

/**
 * 展示层错误：稳定文案 + 可选行动，禁止把 raw JSON 抛到 UI。
 */
data class UiError(
    val title: String,
    val message: String,
    val action: UiErrorAction = UiErrorAction.None,
    val technicalCode: Int? = null,
)

object ErrorMapper {
    fun from(throwable: Throwable): UiError =
        when (val e = throwable as? Agent567Exception ?: throwable) {
            is ChatNetworkLostException ->
                UiError(
                    title = "网络已断开",
                    message = "本次响应连接已中断，消息和已收到的内容已保留。网络恢复后可重试本条消息，或继续发送。",
                    action = UiErrorAction.Retry,
                )
            is Agent567Exception.Unauthorized ->
                UiError(
                    title = "需要重新登录",
                    message = "登录状态已失效，请重新登录",
                    action = UiErrorAction.ReLogin,
                    technicalCode = e.code,
                )
            is Agent567Exception.Network ->
                UiError(
                    title = "网络异常",
                    message = "暂时连不上服务器，请检查网络后重试",
                    action = UiErrorAction.Retry,
                )
            is Agent567Exception.Protocol ->
                UiError(
                    title = "响应异常",
                    message = "服务器返回了无法理解的内容，请稍后重试",
                    action = UiErrorAction.Retry,
                )
            is Agent567Exception.Api -> mapApi(e)
            is RemoteTurnUnresolvedException -> UiError(
                title = if (e.accepted) Str.remoteTurnAcceptedTitle else Str.remoteTurnUnconfirmedTitle,
                message = if (e.accepted) Str.remoteTurnAcceptedMessage else Str.remoteTurnUnconfirmedMessage,
                action = UiErrorAction.ResumeRemoteTurn,
            )
            is RemoteConversationException ->
                UiError(
                    title = "桌面连接不可用",
                    message = e.message?.takeIf { it.isNotBlank() }?.takeCodePoints(300)
                        ?: "请确认 Desktop 在线后重试",
                    action = UiErrorAction.Retry,
                )
            is RemoteRequestException -> mapRemoteRequest(e)
            else ->
                UiError(
                    title = "出错了",
                    message = "暂时无法完成操作，请稍后重试",
                    action = UiErrorAction.Retry,
                )
        }

    private fun mapRemoteRequest(e: RemoteRequestException): UiError =
        if (e.remoteError.code == RemoteErrorCode.InternalError && e.remoteError.message in setOf(
                "电脑与模型服务的连接中断，消息已保留。请检查电脑网络或稍后重试。",
                "The computer lost its connection to the model service. Your message is saved. Check the computer network or retry later.",
            )) {
            UiError(
                title = "模型网络连接中断",
                message = "电脑与模型服务的连接中断，消息已保留。请检查电脑网络或稍后重试。",
                action = UiErrorAction.Retry,
            )
        } else when (e.remoteError.code) {
            RemoteErrorCode.Forbidden -> UiError(title = "文件不可查看", message = "此路径不可从手机访问，请在电脑端查看。")
            RemoteErrorCode.TooLarge -> UiError(title = "文件过大", message = "文件超过手机预览上限，请在电脑端查看。")
            RemoteErrorCode.FileChanged -> UiError(title = "文件已变化", message = "传输过程中文件被修改，请重新打开。", action = UiErrorAction.Retry)
            RemoteErrorCode.Unauthorized ->
                UiError(
                    title = "桌面模型认证失败",
                    message = "请在电脑端检查默认模型与 API Key 后重试",
                )
            RemoteErrorCode.NotFound ->
                UiError(
                    title = "桌面会话不可用",
                    message = "会话或模型已不存在，请重新创建对话",
                )
            RemoteErrorCode.Busy ->
                UiError(
                    title = "桌面正在处理其他请求",
                    message = "请稍后重试",
                    action = UiErrorAction.Retry,
                )
            RemoteErrorCode.RequestTimeout,
            RemoteErrorCode.TransportClosed,
            ->
                UiError(
                    title = "桌面连接暂时不可用",
                    message = e.remoteError.message.takeIf { it.startsWith("当前电脑端") }?.takeCodePoints(300)
                        ?: "请检查电脑端连接后重试",
                    action = UiErrorAction.Retry,
                )
            RemoteErrorCode.InvalidFrame,
            RemoteErrorCode.UnsupportedVersion,
            RemoteErrorCode.InternalError,
            ->
                UiError(
                    title = "桌面执行失败",
                    message = "请在电脑端检查模型配置和运行日志后重试",
                    action = UiErrorAction.Retry,
                )
        }

    private fun mapApi(e: Agent567Exception.Api): UiError {
        val code = e.code
        if (isContextLimitError(e)) return UiError(
            title = "请求失败",
            message = e.message.takeCodePoints(1000),
            action = UiErrorAction.OpenContext,
            technicalCode = code,
        )
        if (e.httpStatus in setOf(400, 415, 422) && isFileFormatRejection(e.message)) {
            return UiError(
                title = "模型无法读取这个文件",
                message = "请换用支持该格式的模型，或把文件转为文本后再发送。",
                technicalCode = code,
            )
        }
        return when (code) {
            40301 ->
                UiError(
                    title = "服务暂不可用",
                    message = "567 Agent Go 当前未开放，请稍后再试",
                    action = UiErrorAction.OpenPlan,
                    technicalCode = code,
                )
            40302 ->
                UiError(
                    title = "暂无有效方案",
                    message = "当前账号没有可用的对话额度，请查看套餐状态",
                    action = UiErrorAction.OpenPlan,
                    technicalCode = code,
                )
            40303 ->
                UiError(
                    title = "模型不可用",
                    message = "当前方案不包含所选模型，请更换模型或查看套餐",
                    action = UiErrorAction.OpenPlan,
                    technicalCode = code,
                )
            42902 ->
                UiError(
                    title = "额度已用尽",
                    message = "当前额度已用尽，额度会在下个周期恢复",
                    action = UiErrorAction.OpenPlan,
                    technicalCode = code,
                )
            42901, 42900 ->
                UiError(
                    title = "请求过于频繁",
                    message = "请稍后再试",
                    action = UiErrorAction.Retry,
                    technicalCode = code,
                )
            40104 ->
                UiError(
                    title = "登录失败",
                    message = "账号或密码不正确",
                    action = UiErrorAction.None,
                    technicalCode = code,
                )
            40414 ->
                UiError(
                    title = "模型不存在",
                    message = "所选模型已下线，请重新选择",
                    action = UiErrorAction.Retry,
                    technicalCode = code,
                )
            else ->
                UiError(
                    title = "请求失败",
                    message =
                        if (e.httpStatus >= 500) {
                            "服务暂时不可用，请稍后重试"
                        } else {
                            e.message.takeIf { it.isNotBlank() && !it.startsWith("HTTP ") }
                                ?: "当前请求无法完成，请检查输入后重试"
                        },
                    action = if (e.httpStatus >= 500) UiErrorAction.Retry else UiErrorAction.None,
                    technicalCode = code,
                )
        }
    }

    private fun isFileFormatRejection(message: String): Boolean {
        val detail = message.lowercase()
        return "unsupported file type" in detail || "unsupported file format" in detail ||
            "不支持该文件格式" in detail || "不支持的文件类型" in detail ||
            ("input_file" in detail && ("not supported" in detail || "unsupported" in detail || "invalid value" in detail))
    }
}

private fun String.takeCodePoints(maxCodePoints: Int): String {
    if (maxCodePoints <= 0 || isEmpty()) return ""
    var index = 0
    var count = 0
    while (index < length && count < maxCodePoints) {
        val first = this[index]
        index += if (
            first in '\uD800'..'\uDBFF' &&
            index + 1 < length && this[index + 1] in '\uDC00'..'\uDFFF'
        ) {
            2
        } else {
            1
        }
        count++
    }
    // Avoid cutting a multi-code-point emoji sequence (for example, a family
    // joined with U+200D) in the middle when applying the UI length limit.
    while (index > 0 && index < length) {
        val previousStart = previousCodePointStart(index)
        val previous = codePointAt(previousStart)
        val next = codePointAt(index)
        if (previous == 0x200D) {
            index = previousStart
            if (index > 0) index = previousCodePointStart(index)
        } else if (next == 0x200D) {
            index = previousStart
        } else {
            break
        }
    }
    return substring(0, index)
}

private fun String.previousCodePointStart(end: Int): Int =
    if (end >= 2 && this[end - 1] in '\uDC00'..'\uDFFF' && this[end - 2] in '\uD800'..'\uDBFF') end - 2 else end - 1

private fun String.codePointAt(start: Int): Int {
    val first = this[start].code
    return if (first in 0xD800..0xDBFF && start + 1 < length && this[start + 1] in '\uDC00'..'\uDFFF') {
        0x10000 + ((first - 0xD800) shl 10) + (this[start + 1].code - 0xDC00)
    } else first
}
