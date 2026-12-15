package org.agent567.android.core.api

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.*
import org.agent567.android.core.Agent567Client
import org.agent567.android.core.Agent567Config
import org.agent567.android.core.auth.InMemoryTokenStore
import org.agent567.android.core.error.Agent567Exception
import org.agent567.android.core.net.Agent567Json
import kotlin.test.*

class BillingAccountHostTest {
    private val profile = """{"id":7,"username":"sample","role":10}"""
    private val entry = """{"subscription":{"id":1,"plan_id":4,"user_id":7,"amount_total":80,"amount_used":22,"start_time":1,"end_time":2,"status":"active"}}"""
    private val plans = """[{"plan":{"id":4,"title":"Month","price_amount":4.75,"currency":"USD","total_amount":80,"duration_unit":"month","duration_value":1,"enabled":true}}]"""
    private val log = """{"user_id":7,"created_at":1700000000,"model_name":"model","quota":12,"is_stream":true,"request_id":"id+1","other":"{\"billing_source\":\"subscription\",\"subscription_consumed\":12,\"frt\":180.3}"}"""

    private fun serve(respond: (HttpExchange) -> String, test: suspend (Agent567Client) -> Unit) = runBlocking {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { request ->
            val data = respond(request)
            if (request.responseCode == -1) {
                val bytes = """{"success":true,"data":$data}""".toByteArray()
                request.sendResponseHeaders(200, bytes.size.toLong())
                request.responseBody.use { it.write(bytes) }
            }
            request.close()
        }
        server.start()
        val client = Agent567Client.create(Agent567Config("http://127.0.0.1:${server.address.port}"), InMemoryTokenStore("test", "test"))
        try {
            test(client)
        } finally {
            client.close()
            server.stop(0)
        }
    }

    @Test fun loadOnlyRequestedRecordsAndEnforceScope() {
        val requests = java.util.concurrent.CopyOnWriteArrayList<String>()
        serve({ request ->
            requests += request.requestURI.toString()
            when (request.requestURI.path) {
                "/api/user/self" -> profile
                "/api/log/self" -> """{"page":1,"page_size":20,"total":21,"items":[$log]}"""
                "/api/log/" -> """{"page":2,"page_size":20,"total":21,"items":[${log.replace("\"user_id\":7", "\"user_id\":8")}] }"""
                "/api/user/topup/self", "/api/user/topup" -> """{"page":1,"page_size":20,"total":1,"items":[{"user_id":7,"amount":60,"money":2.75,"payment_method":"alipay","create_time":5,"trade_no":"ORDER","status":"pending"}]}"""
                "/api/subscription/admin/users/7/subscriptions" -> "[$entry]"
                else -> "null"
            }
        }) { client ->
            val user = client.auth.me()
            val account = client.subscription.billing(user)
            assertTrue(user.isAdmin)
            assertEquals(listOf("/api/user/self"), requests.toList())
            val page = account.usage(filter = UsageFilter.Request, keyword = " id+1 ")
            assertTrue(page.hasNext)
            assertContains(requests.last(), "request_id=id%2B1")
            assertContains(requests.last(), "type=2")
            val item = page.items.single()
            assertEquals(true, item.stream)
            assertEquals("id+1", item.requestId)
            assertEquals(180L, item.details.firstMs)
            assertEquals(12L, item.details.consumed)
            assertFalse(account.usage(2, true, UsageFilter.Username, "someone").hasNext)
            assertContains(requests.last(), "/api/log/?")
            assertContains(requests.last(), "p=2")
            assertContains(requests.last(), "username=someone")
            assertEquals("ORDER", account.orders(keyword = "ORDER").items.single().number)
            assertContains(requests.last(), "keyword=ORDER")
            assertEquals("2.75", account.orders(all = true).items.single().money.content)
            assertContains(requests.last(), "/api/user/topup?")
            assertEquals(22L, account.forMember(7).single().used)
            val ordinary = client.subscription.billing(user.copy(role = 1))
            val before = requests.size
            assertFailsWith<IllegalArgumentException> { ordinary.usage(all = true) }
            assertFailsWith<IllegalArgumentException> { ordinary.orders(all = true) }
            assertFailsWith<IllegalArgumentException> { ordinary.forMember(7) }
            assertEquals(before, requests.size)
        }
    }

    @Test fun preferenceUsesServerConfirmationAndPlanChangesBlockPurchase() {
        var changed = false
        val writes = java.util.concurrent.CopyOnWriteArrayList<String>()
        serve({ request ->
            if (request.requestMethod != "GET") {
                writes += "${request.requestMethod} ${request.requestURI.path} ${request.requestHeaders.getFirst("New-Api-User")} ${request.requestBody.reader().readText()}"
            }
            when (request.requestURI.path) {
                "/api/user/self" -> profile
                "/api/subscription/self" -> """{"billing_preference":"subscription_first","subscriptions":[$entry],"all_subscriptions":[$entry]}"""
                "/api/subscription/self/preference" -> """{"billing_preference":"wallet_first"}"""
                "/api/subscription/plans" -> if (changed) plans.replace("4.75", "6") else plans
                else -> "null"
            }
        }) { client ->
            val account = client.subscription.billing(client.auth.me())
            val mine = account.mine()
            assertEquals(4L, mine.records.single().planId)
            assertEquals(BillingPreference.WalletFirst, account.save(BillingPreference.WalletOnly))
            assertEquals("""PUT /api/subscription/self/preference 7 {"billing_preference":"wallet_only"}""", writes.single())
            val plan = account.plans().single()
            changed = true
            assertFailsWith<Agent567Exception.Protocol> { account.purchase(plan) }
            assertFailsWith<IllegalArgumentException> { account.purchase(plan.copy(balance = false)) }
            assertEquals(1, writes.size)
            changed = false
            account.purchase(plan)
            assertEquals("""POST /api/subscription/balance/pay 7 {"plan_id":4}""", writes.last())
            assertEquals(2, writes.size)
        }
    }

    @Test fun rateLimitAppliesAcrossTabsAndWrites() {
        val count = AtomicInteger()
        serve({ request ->
            if (count.incrementAndGet() == 1) profile else {
                request.responseHeaders.add("Retry-After", "45")
                request.sendResponseHeaders(429, -1)
                "null"
            }
        }) { client ->
            val account = client.subscription.billing(client.auth.me())
            assertEquals(429, assertFailsWith<Agent567Exception.Api> { account.orders() }.httpStatus)
            assertEquals(429, assertFailsWith<Agent567Exception.Api> { account.mine() }.httpStatus)
            assertEquals(429, assertFailsWith<Agent567Exception.Api> { account.save(BillingPreference.WalletOnly) }.httpStatus)
            assertNull(account.rate())
            assertEquals(2, count.get())
        }
    }

    @Test fun accountSwitchRejectsInFlightHistoryAndStaleWrites() {
        val received = CountDownLatch(1)
        val release = CountDownLatch(1)
        val count = AtomicInteger()
        serve({ request ->
            count.incrementAndGet()
            if (request.requestURI.path == "/api/user/self") profile else {
                received.countDown()
                release.await(8, TimeUnit.SECONDS)
                """{"page":1,"page_size":20,"total":1,"items":[$log]}"""
            }
        }) { client ->
            val account = client.subscription.billing(client.auth.me())
            coroutineScope {
                val pending = async(Dispatchers.IO) { runCatching { account.usage() } }
                try {
                    assertTrue(received.await(5, TimeUnit.SECONDS))
                    client.auth.logout()
                } finally { release.countDown() }
                assertIs<Agent567Exception.Unauthorized>(pending.await().exceptionOrNull())
                client.auth.loginWithAccessToken("replacement")
                val before = count.get()
                assertFailsWith<Agent567Exception.Unauthorized> { account.save(BillingPreference.WalletOnly) }
                assertEquals(before, count.get())
            }
        }
    }

    @Test fun rejectForeignRecordsAndReadObjectMetadata() {
        serve({ request ->
            when (request.requestURI.path) {
                "/api/user/self" -> profile
                "/api/subscription/self" -> """{"billing_preference":"wallet_only","subscriptions":[$entry],"all_subscriptions":[${entry.replace("user_id\":7", "user_id\":9")}]}"""
                else -> """{"page":1,"page_size":20,"total":1,"items":[{"user_id":7,"created_at":5,"quota":1,"other":{"cache_tokens":42}}]}"""
            }
        }) { client ->
            val account = client.subscription.billing(client.auth.me())
            assertFailsWith<Agent567Exception.Protocol> { account.mine() }
            val record = account.usage().items.single()
            assertEquals(42L, record.details.cached)
            assertNull(record.stream)
        }
    }

    @Test fun recordsDropChannelAndRawMetadataAtDecodeTime() {
        val hidden = """{"channel_name":"private-route","channel_id":54123,"admin_info":{"note":"internal-note"},"unknown":"private-extra","cache_tokens":3,"billing_source":"wallet"}"""
        val escaped = kotlinx.serialization.json.JsonPrimitive(hidden)
        serve({ request ->
            if (request.requestURI.path == "/api/user/self") profile else {
                val fields = """"user_id":7,"created_at":5,"quota":6,"channel_name":"private-route","channel":54123,"channel_id":54123"""
                """{"page":1,"page_size":20,"total":2,"items":[{$fields,"other":$hidden},{$fields,"other":$escaped}]}"""
            }
        }) { client ->
            val account = client.subscription.billing(client.auth.me())
            for (scope in listOf(false, true)) {
                val records = account.usage(all = scope).items
                assertEquals(2, records.size)
                for (record in records) {
                    assertEquals(UsageDetails(source = "wallet", cached = 3), record.details)
                    val serialized = Agent567Json.encodeToString(UsageRecord.serializer(), record)
                    for (hiddenValue in listOf("channel", "other", "private-route", "54123", "internal-note", "private-extra")) {
                        assertFalse(hiddenValue in record.toString() || hiddenValue in serialized)
                    }
                }
            }
        }
    }

    @Test fun everyAdminReadRechecksServerIdentityAndRevocationHidesControls() {
        val role = AtomicInteger(10)
        val id = AtomicInteger(7)
        val adminRequests = AtomicInteger()
        serve({ request ->
            if (request.requestURI.path == "/api/user/self") {
                """{"id":${id.get()},"username":"sample","role":${role.get()}}"""
            } else {
                adminRequests.incrementAndGet()
                """{"page":1,"page_size":20,"total":0,"items":[]}"""
            }
        }) { client ->
            val user = client.auth.me()
            val account = client.subscription.billing(user)
            assertFalse(account.admin.value)
            assertTrue(account.verifyAdmin())
            account.usage(all = true)
            role.set(1)
            assertEquals(403, assertFailsWith<Agent567Exception.Api> { account.orders(all = true) }.httpStatus)
            assertFalse(account.admin.value)
            assertFailsWith<Agent567Exception.Api> { account.forMember(8) }
            val forged = client.subscription.billing(user.copy(role = 100))
            assertFalse(forged.verifyAdmin())
            assertFailsWith<Agent567Exception.Api> { forged.usage(all = true) }
            role.set(100)
            assertTrue(account.verifyAdmin())
            id.set(8)
            assertFailsWith<Agent567Exception.Protocol> { account.usage(all = true) }
            assertFalse(account.admin.value)
            assertEquals(1, adminRequests.get())
        }
    }

    @Test fun logoutWhileCheckingRoleCannotIssueAnAdminRequest() {
        val checking = CountDownLatch(1)
        val release = CountDownLatch(1)
        val count = AtomicInteger()
        serve({
            if (count.incrementAndGet() == 2) {
                checking.countDown()
                release.await(8, TimeUnit.SECONDS)
            }
            profile
        }) { client ->
            val account = client.subscription.billing(client.auth.me())
            coroutineScope {
                val pending = async(Dispatchers.IO) { runCatching { account.orders(all = true) } }
                try {
                    assertTrue(checking.await(5, TimeUnit.SECONDS))
                    client.auth.logout()
                } finally { release.countDown() }
                assertIs<Agent567Exception.Unauthorized>(pending.await().exceptionOrNull())
                assertFalse(account.admin.value)
                assertEquals(2, count.get())
            }
        }
    }

    @Test fun purchaseIsNeverReplayedOnAuthFailure() {
        val writes = AtomicInteger()
        serve({ request ->
            when (request.requestURI.path) {
                "/api/user/self" -> profile
                "/api/subscription/plans" -> plans
                else -> {
                    writes.incrementAndGet()
                    request.sendResponseHeaders(401, -1)
                    "null"
                }
            }
        }) { client ->
            val account = client.subscription.billing(client.auth.me())
            assertFails { account.purchase(account.plans().single()) }
            assertEquals(1, writes.get())
        }
    }

    @Test fun statusIsAnonymousAndCoalescedAcrossScreensAndRecheckedAfterLogin() {
        val hits = AtomicInteger()
        val headers = java.util.concurrent.CopyOnWriteArrayList<String>()
        serve({ request ->
            if (request.requestURI.path == "/api/status") {
                headers += listOfNotNull(request.requestHeaders.getFirst("Authorization"), request.requestHeaders.getFirst("New-Api-User"))
                if (hits.incrementAndGet() == 1) {
                    """{"quota_per_unit":1000000,"quota_display_type":"CNY","usd_exchange_rate":7.25}"""
                } else """{"quota_per_unit":250000}"""
            } else profile
        }) { client ->
            val user = client.auth.me()
            val account = client.subscription.billing(user)
            coroutineScope {
                List(8) { async { client.subscription.billing(user).rate()?.amount(-500_000, consumption = true) } }
                    .awaitAll().forEach { assertEquals("¥3.625", it) }
            }
            assertEquals(1, hits.get())
            client.auth.logout()
            client.auth.loginWithAccessToken("other")
            assertFailsWith<Agent567Exception.Unauthorized> { account.rate() }
            assertEquals("$2.00", client.subscription.billing(user).rate()?.amount(500_000))
            assertEquals(2, hits.get())
            assertTrue(headers.isEmpty())
        }
    }

    @Test fun limitedStatusBacksOffWithoutBlockingUsage() {
        val hits = AtomicInteger()
        serve({ request ->
            when (request.requestURI.path) {
                "/api/status" -> {
                    hits.incrementAndGet()
                    request.responseHeaders.add("Retry-After", "60")
                    request.sendResponseHeaders(429, -1)
                    "null"
                }
                "/api/user/self" -> profile
                else -> """{"page":1,"page_size":20,"total":1,"items":[$log]}"""
            }
        }) { client ->
            val account = client.subscription.billing(client.auth.me())
            repeat(3) { assertNull(account.rate()) }
            assertEquals(12L, account.usage().items.single().quota)
            assertEquals(1, hits.get())
        }
    }

    @Test fun statusReturnedAfterLogoutCannotPopulateNewSession() {
        val received = CountDownLatch(1)
        val release = CountDownLatch(1)
        val hits = AtomicInteger()
        serve({ request ->
            if (request.requestURI.path != "/api/status") profile else {
                val index = hits.incrementAndGet()
                received.countDown()
                release.await(8, TimeUnit.SECONDS)
                """{"quota_per_unit":$index}"""
            }
        }) { client ->
            val user = client.auth.me()
            val account = client.subscription.billing(user)
            coroutineScope {
                val pending = async(Dispatchers.IO) { runCatching { account.rate() } }
                try {
                    assertTrue(received.await(5, TimeUnit.SECONDS))
                    client.auth.logout()
                } finally { release.countDown() }
                assertIs<Agent567Exception.Unauthorized>(pending.await().exceptionOrNull())
            }
            client.auth.loginWithAccessToken("other")
            assertEquals("$0.50", client.subscription.billing(user).rate()?.amount(1))
        }
    }
}
