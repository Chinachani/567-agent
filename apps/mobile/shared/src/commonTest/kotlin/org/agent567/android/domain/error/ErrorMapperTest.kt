package org.agent567.android.domain.error

import org.agent567.android.core.error.Agent567Exception
import org.agent567.android.domain.conversation.RemoteConversationException
import org.agent567.android.domain.remote.connection.RemoteRequestException
import org.agent567.android.domain.remote.protocol.RemoteError
import org.agent567.android.domain.remote.protocol.RemoteErrorCode
import kotlin.test.Test
import kotlin.test.assertEquals

class ErrorMapperTest {
    @Test
    fun fileFormatRejectionSuggestsChangingModelAndKeepsOtherErrorsSpecific() {
        val error = ErrorMapper.from(Agent567Exception.Api(400, null, "Invalid value: 'input_file'"))
        assertEquals("模型无法读取这个文件", error.title)
        assertEquals(UiErrorAction.None, error.action)
        assertEquals("请求失败", ErrorMapper.from(Agent567Exception.Api(400, null, "Missing input_file filename")).title)
    }

    @Test fun contextLimitOpensContextManagementWithoutRetrying() {
        val ui = ErrorMapper.from(Agent567Exception.Api(400, null,
            "The input token count exceeds the maximum number of tokens allowed 1048576."))
        assertEquals(UiErrorAction.OpenContext, ui.action)
        assertEquals("请求失败", ui.title)
        val upload = ErrorMapper.from(Agent567Exception.Api(413, null, "File exceeds maximum upload size"))
        assertEquals(UiErrorAction.None, upload.action)
    }

    @Test
    fun mapsQuotaToOpenPlan() {
        val ui =
            ErrorMapper.from(
                Agent567Exception.Api(httpStatus = 429, code = 42902, message = "额度尽"),
            )
        assertEquals(UiErrorAction.OpenPlan, ui.action)
        assertEquals("额度已用尽", ui.title)
    }

    @Test
    fun mapsUnauthorized() {
        val ui = ErrorMapper.from(Agent567Exception.Unauthorized())
        assertEquals(UiErrorAction.ReLogin, ui.action)
    }

    @Test
    fun mapsRemoteAuthenticationFailureWithoutExposingProviderMessage() {
        val ui =
            ErrorMapper.from(
                RemoteRequestException(
                    RemoteError(
                        code = RemoteErrorCode.Unauthorized,
                        message = "invalid key suffix: sensitive",
                        retryable = false,
                    ),
                ),
            )

        assertEquals("桌面模型认证失败", ui.title)
        assertEquals("请在电脑端检查默认模型与 API Key 后重试", ui.message)
        assertEquals(UiErrorAction.None, ui.action)
    }

    @Test
    fun distinguishesDesktopModelNetworkFailureFromConfigurationFailure() {
        val message = "电脑与模型服务的连接中断，消息已保留。请检查电脑网络或稍后重试。"
        val ui = ErrorMapper.from(RemoteRequestException(RemoteError(
            code = RemoteErrorCode.InternalError, message = message, retryable = false,
        )))
        assertEquals("模型网络连接中断", ui.title)
        assertEquals(message, ui.message)
        assertEquals(UiErrorAction.Retry, ui.action)
        val unsafe = ErrorMapper.from(RemoteRequestException(RemoteError(
            code = RemoteErrorCode.InternalError, message = "token=secret-value", retryable = false,
        )))
        assertEquals("请在电脑端检查模型配置和运行日志后重试", unsafe.message)
    }

    @Test
    fun doesNotExposeUnknownExceptionMessage() {
        val ui = ErrorMapper.from(IllegalStateException("token=secret-value"))

        assertEquals("暂时无法完成操作，请稍后重试", ui.message)
    }

    @Test
    fun doesNotExposeUnknownApiMessage() {
        val ui =
            ErrorMapper.from(
                Agent567Exception.Api(
                    httpStatus = 500,
                    code = 50000,
                    message = "upstream secret response",
                ),
            )

        assertEquals("服务暂时不可用，请稍后重试", ui.message)
    }

    @Test
    fun preservesActionableRemoteConversationMessage() {
        val ui = ErrorMapper.from(RemoteConversationException("当前电脑端版本不支持安全重试，请更新电脑端后再试"))

        assertEquals("当前电脑端版本不支持安全重试，请更新电脑端后再试", ui.message)
    }

    @Test
    fun truncatesRemoteErrorWithoutSplittingJoinedEmoji() {
        val family = "👨‍👩‍👧‍👦"
        val message = "a".repeat(296) + family + "tail"
        val ui = ErrorMapper.from(RemoteConversationException(message))

        assertEquals(296, ui.message.count { it == 'a' })
        assertEquals("a".repeat(296), ui.message)
    }
}
