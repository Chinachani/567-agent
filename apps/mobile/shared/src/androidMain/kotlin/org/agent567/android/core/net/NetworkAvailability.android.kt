package org.agent567.android.core.net

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.agent567.android.diagnostics.MobileDiagnostics

object AndroidNetworkAvailability {
    private val state = MutableStateFlow(NetworkAvailability.Unknown)
    private var callback: ConnectivityManager.NetworkCallback? = null
    private var defaultNetwork: Network? = null

    @Synchronized
    fun initialize(context: Context) {
        if (callback != null) return
        val manager = context.applicationContext.getSystemService(ConnectivityManager::class.java) ?: return
        val observer = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                synchronized(AndroidNetworkAvailability) {
                    update(network)
                }
            }

            override fun onLost(network: Network) {
                synchronized(AndroidNetworkAvailability) {
                    // A replaced network can report onLost after its replacement
                    // reports onAvailable. Do not mark the new network offline.
                    if (defaultNetwork == network) {
                        update(null)
                    }
                }
            }

            override fun onBlockedStatusChanged(network: Network, blocked: Boolean) {
                synchronized(AndroidNetworkAvailability) {
                    if (network == defaultNetwork) {
                        MobileDiagnostics.record("INFO", "default network blocked for app=$blocked")
                    }
                }
            }
        }
        try {
            manager.registerDefaultNetworkCallback(observer)
            callback = observer
            update(manager.activeNetwork)
        } catch (_: SecurityException) {
            state.value = NetworkAvailability.Unknown
        }
    }

    // A cached process may have missed the callback for the replacement network.
    @Synchronized
    fun refresh(context: Context) {
        if (callback == null) return initialize(context)
        val manager = context.applicationContext.getSystemService(ConnectivityManager::class.java) ?: return
        try {
            update(manager.activeNetwork)
        } catch (_: SecurityException) {
            state.value = NetworkAvailability.Unknown
        }
    }

    private fun update(network: Network?) {
        val available = if (network == null) NetworkAvailability.Unavailable else NetworkAvailability.Available
        if (defaultNetwork != network || state.value != available) {
            MobileDiagnostics.record("INFO", "default network changed: $available")
        }
        defaultNetwork = network
        state.value = available
    }

    fun observe(): StateFlow<NetworkAvailability> = state.asStateFlow()
}

actual fun platformNetworkAvailability(): StateFlow<NetworkAvailability> = AndroidNetworkAvailability.observe()
