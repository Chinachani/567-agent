package org.agent567.android.core.api

import io.ktor.client.statement.HttpResponse
import io.ktor.http.HttpHeaders
import java.math.BigDecimal
import java.math.MathContext
import java.math.RoundingMode
import kotlin.time.TimeSource
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.*
import org.agent567.android.core.ServiceRoute
import org.agent567.android.core.error.Agent567Exception
import org.agent567.android.core.net.parseEnvelope

/** Only raw quota is convertible. Prices, payment amounts and token counts have their own units. */
internal class BillingRate private constructor(
    private val perUsd: BigDecimal,
    private val symbol: String,
    private val exchange: BigDecimal,
) {
    fun amount(quota: Long, consumption: Boolean = false): String {
        val units = BigDecimal.valueOf(quota).abs()
        val amount = units.multiply(exchange).divide(perUsd, MathContext.DECIMAL128)
        val digits = if (amount.signum() > 0 && amount < BigDecimal("0.00000001")) {
            amount.round(MathContext(3, RoundingMode.HALF_UP)).toString()
        } else {
            val rounded = amount.setScale(8, RoundingMode.HALF_UP).stripTrailingZeros()
            rounded.setScale(maxOf(2, rounded.scale())).toPlainString()
        }
        val sign = if (quota < 0 && !consumption) "-" else ""
        return "$sign$symbol$digits"
    }

    companion object {
        // Used only on the two built-in origins while the public status endpoint is unavailable.
        private val official = BillingRate(BigDecimal("500000"), "$", BigDecimal.ONE)
        fun initial(server: String): BillingRate? = official.takeIf { ServiceRoute.fromServer(server) != null }

        fun fromStatus(data: JsonObject): BillingRate? {
            fun positive(name: String): BigDecimal? {
                val value = data[name] as? JsonPrimitive ?: return null
                if (value.isString) return null
                return value.doubleOrNull?.takeIf { it.isFinite() && it > 0 }?.let(BigDecimal::valueOf)
            }
            val perUsd = positive("quota_per_unit") ?: return null
            val mode = data["quota_display_type"]?.takeUnless { it is JsonNull }?.let {
                (it as? JsonPrimitive)?.content ?: return null
            } ?: if (data["display_in_currency"] == JsonPrimitive(false)) "TOKENS" else "USD"
            return when (mode) {
                "USD" -> BillingRate(perUsd, "$", BigDecimal.ONE)
                "CNY" -> BillingRate(perUsd, "¥", positive("usd_exchange_rate") ?: return null)
                "CUSTOM" -> {
                    val field = data["custom_currency_symbol"] as? JsonPrimitive ?: return null
                    val symbol = field.content.trim()
                    if (!field.isString || symbol.length !in 1..12 || symbol.any(Char::isISOControl)) return null
                    BillingRate(perUsd, symbol, positive("custom_currency_exchange_rate") ?: return null)
                }
                else -> null
            }
        }
    }
}

internal fun BillingRate?.balance(quota: Long): String = this?.amount(quota) ?: "$quota 额度"

internal fun Long.consumptionUnits(): String = BigDecimal.valueOf(this).abs().toPlainString()

/** Shared by billing screens on one client. A failed public status read must not block account requests. */
internal class BillingRateCache(
    private val clock: () -> Long = TimeSource.Monotonic.markNow().let { start ->
        { start.elapsedNow().inWholeMilliseconds }
    },
    private val fallback: BillingRate? = null,
    private val fetch: suspend () -> HttpResponse,
) {
    private val mutex = Mutex()
    private var session: Long? = null
    private var owner: Long? = null
    private var rate: BillingRate? = null
    private var expires = 0L
    private val cooldown = AccountRequestCooldown(clock)

    suspend fun read(version: Long, userId: Long, checkOwner: () -> Unit): BillingRate? = mutex.withLock {
        checkOwner()
        val current = session == version && owner == userId
        if (current && clock() < expires) return rate
        val previous = if (current) rate else fallback
        try {
            cooldown.checkReady()
        } catch (_: Agent567Exception.Api) {
            return previous
        }
        var failed = false
        val result = try {
            val response = fetch()
            val retryAfter = response.headers[HttpHeaders.RetryAfter]
            if (response.status.value == 429 || (response.status.value == 503 && retryAfter != null)) {
                cooldown.reject(retryAfter)
            }
            BillingRate.fromStatus(response.parseEnvelope<JsonObject>())
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            failed = true
            previous
        }
        checkOwner()
        session = version
        owner = userId
        rate = result
        expires = clock() + if (failed || result == null) 30_000L else 300_000L
        result
    }
}
