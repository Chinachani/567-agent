package org.agent567.android.domain.remote

import java.net.URI
import kotlinx.serialization.Serializable

@Serializable
data class PairingInvite(
    val relayBaseUrl: String,
    val pairingId: String,
    val bootstrapSecret: String? = null,
    val lanBaseUrl: String? = null,
    val lanCertificateFingerprint: String? = null,
) {
    internal val cloudRelayUrl: String? get() = relayBaseUrl.takeUnless { it == lanBaseUrl }
}

fun parsePairingInvite(value: String): PairingInvite? {
    val match = Regex("^(?:vetta|agent567)://pair\\?(.+)$").matchEntire(value.trim()) ?: return null
    val values = mutableMapOf<String, String>()
    try {
        for (parameter in match.groupValues[1].split('&')) {
            val separator = parameter.indexOf('=')
            if (separator <= 0) return null
            val key = decode(parameter.substring(0, separator))
            if (values.put(key, decode(parameter.substring(separator + 1))) != null) return null
        }
    } catch (_: IllegalArgumentException) {
        return null
    }
    val relay = values["relay"]?.let { normalizePairingBaseUrl(it) ?: return null }
    val lan = values["lan"]?.let(::normalizePairingBaseUrl)
    val lanFingerprint = values["lanFingerprint"]?.lowercase()?.takeIf { it.matches(Regex("[a-f0-9]{64}")) }
    val pairingId = values["pairingId"] ?: return null
    val bootstrap = values["bootstrap"]
    val pinnedLan = lan?.takeIf { lanFingerprint != null }
    val effectiveRelay = pinnedLan ?: relay ?: return null
    if (!pairingId.matches(Regex("[A-Za-z0-9_-]{24,128}"))) return null
    if (bootstrap != null && !bootstrap.matches(Regex("[A-Za-z0-9_-]{32,256}"))) return null
    return PairingInvite(
        relayBaseUrl = relay ?: effectiveRelay,
        pairingId = pairingId,
        bootstrapSecret = bootstrap,
        lanBaseUrl = pinnedLan,
        lanCertificateFingerprint = lanFingerprint,
    )
}

fun buildMobileBootstrapTarget(invite: PairingInvite, resumeSecret: String): String {
    val socketBase = invite.relayBaseUrl.replaceFirst("https://", "wss://")
    val pin = invite.lanCertificateFingerprint?.let { "&fingerprint=$it" }.orEmpty()
    return "$socketBase/v1/relay/${invite.pairingId}/mobile#pairing=${encode(requireNotNull(invite.bootstrapSecret))}&resume=${encode(resumeSecret)}$pin"
}

fun buildMobileResumeTarget(invite: PairingInvite, resumeSecret: String): String {
    val socketBase = invite.relayBaseUrl.replaceFirst("https://", "wss://")
    val pin = invite.lanCertificateFingerprint?.let { "&fingerprint=$it" }.orEmpty()
    return "$socketBase/v1/relay/${invite.pairingId}/mobile#pairing=${encode(resumeSecret)}$pin"
}

private fun encode(value: String): String = java.net.URLEncoder.encode(value, "UTF-8")
private fun decode(value: String): String = java.net.URLDecoder.decode(value, "UTF-8")

internal fun normalizePairingBaseUrl(value: String): String? = runCatching {
    val uri = URI(value.trimEnd('/'))
    if (uri.scheme != "https" || uri.host.isNullOrBlank() || uri.rawUserInfo != null || uri.rawQuery != null || uri.rawFragment != null) {
        return null
    }
    uri.normalize().toASCIIString().trimEnd('/')
}.getOrNull()
