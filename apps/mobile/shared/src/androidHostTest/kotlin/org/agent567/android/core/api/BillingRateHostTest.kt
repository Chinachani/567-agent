package org.agent567.android.core.api

import com.sun.net.httpserver.HttpServer
import io.ktor.client.request.get
import java.net.InetSocketAddress
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.runBlocking
import org.agent567.android.core.Agent567Config
import org.agent567.android.core.net.createBareHttpClient
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlin.test.*

class BillingRateHostTest {
    private fun rate(fields: String) = BillingRate.fromStatus(Json.parseToJsonElement("{$fields}").jsonObject)

    @Test fun builtInOriginsConvertQuotaEvenBeforeStatusIsAvailable() {
        for (origin in listOf("https://a.567.wiki", "https://api.567.wiki")) {
            val rate = BillingRate.initial(origin)
            assertEquals("$1.00", rate.balance(500000))
            assertEquals("$0.10", rate.balance(50000))
            assertEquals("$0.01", rate.balance(5000))
        }
        assertNull(BillingRate.initial("https://other.example"))
    }

    @Test fun respectsDisplayModeAndPreservesTinyAmountsAndSignedBalances() {
        val usd = assertNotNull(rate(""""quota_per_unit":500000"""))
        assertEquals("$0.000002", usd.amount(1))
        assertEquals("$0.00", usd.amount(0))
        assertEquals("-$0.25", usd.amount(-125000))
        assertEquals("$18446744073709.551616", usd.amount(Long.MIN_VALUE, consumption = true))
        assertEquals("9223372036854775808", Long.MIN_VALUE.consumptionUnits())
        val custom = assertNotNull(rate(""""quota_per_unit":1000000000,"quota_display_type":"CUSTOM",
            "custom_currency_symbol":" € ","custom_currency_exchange_rate":1.25"""))
        assertEquals("€1.25E-9", custom.amount(1))
        assertEquals("€1.25", custom.amount(1_000_000_000))
        assertEquals("$0.50", rate(""""quota_per_unit":2,"quota_display_type":"USD","display_in_currency":false""")?.amount(1))
    }

    @Test fun missingOrUnsupportedConversionNeverInventsAnAmount() {
        for (perUsd in listOf("null", "0", "-1", "1e999", "[]", "\"123\"")) {
            assertNull(rate(""""quota_per_unit":$perUsd"""))
        }
        for (fields in listOf(
            """"display_in_currency":false""", """"quota_display_type":"TOKENS"""", """"quota_display_type":"other"""",
            """"quota_display_type":"CNY","usd_exchange_rate":0""",
            """"quota_display_type":"CUSTOM","custom_currency_symbol":"  ","custom_currency_exchange_rate":1""",
            """"quota_display_type":"CUSTOM","custom_currency_symbol":"€"""",
        )) assertNull(rate(""""quota_per_unit":10,$fields"""))
        assertNull(rate(""))
    }

    @Test fun failedStatusRetriesAfterServerDelayAndSuccessfulRateExpires() = runBlocking {
        val hits = AtomicInteger()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/status") { request ->
            val index = hits.incrementAndGet()
            if (index == 1) {
                request.responseHeaders.add("Retry-After", "90")
                request.sendResponseHeaders(429, -1)
            } else {
                val bytes = """{"success":true,"data":{"quota_per_unit":$index}}""".toByteArray()
                request.sendResponseHeaders(200, bytes.size.toLong())
                request.responseBody.use { it.write(bytes) }
            }
            request.close()
        }
        server.start()
        val origin = "http://127.0.0.1:${server.address.port}"
        val http = createBareHttpClient(Agent567Config(origin))
        try {
            var now = 0L
            val cache = BillingRateCache({ now }) { http.get("$origin/api/status") }
            suspend fun amount() = cache.read(1, 7) {}?.amount(6)
            assertNull(amount())
            now = 89_999
            assertNull(amount())
            assertEquals(1, hits.get())
            now = 90_000
            assertEquals("$3.00", amount())
            now += 299_999
            assertEquals("$3.00", amount())
            now++
            assertEquals("$2.00", amount())
        } finally {
            http.close()
            server.stop(0)
        }
    }
}
