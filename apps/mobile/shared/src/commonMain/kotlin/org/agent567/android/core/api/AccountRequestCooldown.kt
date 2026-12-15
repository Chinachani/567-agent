package org.agent567.android.core.api

import kotlin.time.TimeSource
import org.agent567.android.core.error.Agent567Exception

/** One account API client shares the server's wait across login, renewal and catalog reads. */
internal class AccountRequestCooldown(
    private val clock: () -> Long = TimeSource.Monotonic.markNow().let { start ->
        { start.elapsedNow().inWholeMilliseconds }
    },
) {
    private var until = 0L

    @Synchronized
    fun checkReady() {
        val remaining = until - clock()
        if (remaining > 0) throw limited(remaining)
    }

    @Synchronized
    fun reject(retryAfter: String?): Nothing {
        val now = clock()
        val wait = chatRetryAfterMs(retryAfter)?.takeIf { it > 0 } ?: 120_000L
        until = maxOf(until, now + wait.coerceAtMost(Long.MAX_VALUE - now))
        throw limited(until - now)
    }

    private fun limited(remaining: Long): Agent567Exception.Api {
        val seconds = (remaining - 1) / 1000 + 1
        return Agent567Exception.Api(429, null, "请求过于频繁，请在 $seconds 秒后再试。")
    }
}
