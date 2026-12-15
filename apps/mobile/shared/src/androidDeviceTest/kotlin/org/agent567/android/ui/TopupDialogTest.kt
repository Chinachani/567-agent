package org.agent567.android.ui

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextLayoutResult
import kotlinx.serialization.json.JsonPrimitive
import org.agent567.android.core.PayOrderResult
import org.agent567.android.core.api.TopUpRecord
import org.agent567.android.core.api.UsageDetails
import org.agent567.android.core.api.UsageRecord
import org.agent567.android.core.model.User
import org.agent567.android.ui.i18n.Str
import org.agent567.android.ui.me.AccountBalance
import org.agent567.android.ui.me.AccountScreen
import org.agent567.android.ui.me.MeScreen
import org.agent567.android.ui.me.OrderCard
import org.agent567.android.ui.me.UsageCard
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.agent567.android.app.ThemeMode
import org.agent567.android.ui.me.TopupDialog
import org.agent567.android.ui.theme.Agent567Theme
import org.junit.Rule
import org.junit.runner.RunWith
import kotlin.test.Test

@RunWith(AndroidJUnit4::class)
class TopupDialogTest {
    @get:Rule
    val composeRule = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun opensWithPaymentActionVisibleWithoutDragging() {
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                TopupDialog(
                    user = null,
                    onDismiss = {},
                    onTopupWithKey = { _, _ -> },
                    onCreatePayOrder = { _, _, _, _ -> },
                    onRefreshQuota = {},
                )
            }
        }

        composeRule.onNodeWithText("账户额度充值").assertIsDisplayed()
        composeRule.onNodeWithText("前往支付").assertIsDisplayed()
    }

    private fun assertFits(value: String) {
        val layout = mutableListOf<TextLayoutResult>()
        composeRule.onNodeWithText(value, useUnmergedTree = true).assertIsDisplayed()
            .performSemanticsAction(androidx.compose.ui.semantics.SemanticsActions.GetTextLayoutResult) { it(layout) }
        assertFalse(layout.single().hasVisualOverflow, "$value ${layout.single().size} ${layout.single().multiParagraph.width} x ${layout.single().multiParagraph.height}")
        assertEquals(1, layout.single().lineCount, value)
    }

    @Test fun largeBalanceAndPaymentStayReadableAndRetryReusesTheOrder() {
        val user = mutableStateOf(User(1, "sample", "Sample", quota = Long.MAX_VALUE))
        val requests = mutableListOf<Pair<Int, String>>()
        val visits = mutableListOf<String>()
        val handler = object : UriHandler {
            override fun openUri(uri: String) {
                visits += uri
                check(visits.size > 2)
            }
        }
        composeRule.setContent {
            CompositionLocalProvider(LocalUriHandler provides handler) {
                Agent567Theme(ThemeMode.Dark) {
                    MeScreen(user.value, null, ThemeMode.Dark, onlineDeviceCount = 0,
                        onRefreshQuota = { user.value = user.value.copy(quota = Long.MAX_VALUE) },
                        onCreatePayOrder = { amount, method, done, _ ->
                            requests += amount to method
                            user.value = user.value.copy(quota = 500000L)
                            done(PayOrderResult("https://example.invalid", urlScheme = "sample://pay"), 500000L)
                        })
                }
            }
        }
        assertFits("9223372036854775807 额度")
        composeRule.onNodeWithText(Str.mobileTopupAction).performClick()
        composeRule.onNodeWithText(Str.topupWechat).performScrollTo().performClick()
        composeRule.onNodeWithText("¥100").performScrollTo().performClick().assertIsSelected()
        assertFits("¥100")
        composeRule.onNodeWithText(Str.topupPay).performClick()
        composeRule.onNodeWithText(Str.topupOpenFailed).performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText(Str.topupPay).assertDoesNotExist()
        composeRule.onNodeWithText(Str.topupReopen).performScrollTo().performClick()
        composeRule.runOnIdle {
            assertEquals(listOf(100 to "wxpay"), requests)
            assertEquals(listOf("sample://pay", "https://example.invalid", "sample://pay"), visits)
        }
        composeRule.onNodeWithText(Str.topupPaid).performClick()
        composeRule.onNodeWithText(Str.topupSuccess).assertIsDisplayed()
        composeRule.onNodeWithText(Str.topupChooseMethod).assertDoesNotExist()
    }

    @Test fun invalidCustomAmountBlocksPaymentAndUnavailableChannelOffersRedemption() {
        var submitted = 0
        var redeemed = ""
        var refreshed = false
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                TopupDialog(null, {}, { key, done -> redeemed = key; done(true, "兑换成功") },
                    { amount, _, _, fail -> submitted = amount; fail("支付通道未开放") }, { refreshed = true })
            }
        }
        val field = composeRule.onNode(hasSetTextAction())
        field.performScrollTo().performTextReplacement("2147483648")
        composeRule.onNodeWithText(Str.topupPay).assertIsNotEnabled()
        composeRule.onNodeWithText(Str.topupInvalidAmount).performScrollTo().assertIsDisplayed()
        field.performTextReplacement("37")
        composeRule.onNodeWithText(Str.topupPay).assertIsDisplayed().performClick()
        composeRule.onNodeWithText(Str.topupUseCode).performScrollTo().performClick()
        composeRule.onNode(hasSetTextAction()).performTextInput("  sample  ")
        composeRule.onNodeWithText(Str.topupRedeemAction).assertIsDisplayed().performClick()
        composeRule.onNodeWithText("兑换成功").assertIsDisplayed()
        composeRule.runOnIdle {
            assertEquals(37, submitted)
            assertEquals("sample", redeemed)
            assertEquals(true, refreshed)
        }
    }

    @Test fun profileCanStartTopupAndSwitchingAccountsClosesIt() {
        val current = mutableStateOf(User(1, "sample", "Sample", email = "long-address-for-layout@example.invalid", quota = -125_000))
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                AccountScreen(current.value, {}, {}, {}, {}, { _, _ -> }, balance = { user ->
                    AccountBalance(user, {}, false, { _, _ -> }, { _, _, _, _ -> }, showRefresh = false)
                })
            }
        }
        composeRule.onNodeWithText("-125000 额度").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText(Str.mobileTopupAction).performScrollTo().performClick()
        composeRule.onNodeWithText(Str.topupPay).assertIsDisplayed()
        composeRule.runOnIdle { current.value = User(2, "second", "Second") }
        composeRule.onNodeWithText(Str.topupTitle).assertDoesNotExist()
        composeRule.onNodeWithText("0 额度").performScrollTo().assertIsDisplayed()
    }

    @Test fun billingRecordsSeparateOrderAmountQuantityQuotaAndTokenCounts() {
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    OrderCard(TopUpRecord(7, "ORDER-1", "alipay", created = 1, amount = 60,
                        money = JsonPrimitive("1234567890123.75"), status = "pending"), false)
                    UsageCard(UsageRecord(7, created = 1, input = 85, output = 31, quota = 120,
                        details = UsageDetails(source = "subscription", consumed = 49, cached = 12)), false, rate = null)
                }
            }
        }
        assertFits("1234567890123.75")
        composeRule.onNodeWithText("记录额度 · 120").assertDoesNotExist()
        composeRule.onNodeWithText("查看详情").performScrollTo().performClick()
        listOf("待支付", "充值数量 · 60", "输入 Token · 85", "输出 Token · 31", "缓存 Token · 12", "订阅消耗 · 49 额度", "记录额度 · 120").forEach {
            composeRule.onNodeWithText(it).performScrollTo().assertIsDisplayed()
        }
        composeRule.onNodeWithText("用户 ID 7").assertDoesNotExist()
    }
}
