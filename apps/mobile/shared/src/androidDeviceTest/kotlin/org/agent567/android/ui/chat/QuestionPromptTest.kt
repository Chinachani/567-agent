package org.agent567.android.ui.chat

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.agent567.android.app.ThemeMode
import org.agent567.android.core.model.ChatQuestion
import org.agent567.android.core.model.ChatQuestionOption
import org.agent567.android.domain.session.PendingQuestion
import org.agent567.android.domain.session.ToolTrace
import org.agent567.android.ui.i18n.Str
import org.agent567.android.ui.theme.Agent567Theme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class QuestionPromptTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    private fun awaitText(text: String) {
        rule.waitUntil(5_000) { rule.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }
    }

    @Test
    fun approvalIsLiteralAndRequiresAnExplicitChoiceBeforeSubmittingEitherWireValue() {
        val title = "**需要确认** [目标](https://example.test)"
        val message = "检查 `project` 下的文件\n> **完整内容**\n" + "目录/a_b/*\n".repeat(12) + "最后一行"
        val question = ChatQuestion(message, title, listOf(ChatQuestionOption("deny"), ChatQuestionOption("allow_once")))
        var pending by mutableStateOf(
            PendingQuestion(
                requestId = "approval",
                questions = listOf(question),
                isSandboxApproval = true,
                customAnswers = mapOf(message to "allow_once"),
            ),
        )
        val submitted = mutableListOf<Map<String, List<String>>>()
        rule.setContent {
            Agent567Theme(ThemeMode.Dark) {
                Box(Modifier.size(240.dp, 220.dp)) {
                    QuestionPrompt(
                        pending = pending,
                        submitting = false,
                        onToggle = { key, label -> pending = pending.copy(selections = mapOf(key to listOf(label))) },
                        onSubmit = { submitted += pending.selections },
                    )
                }
            }
        }
        rule.onNodeWithText(title).assertIsDisplayed()
        rule.onNodeWithText(message).assertExists()
        rule.onNodeWithText("拒绝").assertIsNotSelected()
        rule.onNodeWithText("仅允许这一次").assertIsNotSelected()
        rule.onNode(hasSetTextAction()).assertDoesNotExist()
        rule.onNodeWithText("其他").assertDoesNotExist()
        rule.onNodeWithText(Str.submitAnswer).assertIsDisplayed().assertIsNotEnabled()
        rule.onNodeWithText("allow_once").assertDoesNotExist()
        rule.onNodeWithText("deny").assertDoesNotExist()
        rule.onNodeWithText("仅允许这一次").performScrollTo().assertIsDisplayed().performClick()
        rule.onNodeWithText("仅允许这一次").assertIsSelected()
        rule.runOnIdle { assertEquals(0, submitted.size) }
        rule.onNodeWithText(Str.submitAnswer).assertIsEnabled().performClick()
        rule.onNodeWithText("拒绝").performScrollTo().performClick()
        rule.onNodeWithText("仅允许这一次").assertIsNotSelected()
        rule.onNodeWithText(Str.submitAnswer).performClick()
        rule.runOnIdle {
            assertEquals(listOf(mapOf(message to listOf("allow_once")), mapOf(message to listOf("deny"))), submitted)
        }
    }

    @Test
    fun singleChoiceSwitchesBetweenAnOptionAndACustomAnswer() {
        val item = ChatQuestion("**发布地点**", options = listOf(ChatQuestionOption("本地"), ChatQuestionOption("云端")))
        var pending by mutableStateOf(PendingQuestion(requestId = "single", questions = listOf(item)))
        var submitted by mutableStateOf<PendingQuestion?>(null)
        rule.setContent {
            Agent567Theme(ThemeMode.Light) {
                Box(Modifier.size(250.dp, 230.dp)) {
                    QuestionPrompt(
                        pending = pending,
                        submitting = submitted != null,
                        onToggle = { key, label ->
                            pending = pending.copy(selections = mapOf(key to listOf(label)), customAnswers = emptyMap())
                        },
                        onSubmit = { submitted = pending },
                        onCustomAnswer = { key, text ->
                            pending = pending.copy(selections = emptyMap(), customAnswers = mapOf(key to text))
                        },
                    )
                }
            }
        }
        awaitText("本地")
        awaitText("云端")
        val other = rule.onNode(hasSetTextAction())
        rule.onNodeWithText("其他").assertExists()
        rule.onNodeWithText("本地").performScrollTo().performClick().assertIsSelected()
        other.performScrollTo().performTextInput("预览站点")
        rule.onNodeWithText("本地").assertIsNotSelected()
        rule.onNodeWithText(Str.submitAnswer).assertIsEnabled()
        rule.onNodeWithText("云端").performScrollTo().performClick().assertIsSelected()
        rule.onNodeWithText("预览站点").assertDoesNotExist()
        other.performScrollTo().performTextReplacement("内部测试")
        rule.onNodeWithText("云端").assertIsNotSelected()
        rule.onNodeWithText(Str.submitAnswer).assertIsDisplayed().performClick()
        rule.runOnIdle {
            assertEquals(emptyMap<String, List<String>>(), submitted?.selections)
            assertEquals(mapOf(item.question to "内部测试"), submitted?.customAnswers)
        }
    }

    @Test
    fun multiChoiceKeepsTypedTextWhenTogglingOptionsAndAllowsTextAlone() {
        val item = ChatQuestion("选择附件", options = listOf(ChatQuestionOption("说明"), ChatQuestionOption("示例")), multiSelect = true)
        var pending by mutableStateOf(PendingQuestion(requestId = "multiple", questions = listOf(item)))
        var submitted by mutableStateOf<PendingQuestion?>(null)
        rule.setContent {
            Agent567Theme(ThemeMode.Dark) {
                QuestionPrompt(
                    pending = pending,
                    submitting = submitted != null,
                    onToggle = { key, label ->
                        val current = pending.selections[key].orEmpty()
                        val next = if (label in current) current - label else current + label
                        pending = pending.copy(selections = mapOf(key to next))
                    },
                    onSubmit = { submitted = pending },
                    onCustomAnswer = { key, text -> pending = pending.copy(customAnswers = mapOf(key to text)) },
                )
            }
        }
        awaitText("说明")
        awaitText("示例")
        val other = rule.onNode(hasSetTextAction())
        rule.onNodeWithText("说明").performScrollTo().performClick()
        other.performScrollTo().performTextInput("变更记录")
        rule.onNodeWithText("说明").assertIsOn().performScrollTo().performClick().assertIsOff()
        rule.onNodeWithText(Str.submitAnswer).assertIsEnabled()
        other.performScrollTo().performTextClearance()
        rule.onNodeWithText(Str.submitAnswer).assertIsNotEnabled()
        other.performTextInput("安装指南")
        rule.onNodeWithText("示例").performScrollTo().performClick().assertIsOn()
        other.assertTextContains("安装指南")
        rule.onNodeWithText(Str.submitAnswer).assertIsEnabled().performClick()
        rule.onNodeWithText("安装指南").assertIsNotEnabled()
        rule.runOnIdle {
            assertEquals(mapOf(item.question to listOf("示例")), submitted?.selections)
            assertEquals(mapOf(item.question to "安装指南"), submitted?.customAnswers)
        }
    }

    @Test
    fun questionWithoutOptionsAcceptsDirectInputAndRejectsBlankText() {
        val item = ChatQuestion("请描述需求")
        var pending by mutableStateOf(PendingQuestion(requestId = "free", questions = listOf(item)))
        var submitted = emptyMap<String, String>()
        rule.setContent {
            Agent567Theme(ThemeMode.Light) {
                QuestionPrompt(
                    pending = pending,
                    submitting = false,
                    onToggle = { _, _ -> error("Free input has no selectable options") },
                    onSubmit = { submitted = pending.customAnswers },
                    onCustomAnswer = { key, text -> pending = pending.copy(customAnswers = mapOf(key to text)) },
                )
            }
        }
        rule.onNodeWithText("单选").assertDoesNotExist()
        rule.onNodeWithText("其他").assertDoesNotExist()
        rule.onNodeWithText("输入回答").assertIsDisplayed()
        val field = rule.onNode(hasSetTextAction())
        field.performTextInput("   ")
        rule.onNodeWithText(Str.submitAnswer).assertIsNotEnabled()
        field.performTextReplacement("第一行\n第二行")
        rule.onNodeWithText(Str.submitAnswer).assertIsEnabled().performClick()
        rule.runOnIdle { assertEquals(mapOf(item.question to "第一行\n第二行"), submitted) }
    }

    @Test
    fun pagesThroughQuestionsAndKeepsSelectionsUntilExplicitSubmission() {
        val one = ChatQuestion(
            "**发布环境**",
            options = listOf(ChatQuestionOption("本地"), ChatQuestionOption("**预览**", "查看 **预览站点**")),
        )
        val many = ChatQuestion(
            "需要哪些内容？",
            options = listOf(ChatQuestionOption("说明"), ChatQuestionOption("示例"), ChatQuestionOption("图片")),
            multiSelect = true,
        )
        var pending by mutableStateOf(PendingQuestion(requestId = "ask", questions = listOf(one, many)))
        var submitting by mutableStateOf(false)
        var submitted = emptyMap<String, List<String>>()
        rule.setContent {
            Agent567Theme(ThemeMode.Light) {
                Box(Modifier.size(250.dp, 230.dp)) {
                    QuestionPrompt(
                        pending = pending,
                        submitting = submitting,
                        onToggle = { key, label ->
                            val current = pending.selections[key].orEmpty()
                            val next = when {
                                label in current -> current - label
                                key == many.question -> current + label
                                else -> listOf(label)
                            }
                            pending = pending.copy(selections = pending.selections + (key to next))
                        },
                        onSubmit = {
                            submitted = pending.selections
                            submitting = true
                        },
                    )
                }
            }
        }
        awaitText("发布环境")
        awaitText("查看 预览站点")
        rule.onNodeWithText("图片").assertDoesNotExist()
        rule.onNodeWithText(Str.nextQuestion).assertIsNotEnabled()
        rule.onNodeWithText("单选").assertIsDisplayed()
        rule.onNodeWithText("本地").performScrollTo().performClick()
        rule.onNodeWithText("查看 预览站点").performScrollTo().assertHeightIsAtLeast(48.dp)
            .performTouchInput { click(Offset(width * 0.9f, height * 0.5f)) }
        rule.onNodeWithText("本地").assertIsNotSelected()
        rule.onNodeWithText("预览").assertIsSelected().performClick().assertIsSelected()
        rule.onNodeWithText(Str.nextQuestion).assertIsEnabled().performClick()
        awaitText("图片")
        rule.onNodeWithText(Str.submitAnswer).assertIsDisplayed().assertIsNotEnabled()
        rule.onNodeWithText("多选").performScrollTo().assertIsDisplayed()
        rule.onNodeWithText("说明").performScrollTo().performClick().assertIsOn()
        rule.onNodeWithText("图片").performScrollTo().performClick().assertIsOn()
        rule.onNodeWithText("说明").performScrollTo().performClick().assertIsOff()
        rule.onNodeWithText(Str.previousQuestion).performClick()
        awaitText("预览")
        rule.onNodeWithText("预览").assertIsSelected()
        rule.onNodeWithText(Str.nextQuestion).performClick()
        awaitText("图片")
        rule.onNodeWithText("图片").assertIsOn()
        rule.runOnIdle { assertEquals(0, submitted.size) }
        rule.onNodeWithText(Str.submitAnswer).assertIsDisplayed().assertIsEnabled().performClick()
        rule.onNodeWithText(Str.submittingAnswer).assertIsNotEnabled()
        rule.onNodeWithText("图片").assertIsNotEnabled()
        rule.runOnIdle {
            assertEquals(mapOf(one.question to listOf("**预览**"), many.question to listOf("图片")), submitted)
        }
    }

    @Test
    fun ordinaryOptionsWithApprovalLikeLabelsRemainOrdinaryMarkdown() {
        val item = ChatQuestion("**协议值**", options = listOf(ChatQuestionOption("deny"), ChatQuestionOption("allow_once")))
        rule.setContent {
            Agent567Theme(ThemeMode.Light) {
                QuestionPrompt(PendingQuestion(requestId = "ordinary", questions = listOf(item)), false, { _, _ -> }, {})
            }
        }
        awaitText("协议值")
        awaitText("deny")
        rule.onNodeWithText("仅允许这一次").assertDoesNotExist()
        rule.onNodeWithText("操作审批").assertDoesNotExist()
    }

    @Test
    fun historyShowsEachAnswerOnceEvenInsideCollapsedToolRunsAndHandlesCancelledAndTruncatedResults() {
        val answers = """{"cancelled":false,"answers":[{"question":"**环境**","answers":["本地"]},{"question":"附件","answers":["说明","图片"]}]}"""
        val wrapped = """{"content":[{"type":"text","text":"raw summary"}],"details":$answers}"""
        rule.setContent {
            Agent567Theme(ThemeMode.Light) {
                Column {
                    InlineReply(
                        text = "",
                        tools = listOf(
                            ToolTrace("completed", "read", "read_file"),
                            ToolTrace("completed", "answered", "ask_user_question", result = wrapped, detail = wrapped),
                            ToolTrace("completed", "cancel", "ask_user_question", result = """{"cancelled":true,"answers":[]}"""),
                        ),
                        streaming = false,
                    )
                    ToolTraceRow(ToolTrace("completed", "broken", "ask_user_question", result = """{"details":…"""))
                }
            }
        }
        for (text in listOf("环境", "本地", "附件", "说明", "图片")) {
            awaitText(text)
            rule.onAllNodesWithText(text).assertCountEquals(1)
        }
        rule.onNodeWithText(Str.toolCancelled).assertExists()
        rule.onAllNodesWithText(Str.toolAnswer).assertCountEquals(1)
        rule.onNodeWithText("raw summary", substring = true).assertDoesNotExist()
        rule.onNodeWithText(Str.submitAnswer).assertDoesNotExist()
        assertEquals(questionHistory(answers), questionHistory(wrapped))
    }
}
