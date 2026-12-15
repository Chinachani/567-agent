package org.agent567.android.domain.remote

import kotlinx.serialization.Serializable
import org.agent567.android.domain.device.DesktopDevice

@Serializable
enum class PairingRoute { Lan, Relay }

data class PairedDesktopTarget(
    val route: PairingRoute,
    val resume: String,
    val bootstrap: String? = null,
)

internal data class PairingConnectionAttempt(val target: String, val route: PairingRoute)

internal fun pairingConnectionAttempts(
    targets: List<PairedDesktopTarget>,
    resumeFirst: Boolean,
): List<PairingConnectionAttempt> = buildList {
    if (resumeFirst) targets.forEach { add(PairingConnectionAttempt(it.resume, it.route)) }
    targets.forEach { target -> target.bootstrap?.let { add(PairingConnectionAttempt(it, target.route)) } }
}

/** Only the protected preference store may persist this record. */
@Serializable
internal class PairedDesktopCredentials(
    val invite: PairingInvite,
    val resumeSecret: String,
    val mobileDeviceId: String,
    val bootstrapRoutes: Set<PairingRoute> = emptySet(),
    val deviceId: String? = null,
    val deviceName: String? = null,
    val osLabel: String? = null,
) {
    fun targets(): List<PairedDesktopTarget> = buildList {
        fun addRoute(route: PairingRoute, endpoint: PairingInvite) {
            add(PairedDesktopTarget(
                route,
                buildMobileResumeTarget(endpoint, resumeSecret),
                if (route in bootstrapRoutes && endpoint.bootstrapSecret != null) buildMobileBootstrapTarget(endpoint, resumeSecret) else null,
            ))
        }
        invite.lanBaseUrl?.takeIf { invite.lanCertificateFingerprint != null }?.let {
            addRoute(PairingRoute.Lan, invite.copy(relayBaseUrl = it))
        }
        invite.cloudRelayUrl?.let {
            addRoute(PairingRoute.Relay, invite.copy(relayBaseUrl = it, lanCertificateFingerprint = null))
        }
    }

    fun authenticated(route: PairingRoute, device: DesktopDevice? = null): PairedDesktopCredentials {
        val remainingRoutes = bootstrapRoutes - route
        return PairedDesktopCredentials(
            invite.copy(bootstrapSecret = invite.bootstrapSecret.takeIf { remainingRoutes.isNotEmpty() }),
            resumeSecret, mobileDeviceId, remainingRoutes,
            device?.id ?: deviceId, device?.name ?: deviceName, device?.osLabel ?: osLabel,
        )
    }

    fun refreshAddresses(scanned: PairingInvite): PairedDesktopCredentials? {
        if (scanned.pairingId != invite.pairingId || scanned.cloudRelayUrl != invite.cloudRelayUrl) return null
        if (scanned.lanCertificateFingerprint != null && scanned.lanCertificateFingerprint != invite.lanCertificateFingerprint) return null
        val updated = if (scanned.lanBaseUrl == null) invite else invite.copy(
            relayBaseUrl = scanned.relayBaseUrl,
            lanBaseUrl = scanned.lanBaseUrl,
        )
        return PairedDesktopCredentials(updated, resumeSecret, mobileDeviceId, bootstrapRoutes, deviceId, deviceName, osLabel)
    }

    companion object {
        fun enroll(invite: PairingInvite): PairedDesktopCredentials {
            requireNotNull(invite.bootstrapSecret)
            val routes = buildSet {
                if (invite.lanBaseUrl != null) add(PairingRoute.Lan)
                if (invite.cloudRelayUrl != null) add(PairingRoute.Relay)
            }
            return PairedDesktopCredentials(invite, createSecureRemoteResumeSecret(), "mobile-${createSecureRemoteResumeSecret()}", routes)
        }

        fun fromLegacy(invite: PairingInvite, secret: String): PairedDesktopCredentials {
            val preferred = if (invite.lanBaseUrl != null && invite.lanCertificateFingerprint != null) {
                invite.copy(relayBaseUrl = invite.lanBaseUrl)
            } else invite.copy(lanCertificateFingerprint = null)
            // Preserve the ID that legacy cold starts sent for this pairing.
            val previousId = "mobile-${buildMobileResumeTarget(preferred, secret).hashCode().toUInt().toString(16)}"
            return PairedDesktopCredentials(invite, secret, previousId)
        }
    }
}
