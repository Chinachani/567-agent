package org.agent567.android.ui.sessions

import androidx.compose.runtime.Composable
import androidx.compose.runtime.produceState
import kotlinx.coroutines.delay
import org.agent567.android.domain.device.SessionListItem
import org.agent567.android.domain.session.SessionDraftPreview
import org.agent567.android.domain.session.SessionStore
import org.agent567.android.domain.session.localHistoryDays
import org.agent567.android.domain.session.nowEpochMs
import org.agent567.android.ui.formatting.formatRelativeTime

// Share one clock across the visible rows. Leaving the list cancels it.
@Composable
internal fun rememberSessionListTime() = produceState(nowEpochMs()) {
    while (true) {
        val now = nowEpochMs()
        value = now
        delay((localHistoryDays(now).tomorrow - now).coerceIn(1_000L, 60_000L))
    }
}

internal fun SessionDraftPreview.previewLabel(): String = excerpt.ifBlank {
    when {
        files == 0 -> "$images 张图片"
        images == 0 -> "$files 个文件"
        else -> "${images + files} 个附件"
    }
}

// Keep the real title for opening, renaming and sharing the conversation.
internal val SessionListItem.listTitle: String
    get() = if (!titleManuallyEdited && title == SessionStore.DEFAULT_TITLE) draftPreview ?: title else title

internal fun SessionListItem.matchesSearch(query: String): Boolean =
    query.isBlank() || title.contains(query, true) || draftPreview?.contains(query, true) == true ||
        workspaceProjectName?.contains(query, true) == true

internal fun SessionListItem.listSubtitle(now: Long, inProject: Boolean = false, running: Boolean = false): String {
    val source = if (inProject) sourceLabel else workspaceProjectName ?: sourceLabel
    val status = when {
        running -> "进行中"
        draftPreview == null -> null
        listTitle == title -> "草稿 · $draftPreview"
        else -> "草稿"
    }
    val time = when {
        running -> null
        updatedAtEpochMs > 0 -> formatRelativeTime(updatedAtEpochMs, now)
        else -> timeLabel
    }
    return listOfNotNull(status, source, time).joinToString(" · ")
}
