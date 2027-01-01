package org.agent567.android.ui.chat

import org.agent567.android.core.model.ChatQuestion
import org.agent567.android.domain.session.PendingQuestion

internal val approvalLabels = mapOf("deny" to "拒绝", "allow_once" to "仅允许这一次")

private fun PendingQuestion.isAnswered(item: ChatQuestion): Boolean {
    val answers = selections[item.question].orEmpty()
    if (isSandboxApproval && (item.multiSelect || answers.singleOrNull() !in approvalLabels)) return false
    val hasCustom = !isSandboxApproval && !customAnswers[item.question].isNullOrBlank()
    if (answers.isEmpty()) return hasCustom
    if (!item.multiSelect && (hasCustom || answers.size != 1)) return false
    return answers.all { answer -> answer.isNotBlank() && item.options.any { it.label == answer } }
}

internal data class QuestionStep(val answered: Int, val next: Int?, val enabled: Boolean)

internal fun PendingQuestion.firstUnanswered(): Int = questions.indexOfFirst { !isAnswered(it) }.coerceAtLeast(0)

internal fun PendingQuestion.questionStep(current: Int): QuestionStep {
    val answered = questions.count { isAnswered(it) }
    val next = when {
        current < questions.lastIndex -> current + 1
        answered < questions.size -> firstUnanswered().takeUnless { it == current }
        else -> null
    }
    val enabled = questions.getOrNull(current)?.let { isAnswered(it) } == true &&
        (!isSandboxApproval || questions.size == 1)
    return QuestionStep(answered, next, enabled)
}
