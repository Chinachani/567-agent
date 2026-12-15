package org.agent567.android.domain.ability

import kotlinx.serialization.json.JsonObject

internal const val SEQUENTIAL_ID = "mcp:sequential-thinking"
internal const val SEQUENTIAL_VERSION = "2.2.1"
internal const val SEQUENTIAL_DIGEST = "dcf958385dca3b6d228bff8c151d822de41f7882b15cf2d6aab0995786eefd42"
internal const val SEQUENTIAL_PACKAGE = "@modelcontextprotocol/server-sequential-thinking@$SEQUENTIAL_VERSION"
internal const val SEQUENTIAL_TOOL = "sequentialthinking"

internal class SequentialFailure(val reason: String) : Exception(reason)
internal data class SequentialInstallation(val tools: List<JsonObject>, val publicKey: String)

internal interface SequentialThinking {
    suspend fun install(allowed: () -> Boolean): SequentialInstallation
    suspend fun call(publicKey: String, arguments: JsonObject, allowed: () -> Boolean): String
}

internal expect fun platformSequentialThinking(): SequentialThinking
