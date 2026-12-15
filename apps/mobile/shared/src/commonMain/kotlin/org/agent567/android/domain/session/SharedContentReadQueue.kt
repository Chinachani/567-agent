package org.agent567.android.domain.session

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/** Main-thread queue. Retains share metadata until authentication permits reading attachments. */
class SharedContentReadQueue(
    private val scope: CoroutineScope,
    private val canRead: () -> Boolean,
    private val currentEpoch: () -> Long,
    private val onContentChanged: (SharedDraftContent?) -> Unit,
    private val onReadFailed: () -> Unit,
) {
    private data class Entry(val epoch: Long, val read: suspend (Long) -> SharedDraftContent)

    private val entries = ArrayDeque<Entry>()
    private var reading: Entry? = null
    private var readJob: Job? = null
    private var pending: SharedDraftContent? = null

    fun enqueue(read: suspend (Long) -> SharedDraftContent): Boolean {
        refresh()
        if (entries.size + (if (reading != null || pending != null) 1 else 0) >= MAX_PENDING_SHARES) return false
        entries.addLast(Entry(currentEpoch(), read))
        readNext()
        return true
    }

    fun refresh() {
        entries.removeAll { it.epoch != currentEpoch() }
        if (pending != null && (!canRead() || pending?.epoch != currentEpoch())) setPending(null)
        if (reading != null && (!canRead() || reading?.epoch != currentEpoch())) readJob?.cancel()
        readNext()
    }

    fun handled(id: String) {
        if (pending?.id != id) return
        setPending(null)
        readNext()
    }

    private fun setPending(content: SharedDraftContent?) {
        pending = content
        onContentChanged(content)
    }

    private fun readNext() {
        if (!scope.isActive || !canRead() || reading != null || pending != null) return
        entries.removeAll { it.epoch != currentEpoch() }
        val entry = entries.removeFirstOrNull() ?: return
        reading = entry
        readJob = scope.launch(start = CoroutineStart.LAZY) {
            try {
                val content = entry.read(entry.epoch)
                currentCoroutineContext().ensureActive()
                if (canRead() && entry.epoch == currentEpoch()) setPending(content.copy(epoch = entry.epoch))
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                if (canRead() && entry.epoch == currentEpoch()) onReadFailed()
            } finally {
                reading = null
                readJob = null
                readNext()
            }
        }
        readJob?.start()
    }
}
