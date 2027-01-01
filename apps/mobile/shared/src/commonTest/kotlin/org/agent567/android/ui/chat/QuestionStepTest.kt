package org.agent567.android.ui.chat

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.agent567.android.core.model.ChatQuestion
import org.agent567.android.core.model.ChatQuestionOption
import org.agent567.android.domain.session.PendingQuestion

class QuestionStepTest {
    private val first = ChatQuestion("Where?", options = listOf(ChatQuestionOption("Local")))
    private val second = ChatQuestion("Notes?")
    private val pending = PendingQuestion(requestId = "ask", questions = listOf(first, second))

    @Test fun resumesMissingAnswersAndRequiresCompletionBeforeSubmission() {
        assertEquals(QuestionStep(0, 1, false), pending.questionStep(0))
        val selected = pending.copy(selections = mapOf(first.question to listOf("Local")))
        assertEquals(1, selected.firstUnanswered())
        assertEquals(QuestionStep(1, 1, true), selected.questionStep(0))
        assertFalse(selected.copy(customAnswers = mapOf(second.question to " ")).questionStep(1).enabled)
        val complete = selected.copy(customAnswers = mapOf(second.question to "notes"))
        assertEquals(QuestionStep(2, null, true), complete.questionStep(1))
        assertEquals(QuestionStep(2, 1, true), complete.questionStep(0))
        assertEquals(QuestionStep(1, 0, true), complete.copy(selections = emptyMap()).questionStep(1))
    }

    @Test fun approvalRequiresOneExplicitWireChoiceAndCannotUseFreeText() {
        val item = ChatQuestion("Approve?", options = listOf(ChatQuestionOption("deny")))
        val request = pending.copy(questions = listOf(item), isSandboxApproval = true,
            customAnswers = mapOf(item.question to "deny"))
        assertFalse(request.questionStep(0).enabled)
        val explicit = request.copy(selections = mapOf(item.question to listOf("deny")))
        assertTrue(explicit.questionStep(0).enabled)
        assertFalse(explicit.copy(questions = listOf(item, second)).questionStep(0).enabled)
        assertFalse(explicit.copy(questions = listOf(item.copy(multiSelect = true))).questionStep(0).enabled)
    }
}
