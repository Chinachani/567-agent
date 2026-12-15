package org.agent567.android.ui

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import java.net.InetAddress
import java.net.ServerSocket
import java.net.SocketException
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread
import kotlin.test.Test
import kotlin.test.assertEquals
import org.agent567.android.app.ThemeMode
import org.agent567.android.core.Agent567Client
import org.agent567.android.core.Agent567Config
import org.agent567.android.core.auth.InMemoryTokenStore
import org.agent567.android.core.model.User
import org.agent567.android.ui.i18n.Str
import org.agent567.android.ui.me.AccountBalance
import org.agent567.android.ui.me.AccountScreen
import org.agent567.android.ui.theme.Agent567Theme
import org.junit.Rule
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class BillingScreenTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private val statusReads = AtomicInteger()

    private fun response(path: String): String = when (path) {
        "/api/status" -> {
            statusReads.incrementAndGet()
            """{"quota_per_unit":1000000,"quota_display_type":"CNY","usd_exchange_rate":7}"""
        }
        "/api/user/self" -> """{"id":7,"username":"sample","role":10}"""
        "/api/log/self" -> """{"page":1,"page_size":20,"total":1,"items":[{"user_id":7,"created_at":1,"quota":-1,
            "prompt_tokens":85,"completion_tokens":31,"other":{"billing_source":"wallet","cache_tokens":12}}]}"""
        "/api/log/" -> """{"page":1,"page_size":20,"total":1,"items":[{"user_id":8,"username":"member","created_at":1,
            "quota":120,"other":{"billing_source":"subscription","subscription_consumed":-500000}}]}"""
        "/api/subscription/self" -> """{"billing_preference":"subscription_first","subscriptions":[{"subscription":{
            "id":1,"user_id":7,"plan_id":4,"amount_total":1000000,"amount_used":250000,"start_time":1,"end_time":2,"status":"active"}}]}"""
        "/api/subscription/plans" -> """[{"plan":{"id":4,"title":"Month","price_amount":4.75,"currency":"USD",
            "total_amount":1000000,"duration_unit":"month","duration_value":1,"enabled":true}}]"""
        else -> "null"
    }

    private fun display(text: String) {
        rule.waitUntil(10_000) { rule.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText(text).performScrollTo().assertIsDisplayed()
    }

    @Test fun accountShowsSiteCurrencyAcrossPersonalAdminAndSubscriptionViews() {
        val server = ServerSocket(0, 10, InetAddress.getByName("127.0.0.1"))
        val worker = thread(isDaemon = true) {
            while (!server.isClosed) {
                val connection = try { server.accept() } catch (e: SocketException) {
                    if (server.isClosed) break else throw e
                }
                connection.use { socket ->
                    socket.soTimeout = 5000
                    val reader = socket.getInputStream().bufferedReader()
                    val path = reader.readLine()?.substringAfter(' ')?.substringBefore(' ')?.substringBefore('?') ?: return@use
                    while (!reader.readLine().isNullOrEmpty()) { /* Consume HTTP headers. */ }
                    val body = """{"success":true,"data":${response(path)}}""".toByteArray()
                    socket.getOutputStream().apply {
                        write("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n".toByteArray())
                        write(body)
                        flush()
                    }
                }
            }
        }
        val client = Agent567Client.create(Agent567Config("http://127.0.0.1:${server.localPort}"), InMemoryTokenStore("test", "test"))
        try {
            rule.setContent {
                Agent567Theme(ThemeMode.Light) {
                    AccountScreen(User(7, "sample", "Sample", quota = -250000, role = 10), {}, {}, {}, {}, { _, _ -> },
                        repository = client.subscription, balance = { user ->
                            AccountBalance(user, {}, false, { _, _ -> }, { _, _, _, _ -> }, repository = client.subscription)
                        })
                }
            }
            display("-¥1.75")
            rule.onNodeWithText(Str.mobileTopupAction).performClick()
            display("${Str.accountBalanceSection} · -¥1.75")
            androidx.test.espresso.Espresso.pressBack()
            rule.onNodeWithText(Str.siteUsage).performScrollTo().performClick()
            display("钱包消耗 · ¥0.000007")
            rule.onNodeWithText("原始额度 · 1").assertDoesNotExist()
            rule.onNodeWithText("查看详情").performScrollTo().performClick()
            display("原始额度 · 1")
            display("输入 Token · 85")
            display("输出 Token · 31")
            display("缓存 Token · 12")
            rule.onNodeWithText("全站").performClick()
            display("订阅消耗 · ¥3.50")
            rule.onNodeWithText("查看详情").performScrollTo().performClick()
            display("原始额度 · 500000")
            display("记录金额 · ¥0.00084")
            display("member · ID 8")
            rule.onNodeWithContentDescription(Str.back).performClick()
            rule.onNodeWithText(Str.siteSubscriptions).performScrollTo().performClick()
            display("已用 ¥1.75 / ¥7.00 · 剩余 ¥5.25")
            rule.onNodeWithText("已用 250000 / 1000000 · 剩余 750000 额度").assertDoesNotExist()
            rule.onNodeWithText("可购套餐").performClick()
            display("4.75 USD / 1 个月")
            display("套餐额度 · ¥7.00")
            rule.onNodeWithText("使用余额订阅").performScrollTo().performClick()
            rule.onNodeWithText("当前余额 · -¥1.75").assertIsDisplayed()
            assertEquals(1, statusReads.get())
        } finally {
            client.close()
            server.close()
            worker.join(5000)
        }
    }
}
