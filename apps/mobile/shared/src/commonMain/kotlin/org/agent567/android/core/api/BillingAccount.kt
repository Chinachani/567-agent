package org.agent567.android.core.api

import io.ktor.client.statement.HttpResponse
import io.ktor.http.HttpMethod
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.Transient
import kotlinx.serialization.json.*
import org.agent567.android.core.error.Agent567Exception
import org.agent567.android.core.model.User
import org.agent567.android.core.net.Agent567Json
import org.agent567.android.core.net.parseEnvelope

internal enum class BillingPreference(val wire: String) {
    SubscriptionFirst("subscription_first"), WalletFirst("wallet_first"),
    SubscriptionOnly("subscription_only"), WalletOnly("wallet_only");

    companion object {
        fun parse(value: String) = entries.firstOrNull { it.wire == value }
    }
}

@Serializable
internal data class BillingPage<T>(
    val page: Int,
    @SerialName("page_size") val size: Int,
    val total: Long,
    val items: List<T> = emptyList(),
) {
    val hasNext get() = items.isNotEmpty() && page.toLong() * size < total
}

@Serializable
internal data class UsageRecord(
    @SerialName("user_id") val userId: Long,
    val username: String = "",
    @SerialName("created_at") val created: Long,
    @SerialName("model_name") val model: String = "",
    @SerialName("token_name") val token: String = "",
    @SerialName("prompt_tokens") val input: Long = 0,
    @SerialName("completion_tokens") val output: Long = 0,
    @SerialName("is_stream") val stream: Boolean? = null,
    @SerialName("use_time") val seconds: Long? = null,
    @SerialName("request_id") val requestId: String = "",
    @SerialName("upstream_request_id") val upstreamId: String = "",
    val group: String = "",
    val quota: Long,
    @Transient val details: UsageDetails = UsageDetails(),
)

internal data class UsageDetails(
    val source: String? = null,
    val title: String? = null,
    val consumed: Long? = null,
    val cached: Long? = null,
    val firstMs: Long? = null,
)

// Decode the two site formats at the wire boundary. Only typed billing fields leave it.
private fun decodeUsage(item: JsonObject): UsageRecord {
    val record = Agent567Json.decodeFromJsonElement<UsageRecord>(item)
    val metadata = when (val raw = item["other"]) {
        is JsonObject -> raw
        is JsonPrimitive -> runCatching { Agent567Json.parseToJsonElement(raw.content) as? JsonObject }.getOrNull()
        else -> null
    } ?: return record
    fun field(name: String) = (metadata[name] as? JsonPrimitive)?.contentOrNull
    val source = field("billing_source")?.takeIf { it == "subscription" || it == "wallet" }
    val details = UsageDetails(
        source = source,
        title = field("subscription_plan_title")?.takeIf { source == "subscription" },
        consumed = field("subscription_consumed")?.toLongOrNull()?.takeIf { source == "subscription" },
        cached = field("cache_tokens")?.toLongOrNull()?.takeIf { it >= 0 },
        firstMs = field("frt")?.toDoubleOrNull()?.takeIf { it.isFinite() && it >= 0 }?.toLong(),
    )
    return record.copy(details = details)
}

@Serializable
internal data class TopUpRecord(
    @SerialName("user_id") val userId: Long,
    @SerialName("trade_no") val number: String,
    @SerialName("payment_method") val method: String,
    @SerialName("payment_provider") val provider: String = "",
    @SerialName("create_time") val created: Long,
    @SerialName("complete_time") val completed: Long = 0,
    val amount: Long,
    val money: JsonPrimitive,
    val status: String,
)

@Serializable
internal data class SubscriptionEntry(val subscription: SiteSubscription)

@Serializable
internal data class SiteSubscription(
    val id: Long,
    @SerialName("user_id") val userId: Long,
    @SerialName("plan_id") val planId: Long,
    @SerialName("amount_total") val total: Long,
    @SerialName("amount_used") val used: Long,
    @SerialName("start_time") val start: Long,
    @SerialName("end_time") val end: Long,
    @SerialName("next_reset_time") val reset: Long = 0,
    @SerialName("allow_wallet_overflow") val overflow: Boolean? = null,
    val status: String,
)

@Serializable
internal data class PlanEntry(val plan: SitePlan)

@Serializable
internal data class SitePlan(
    val id: Long,
    val title: String,
    val subtitle: String = "",
    @SerialName("price_amount") val price: JsonPrimitive,
    val currency: String,
    @SerialName("total_amount") val total: Long,
    @SerialName("duration_unit") val unit: String,
    @SerialName("duration_value") val duration: Long,
    @SerialName("custom_seconds") val customSeconds: Long = 0,
    @SerialName("allow_balance_pay") val balance: Boolean? = null,
    @SerialName("allow_wallet_overflow") val overflow: Boolean? = null,
    @SerialName("quota_reset_period") val reset: String = "never",
    @SerialName("quota_reset_custom_seconds") val resetSeconds: Long = 0,
    @SerialName("max_purchase_per_user") val limit: Int = 0,
    @SerialName("upgrade_group") val group: String = "",
    val enabled: Boolean,
) {
    val canPurchase get() = enabled && id > 0 && balance != false && currency.isNotBlank() &&
        price.doubleOrNull?.let { it.isFinite() && it >= 0 } == true
}

@Serializable
internal data class MySubscriptions(
    @SerialName("billing_preference") val preference: String,
    val subscriptions: List<SubscriptionEntry> = emptyList(),
    @SerialName("all_subscriptions") val history: List<SubscriptionEntry>? = null,
) {
    val records get() = (subscriptions + history.orEmpty()).map { it.subscription }.distinctBy { it.id }
}

internal enum class UsageFilter(val parameter: String) {
    Model("model_name"), Request("request_id"), Upstream("upstream_request_id"),
    Token("token_name"), Group("group"), Username("username"),
}

internal class BillingAccount(
    val user: User,
    private val checkOwner: () -> Unit,
    val initialRate: BillingRate?,
    val rate: suspend () -> BillingRate?,
    private val send: suspend (String, Map<String, String>, HttpMethod, JsonObject?, Boolean) -> HttpResponse,
) {
    private val verifiedAdmin = MutableStateFlow(false)
    val admin = verifiedAdmin.asStateFlow()

    suspend fun verifyAdmin(): Boolean {
        if (!user.isAdmin) return false
        try {
            val profile = verifyProfile()
            verifiedAdmin.value = profile.isAdmin && profile.isActive
            return verifiedAdmin.value
        } catch (failure: Exception) {
            verifiedAdmin.value = false
            throw failure
        }
    }

    private suspend inline fun <reified T> request(
        path: String,
        query: Map<String, String> = emptyMap(),
        method: HttpMethod = HttpMethod.Get,
        body: JsonObject? = null,
    ): T {
        return readResponse(send(path, query, method, body, false))
    }

    private suspend inline fun <reified T> readResponse(response: HttpResponse): T {
        checkOwner()
        return try {
            response.parseEnvelope<T>().also { checkOwner() }
        } catch (failure: Agent567Exception.Api) {
            throw failure.copy(rawBody = null)
        }
    }

    private suspend inline fun <reified T> adminRead(path: String, query: Map<String, String> = emptyMap()): T {
        require(user.isAdmin)
        if (!verifyAdmin()) throw Agent567Exception.Api(403, null, "当前账号无管理权限")
        try {
            return readResponse(send(path, query, HttpMethod.Get, null, true))
        } catch (failure: Exception) {
            if (failure is Agent567Exception.Unauthorized ||
                (failure is Agent567Exception.Api && failure.httpStatus in setOf(401, 403))) verifiedAdmin.value = false
            throw failure
        }
    }

    private fun pageQuery(page: Int, filter: String, keyword: String) = buildMap {
        require(page > 0)
        put("p", page.toString())
        put("page_size", "20")
        if (keyword.isNotBlank()) put(filter, keyword.trim())
    }

    private fun verifyUsers(valid: Boolean) {
        if (!valid) throw Agent567Exception.Protocol("账户与返回的记录不匹配，请重新验证登录")
    }

    suspend fun usage(page: Int = 1, all: Boolean = false, filter: UsageFilter = UsageFilter.Model, keyword: String = ""): BillingPage<UsageRecord> {
        require(all || filter != UsageFilter.Username)
        val query = pageQuery(page, filter.parameter, keyword) + ("type" to "2")
        val result: BillingPage<JsonObject> = if (all) adminRead("/api/log/", query) else request("/api/log/self", query)
        val records = result.items.map(::decodeUsage)
        verifyUsers(all || records.all { it.userId == user.id })
        return BillingPage(result.page, result.size, result.total, records)
    }

    suspend fun orders(page: Int = 1, all: Boolean = false, keyword: String = ""): BillingPage<TopUpRecord> {
        val query = pageQuery(page, "keyword", keyword)
        val result: BillingPage<TopUpRecord> = if (all) adminRead("/api/user/topup", query) else request("/api/user/topup/self", query)
        verifyUsers(all || result.items.all { it.userId == user.id })
        return result
    }

    suspend fun mine(): MySubscriptions = request<MySubscriptions>("/api/subscription/self").also { result ->
        verifyUsers((result.subscriptions + result.history.orEmpty()).all { it.subscription.userId == user.id })
    }

    suspend fun forMember(id: Long): List<SiteSubscription> {
        require(user.isAdmin && id > 0)
        val records = adminRead<List<SubscriptionEntry>>("/api/subscription/admin/users/$id/subscriptions").map { it.subscription }
        verifyUsers(records.all { it.userId == id })
        return records
    }

    suspend fun plans() = request<List<PlanEntry>>("/api/subscription/plans").map { it.plan }.filter { it.enabled }

    suspend fun save(preference: BillingPreference): BillingPreference {
        verifyProfile()
        val data = request<JsonObject>("/api/subscription/self/preference", method = HttpMethod.Put,
            body = buildJsonObject { put("billing_preference", preference.wire) })
        return BillingPreference.parse(data["billing_preference"]?.jsonPrimitive?.content.orEmpty())
            ?: throw Agent567Exception.Protocol("站点未确认计费偏好，请刷新核对")
    }

    private suspend fun verifyProfile(): User {
        val profile = request<UserDto>("/api/user/self")
        verifyUsers(profile.id == user.id && profile.username == user.username)
        return profile.toDomain()
    }

    private val buying = Mutex()

    suspend fun purchase(plan: SitePlan) {
        require(plan.canPurchase)
        check(buying.tryLock())
        try {
            verifyProfile()
            if (plans().none { it == plan }) throw Agent567Exception.Protocol("套餐已变化，请刷新后重新确认")
            request<JsonElement?>("/api/subscription/balance/pay", method = HttpMethod.Post,
                body = buildJsonObject { put("plan_id", plan.id) })
        } finally {
            buying.unlock()
        }
    }
}
