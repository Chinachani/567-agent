package org.agent567.android.core.api

import androidx.lifecycle.viewModelScope
import com.russhwolf.settings.MapSettings
import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.util.concurrent.atomic.AtomicInteger
import org.agent567.android.core.Agent567Client
import org.agent567.android.core.Agent567Config
import org.agent567.android.core.error.Agent567Exception
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.test.resetMain
import org.agent567.android.app.AppContainer
import org.agent567.android.app.AppPreferences
import org.agent567.android.core.auth.InMemoryTokenStore
import org.agent567.android.core.net.NetworkAvailability
import org.agent567.android.data.session.SettingsSessionStore
import org.agent567.android.ui.AppViewModel
import org.agent567.android.ui.navigation.AppRoute
import kotlin.test.*

@OptIn(ExperimentalCoroutinesApi::class)
class AccountVerificationHostTest {
    @Test fun concurrentLimitsKeepLongestWaitAndRecoverOnDeadline() {
        var time = 0L
        val cooldown = AccountRequestCooldown { time }
        assertFailsWith<Agent567Exception.Api> { cooldown.reject("180") }
        time = 1_000
        assertFailsWith<Agent567Exception.Api> { cooldown.reject("1") }
        time = 179_999
        assertFailsWith<Agent567Exception.Api> { cooldown.checkReady() }
        time++
        cooldown.checkReady()
        assertFailsWith<Agent567Exception.Api> { cooldown.reject(null) }
        time += 119_999
        assertFailsWith<Agent567Exception.Api> { cooldown.checkReady() }
        time++
        cooldown.checkReady()
    }

    @Test fun rejectedRefreshAndSavedPasswordRequireLoginAndKeepLocalHistory() = runBlocking {
        Dispatchers.setMain(Dispatchers.Unconfined)
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { request ->
            request.requestBody.close()
            val (status, body) = when (request.requestURI.path) {
                "/api/user/self", "/api/user/auth/refresh" -> 401 to """{"success":false,"message":"token expired"}"""
                "/api/user/login/encryption-key" -> 200 to """{"success":true,"data":{"enabled":false}}"""
                "/api/user/login" -> 200 to """{"success":false,"message":"用户名或密码错误"}"""
                else -> 200 to """{"success":true,"data":{}}"""
            }
            val bytes = body.toByteArray()
            request.sendResponseHeaders(status, bytes.size.toLong())
            request.responseBody.use { it.write(bytes) }
        }
        server.start()
        val preferences = AppPreferences(MapSettings()).apply {
            setServerUrl("http://127.0.0.1:${server.address.port}")
            authToken = "expired"
            authRefreshToken = "session=expired"
            authLoginType = "account"
            authAccount = "test"
            authPassword = "old-password"
            authUsername = "cached"
            authUserId = 7
        }
        val store = SettingsSessionStore(MapSettings(), Dispatchers.IO)
        val history = store.createSession("keep")
        val container = AppContainer(preferences, InMemoryTokenStore(), store, loadServiceRoutes = { emptyList() })
        val vm = AppViewModel(container)
        try {
            val state = withTimeout(5_000) {
                vm.state.first { it.bootstrapped && !it.authLoading && (it.route == AppRoute.Login || it.accountVerificationMessage != null) }
            }
            assertEquals(AppRoute.Login, state.route)
            assertFalse(state.mainAccessGranted)
            assertNull(preferences.authToken)
            assertNull(preferences.authPassword)
            assertNull(container.tokenStore.accessToken)
            assertEquals(history.id, store.getSession(history.id)?.id)
        } finally {
            vm.viewModelScope.coroutineContext.job.cancelAndJoin()
            container.close()
            server.stop(0)
            Dispatchers.resetMain()
        }
    }

    @Test fun cachedAccountReportsOfflineVerificationThenRecoversWithoutLogout() = runBlocking {
        Dispatchers.setMain(Dispatchers.Unconfined)
        var available = false
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { request ->
            request.requestBody.close()
            val body = if (!available) """{"success":false,"message":"unavailable"}""" else when(request.requestURI.path) {
                "/api/user/self" -> """{"success":true,"data":{"id":7,"username":"verified","quota":500000}}"""
                "/api/user/models" -> """{"success":true,"data":["model"]}"""
                else -> """{"success":true,"data":{}}"""
            }
            val bytes = body.toByteArray()
            request.sendResponseHeaders(if (available) 200 else 503, bytes.size.toLong())
            request.responseBody.use { it.write(bytes) }
        }
        server.start()
        val preferences = AppPreferences(MapSettings()).apply {
            setServerUrl("http://127.0.0.1:${server.address.port}")
            authUsername = "cached"
            authUserId = 7
            setCachedGroupModels(null, listOf("model"))
        }
        val tokens = InMemoryTokenStore("sk-test", "sk-test")
        val container = AppContainer(preferences, tokens, SettingsSessionStore(MapSettings(), Dispatchers.IO),
            networkAvailability = MutableStateFlow(NetworkAvailability.Available), loadServiceRoutes = { emptyList() })
        val vm = AppViewModel(container)
        try {
            val offline = withTimeout(20_000) { vm.state.first { it.bootstrapped && it.accountVerificationMessage != null } }
            assertTrue(offline.mainAccessGranted)
            assertEquals("cached", offline.user?.username)
            assertFalse(offline.accountVerifying)
            assertEquals("sk-test", tokens.accessToken)
            available = true
            vm.refreshQuota()
            val restored = withTimeout(20_000) { vm.state.first { !it.quotaRefreshing && it.user?.username == "verified" } }
            assertNull(restored.accountVerificationMessage)
            assertEquals("sk-test", tokens.accessToken)
        } finally {
            vm.viewModelScope.coroutineContext.job.cancelAndJoin(); container.close(); server.stop(0); Dispatchers.resetMain()
        }
    }

    @Test fun profileAndRefreshKeepRawQuotaAndReuseTheSiteRate() = runBlocking {
        Dispatchers.setMain(Dispatchers.Unconfined)
        val reads = AtomicInteger()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { request ->
            request.requestBody.close()
            val body = if (request.requestURI.path == "/api/user/self") {
                val quota = reads.incrementAndGet() * 500000
                """{"success":true,"data":{"id":7,"username":"verified","quota":$quota}}"""
            } else if (request.requestURI.path == "/api/status") {
                """{"success":true,"data":{"quota_per_unit":1000000,"quota_display_type":"CNY","usd_exchange_rate":7}}"""
            } else """{"success":true,"data":{}}"""
            val bytes = body.toByteArray()
            request.sendResponseHeaders(200, bytes.size.toLong())
            request.responseBody.use { it.write(bytes) }
        }
        server.start()
        val preferences = AppPreferences(MapSettings()).apply {
            setServerUrl("http://127.0.0.1:${server.address.port}")
            authUsername = "cached"
            authUserId = 7
        }
        val container = AppContainer(preferences, InMemoryTokenStore("sk-test", "sk-test"),
            SettingsSessionStore(MapSettings(), Dispatchers.IO), loadServiceRoutes = { emptyList() })
        val vm = AppViewModel(container)
        try {
            val started = withTimeout(10_000) { vm.state.first { it.subscription != null && !it.accountVerifying } }
            assertEquals(1, reads.get())
            assertEquals(500000L, started.user?.quota)
            val startedUser = assertNotNull(started.user)
            assertEquals("¥3.50", container.client.subscription.billing(startedUser).rate().balance(startedUser.quota))
            vm.refreshQuota()
            val updated = withTimeout(10_000) { vm.state.first { !it.quotaRefreshing && it.user?.quota == 1000000L } }
            assertEquals(2, reads.get())
            val updatedUser = assertNotNull(updated.user)
            assertEquals("¥7.00", container.client.subscription.billing(updatedUser).rate().balance(updatedUser.quota))
            assertEquals(1000000L, preferences.authQuota)
        } finally {
            vm.viewModelScope.coroutineContext.job.cancelAndJoin()
            container.close()
            server.stop(0)
            Dispatchers.resetMain()
        }
    }

    @Test fun loginCooldownCoversHandshakePasswordAndCookieExchange() = runBlocking {
        val keyPath = "/api/user/login/encryption-key"
        val loginPath = "/api/user/login"
        val refreshPath = "/api/user/auth/refresh"
        val expectedPaths = listOf(keyPath, loginPath, refreshPath)
        for ((index, limitedPath) in expectedPaths.withIndex()) {
            val paths = java.util.concurrent.CopyOnWriteArrayList<String>()
            val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
            server.createContext("/") { request ->
                val path = request.requestURI.path
                paths.add(path)
                request.requestBody.close()
                val status = if (path == limitedPath) 429 else 200
                val body = when {
                    status == 429 -> """{"success":false,"code":40101,"message":"invalid credentials"}"""
                    path == keyPath -> """{"success":true,"data":{"enabled":false}}"""
                    else -> {
                        request.responseHeaders.add("Set-Cookie", "session=test; Path=/")
                        """{"success":true,"data":{}}"""
                    }
                }
                val bytes = body.toByteArray()
                request.sendResponseHeaders(status, bytes.size.toLong())
                request.responseBody.use { it.write(bytes) }
            }
            server.start()
            val tokens = InMemoryTokenStore()
            val client = Agent567Client.create(Agent567Config("http://127.0.0.1:${server.address.port}"), tokens)
            try {
                for (account in listOf("first", "second")) {
                    val error = assertFailsWith<Agent567Exception.Api> { client.auth.loginWithAccount(account, "test") }
                    assertEquals(429, error.httpStatus)
                    assertTrue(error.message.contains("秒后再试"))
                }
                assertEquals(expectedPaths.take(index + 1), paths.toList(), limitedPath)
                assertFalse(client.auth.isLoggedIn)
            } finally {
                client.close()
                server.stop(0)
            }
        }
    }

    @Test fun limitedCatalogDoesNotFetchGroupKeysOrRetryOnNavigation() = runBlocking {
        val paths = java.util.concurrent.CopyOnWriteArrayList<String>()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { request ->
            paths.add(request.requestURI.path)
            request.requestBody.close()
            request.responseHeaders.add("Retry-After", "180")
            val bytes = """{"success":false,"code":40101,"message":"token expired"}""".toByteArray()
            request.sendResponseHeaders(429, bytes.size.toLong())
            request.responseBody.use { it.write(bytes) }
        }
        server.start()
        val tokens = InMemoryTokenStore("account-test", "session=test")
        val client = Agent567Client.create(Agent567Config("http://127.0.0.1:${server.address.port}"), tokens)
        try {
            assertFailsWith<Agent567Exception.Api> { client.models.refreshGroupModels("test") }.also {
                assertEquals(429, it.httpStatus)
            }
            assertFailsWith<Agent567Exception.Api> { client.models.getAvailableGroups() }
            assertFailsWith<Agent567Exception.Api> { client.auth.me() }
            assertFailsWith<Agent567Exception.Api> { client.auth.loginWithAccount("test", "test") }
            assertEquals(listOf("/api/user/models"), paths.toList())
            assertEquals("account-test", tokens.accessToken)
        } finally {
            client.close()
            server.stop(0)
        }
    }

    @Test fun rateLimitedRefreshKeepsSessionAndDoesNotFallBackToPassword() = runBlocking {
        val paths = java.util.concurrent.CopyOnWriteArrayList<String>()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { request ->
            paths.add(request.requestURI.path)
            request.requestBody.close()
            val status = if (request.requestURI.path == "/api/user/self") 401 else 429
            val bytes = """{"success":false,"message":"token expired"}""".toByteArray()
            request.sendResponseHeaders(status, bytes.size.toLong())
            request.responseBody.use { it.write(bytes) }
        }
        server.start()
        val prefs = AppPreferences(MapSettings()).apply {
            authLoginType = "account"
            authAccount = "test"
            authPassword = "test"
        }
        val tokens = InMemoryTokenStore("account-test", "session=test")
        val client = Agent567Client.create(Agent567Config("http://127.0.0.1:${server.address.port}"), tokens, preferences = prefs)
        try {
            repeat(2) { assertFailsWith<Agent567Exception.Api> { client.auth.me() }.also { assertEquals(429, it.httpStatus) } }
            assertEquals(listOf("/api/user/self", "/api/user/auth/refresh"), paths.toList())
            assertEquals("account-test", tokens.accessToken)
        } finally {
            client.close()
            server.stop(0)
        }
    }
}
