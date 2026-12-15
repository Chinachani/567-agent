package org.agent567.android.core.net

import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsChannel
import io.ktor.utils.io.readAvailable

internal suspend fun HttpResponse.readBounded(limit: Int): String {
    val channel = bodyAsChannel()
    val bytes = ByteArray(limit + 1)
    var length = 0
    while (length <= limit) {
        val count = channel.readAvailable(bytes, length, bytes.size - length)
        if (count < 0) break
        length += count
    }
    check(length <= limit)
    return bytes.decodeToString(0, length, throwOnInvalidSequence = true)
}
