package org.agent567.android.core.net

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.coroutineScope
import org.agent567.android.core.auth.InMemoryTokenStore
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull

class TokenRefresherHostTest {
    @Test
    fun concurrentRequestsShareOneRefreshAttempt() = runBlocking {
        val tokens = InMemoryTokenStore("expired-token", "refresh-cookie")
        val started = CompletableDeferred<Unit>()
        val finish = CompletableDeferred<RefreshOutcome>()
        var calls = 0
        val refresher = TokenRefresher(tokens, {
            calls += 1
            started.complete(Unit)
            finish.await()
        }, null)

        coroutineScope {
            val first = async { refresher.refresh("expired-token") }
            started.await()
            val second = async { refresher.refresh("expired-token") }
            val third = async { refresher.refresh("expired-token") }
            finish.complete(RefreshOutcome.Ok("new-token", "new-cookie"))

            assertIs<RefreshOutcome.Ok>(first.await())
            assertIs<RefreshOutcome.Ok>(second.await())
            assertIs<RefreshOutcome.Ok>(third.await())
        }
        assertEquals(1, calls)
        assertEquals("new-token", tokens.accessToken)
    }

    @Test
    fun rejectedSavedPasswordEndsTheSessionAndCannotRetryTheOldPassword() = runBlocking {
        val tokens = InMemoryTokenStore("expired-token", "refresh-cookie")
        var calls = 0
        var logouts = 0
        val refresher = TokenRefresher(tokens, {
            calls += 1
            RefreshOutcome.AccountRejected
        }, { logouts++ })

        assertEquals(RefreshOutcome.AccountRejected, refresher.refresh())
        assertEquals(RefreshOutcome.Unauthorized, refresher.refresh())
        assertEquals(1, calls)
        assertEquals(1, logouts)
        assertNull(tokens.accessToken)
        assertNull(tokens.refreshToken)
    }

    @Test
    fun genericForbiddenOrServerErrorsDoNotRejectAccountCredentials() {
        assertFalse(isAccountLoginRejected(403, "Forbidden"))
        assertFalse(isAccountLoginRejected(429, "invalid credentials"))
        assertFalse(isAccountLoginRejected(503, "密码错误"))
    }

    @Test
    fun transientRefreshFailuresAreRateLimited() = runBlocking {
        val tokens = InMemoryTokenStore("expired-token", "refresh-cookie")
        var now = 0L
        var calls = 0
        val refresher = TokenRefresher(tokens, {
            calls += 1
            RefreshOutcome.Transient
        }, null, clock = { now })

        assertEquals(RefreshOutcome.Transient, refresher.refresh())
        now += 29_999L
        assertEquals(RefreshOutcome.Transient, refresher.refresh())
        assertEquals(1, calls)
        now += 1L
        assertEquals(RefreshOutcome.Transient, refresher.refresh())
        assertEquals(2, calls)
    }

    @Test
    fun manualLoginDuringRefreshWinsOverLateRefreshResponse() = runBlocking {
        val tokens = InMemoryTokenStore("expired-token", "refresh-cookie")
        val started = CompletableDeferred<Unit>()
        val finish = CompletableDeferred<RefreshOutcome>()
        val refresher = TokenRefresher(tokens, {
            started.complete(Unit)
            finish.await()
        }, null)

        coroutineScope {
            val pending = async { refresher.refresh("expired-token") }
            started.await()
            refresher.installSession("manual-login-token", "manual-login-cookie")
            finish.complete(RefreshOutcome.Ok("late-refresh-token", "late-refresh-cookie"))

            val outcome = assertIs<RefreshOutcome.Ok>(pending.await())
            assertEquals("manual-login-token", outcome.accessToken)
            assertEquals("manual-login-token", tokens.accessToken)
            assertEquals("manual-login-cookie", tokens.refreshToken)
        }
    }
}
