package org.agent567.android.core

import org.agent567.android.core.api.Agent567Api
import org.agent567.android.core.model.SubscriptionStatus
import org.agent567.android.core.model.User

data class PayOrderResult(
    val payUrl: String,
    val codeUrl: String? = null,
    val urlScheme: String? = null,
)

class SubscriptionRepository internal constructor(
    private val api: Agent567Api,
) {
    internal val billingSession get() = api.billingSession

    internal fun billing(user: User) = api.billing(user)

    suspend fun me(): SubscriptionStatus = api.subscriptionMe()

    internal fun forUser(user: User): SubscriptionStatus = api.subscriptionFor(user)

    suspend fun topupWithKey(key: String): String = api.topupWithKey(key)

    suspend fun createPayOrder(amount: Int, paymentMethod: String): PayOrderResult = api.createPayOrder(amount, paymentMethod)
}
