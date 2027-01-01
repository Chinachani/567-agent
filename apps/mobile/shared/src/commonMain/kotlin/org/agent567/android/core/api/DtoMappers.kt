package org.agent567.android.core.api

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import org.agent567.android.core.model.AuthSession
import org.agent567.android.core.model.LlmModel
import org.agent567.android.core.model.ModelsCatalog
import org.agent567.android.core.model.ProviderModels
import org.agent567.android.core.model.QuotaWindow
import org.agent567.android.core.model.SubscriptionStatus
import org.agent567.android.core.model.TokenPair
import org.agent567.android.core.model.TokenUsage
import org.agent567.android.core.model.User

internal fun UserDto.toDomain(): User {
    val effectiveName = nickname.ifBlank { displayName ?: username }
    return User(
        id = id,
        username = username,
        nickname = effectiveName,
        phone = phone,
        email = email,
        avatar = avatar,
        isActive = isActive,
        createdAt = createdAt,
        quota = quota,
        role = role,
    )
}

internal fun LoginResponseDto.toSession(): AuthSession {
    val access = accessToken ?: token
    require(!access.isNullOrBlank()) { "login response missing access_token" }
    val refresh = refreshToken?.takeIf { it.isNotBlank() } ?: access
    val effectiveUser = user ?: UserDto(
        id = id,
        username = username,
        displayName = displayName,
        quota = quota,
        role = role,
    )
    return AuthSession(
        accessToken = access,
        refreshToken = refresh,
        user = effectiveUser.toDomain(),
        requiresPassword = requiresPassword,
    )
}

internal fun RefreshResponseDto.toTokenPair(): TokenPair =
    TokenPair(accessToken = accessToken, refreshToken = refreshToken)

internal fun SubscriptionStatusDto.toDomain(): SubscriptionStatus =
    SubscriptionStatus(
        active = active,
        isDefault = isDefault,
        goEnabled = goEnabled,
        tierId = tierId,
        tierName = tierName,
        badgeText = badgeText,
        badgeColor = badgeColor,
        description = description,
        expiresAt = expiresAt,
        windows = windows.map { it.toDomain() },
    )

internal fun QuotaWindowDto.toDomain(): QuotaWindow =
    QuotaWindow(
        kind = kind,
        limit = limit,
        consumed = consumed,
        resetAt = resetAt,
    )

internal fun ModelsCatalogDto.toDomain(): ModelsCatalog {
    val domain = mutableMapOf<String, ProviderModels>()
    for ((providerKey, config) in providers) {
        val models =
            config.models.map { remote ->
                LlmModel(
                    id = remote.id,
                    modelId = remote.modelId ?: remote.id,
                    name = remote.name.ifBlank { remote.id },
                    providerName = providerKey,
                    api = config.api,
                    baseUrl = config.baseUrl,
                    reasoning = remote.reasoning,
                    input = remote.input,
                    contextWindow = remote.contextWindow,
                    maxTokens = remote.maxTokens,
                    multiplier = remote.multiplier,
                    tags = remote.tags,
                    reasoningLevels = remote.reasoningLevels,
                    defaultReasoningLevel = remote.defaultReasoningLevel,
                )
            }
        domain[providerKey] =
            ProviderModels(
                name = providerKey,
                api = config.api,
                baseUrl = config.baseUrl,
                models = models,
            )
    }
    return ModelsCatalog(domain)
}

internal fun ChatUsageDto.toDomain(): TokenUsage =
    TokenUsage(
        promptTokens = promptTokens,
        completionTokens = completionTokens,
        totalTokens = totalTokens,
        cachedTokens = reportedCacheRead(promptTokens, promptDetails, cachedTokens, promptCacheHits),
    )

internal fun reportedCacheRead(
    inputTokens: Int?,
    details: JsonElement?,
    cached: JsonElement?,
    hits: JsonElement?,
): Int? {
    if (inputTokens == null) return null
    val detail = (details as? JsonObject)?.get("cached_tokens")
    val reported = detail.takeUnless { it == JsonNull } ?: cached.takeUnless { it == JsonNull } ?: hits
    return (reported as? JsonPrimitive)?.intOrNull?.takeIf { it in 0..inputTokens }
}
