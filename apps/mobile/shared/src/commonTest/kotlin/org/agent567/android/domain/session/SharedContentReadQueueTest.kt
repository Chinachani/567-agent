package org.agent567.android.domain.session

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class SharedContentReadQueueTest {
    @Test
    fun sharesWaitForLoginAndAreReadInOrderAfterEachDraftIsHandled() = runTest {
        var signedIn = false
        var pending: SharedDraftContent? = null
        val reads = mutableListOf<String>()
        val queue = SharedContentReadQueue(this, { signedIn }, { 0L }, { pending = it }, { error("Unexpected failure") })
        for (id in listOf("first", "second")) {
            assertTrue(queue.enqueue { reads += id; SharedDraftContent(id, text = id) })
        }
        advanceUntilIdle()
        assertTrue(reads.isEmpty())
        assertNull(pending)
        // A failed login leaves access denied and must not read any attachment.
        queue.refresh()
        advanceUntilIdle()
        assertTrue(reads.isEmpty())

        signedIn = true
        queue.refresh()
        advanceUntilIdle()
        assertEquals(listOf("first"), reads)
        assertEquals("first", pending?.text)
        queue.handled("unrelated")
        advanceUntilIdle()
        assertEquals("first", pending?.id)
        queue.handled("first")
        advanceUntilIdle()
        assertEquals(listOf("first", "second"), reads)
        assertEquals("second", pending?.text)
        queue.handled("second")
        assertNull(pending)
    }

    @Test
    fun logoutDiscardsPendingAndQueuedSharesBeforeAnotherAccountLogsIn() = runTest {
        var signedIn = true
        var epoch = 0L
        var pending: SharedDraftContent? = null
        val reads = mutableListOf<String>()
        val queue = SharedContentReadQueue(this, { signedIn }, { epoch }, { pending = it }, { error("Unexpected failure") })
        for (id in listOf("old-pending", "old-queued")) {
            queue.enqueue { reads += id; SharedDraftContent(id) }
        }
        advanceUntilIdle()
        assertEquals("old-pending", pending?.id)
        epoch++
        signedIn = false
        queue.refresh()
        assertNull(pending)
        queue.enqueue { reads += "new"; SharedDraftContent("new") }
        signedIn = true
        queue.refresh()
        advanceUntilIdle()
        assertEquals(listOf("old-pending", "new"), reads)
        assertEquals("new", pending?.id)
        assertEquals(1L, pending?.epoch)
    }

    @Test
    fun logoutCancelsInFlightReadAndRejectsEvenALateUncancellableResult() = runTest {
        var signedIn = true
        var epoch = 0L
        val release = CompletableDeferred<Unit>()
        val delivered = mutableListOf<String>()
        var failures = 0
        val queue = SharedContentReadQueue(this, { signedIn }, { epoch }, { it?.let { delivered += it.id } }, { failures++ })
        queue.enqueue {
            withContext(NonCancellable) { release.await() }
            SharedDraftContent("old")
        }
        runCurrent()
        signedIn = false
        queue.refresh()
        epoch++
        queue.refresh()
        queue.enqueue { SharedDraftContent("new") }
        signedIn = true
        queue.refresh()
        release.complete(Unit)
        advanceUntilIdle()
        assertEquals(listOf("new"), delivered)
        assertEquals(0, failures)
    }

    @Test
    fun epochChangeAloneRejectsStaleReadBeforeTokenCollectorRuns() = runTest {
        var epoch = 0L
        val release = CompletableDeferred<Unit>()
        var pending: SharedDraftContent? = null
        val queue = SharedContentReadQueue(this, { true }, { epoch }, { pending = it }, { error("Unexpected failure") })
        queue.enqueue { release.await(); SharedDraftContent("old") }
        runCurrent()
        epoch++
        release.complete(Unit)
        advanceUntilIdle()
        assertNull(pending)
        queue.enqueue { SharedDraftContent("new") }
        advanceUntilIdle()
        assertEquals("new", pending?.id)
        assertEquals(1L, pending?.epoch)
    }

    @Test
    fun queueLimitIncludesReadingAndReadySharesAndRecoversAfterHandling() = runTest {
        var signedIn = false
        var pending: SharedDraftContent? = null
        val queue = SharedContentReadQueue(this, { signedIn }, { 0L }, { pending = it }, { error("Unexpected failure") })
        repeat(MAX_PENDING_SHARES) { index -> assertTrue(queue.enqueue { SharedDraftContent("$index") }) }
        assertFalse(queue.enqueue { error("Rejected share must not be read") })
        signedIn = true
        queue.refresh()
        assertFalse(queue.enqueue { error("In-flight share counts toward limit") })
        advanceUntilIdle()
        assertFalse(queue.enqueue { error("Ready share counts toward limit") })
        queue.handled(requireNotNull(pending).id)
        assertTrue(queue.enqueue { SharedDraftContent("extra") })
        advanceUntilIdle()
        assertEquals("1", pending?.id)
    }

    @Test
    fun readFailureShowsRecoveryAndAllowsTheNextShare() = runTest {
        var pending: SharedDraftContent? = null
        var failures = 0
        val queue = SharedContentReadQueue(this, { true }, { 0L }, { pending = it }, { failures++ })
        queue.enqueue { error("Unreadable attachment") }
        queue.enqueue { SharedDraftContent("next") }
        advanceUntilIdle()
        assertEquals(1, failures)
        assertEquals("next", pending?.id)
    }
}
