package org.agent567.android.domain.conversation

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.agent567.android.domain.remote.connection.KtorWebSocketRemoteTransport
import org.junit.Test
import org.junit.runner.RunWith
import org.agent567.android.core.model.ChatMessage
import org.agent567.android.core.model.ChatRole
import org.agent567.android.core.model.ChatStreamEvent
import kotlin.test.assertEquals

/**
 * Runs only when the host fake relay and Desktop Connector harness are started.
 * test-device.mjs forwards a device loopback port via adb reverse. Keep the
 * emulator host alias for manually started fixtures.
 */
@RunWith(AndroidJUnit4::class)
class RelayDesktopConnectorE2ETest {
    @Test
    fun streamsThroughHostDesktopConnector() =
        runBlocking {
            val port = InstrumentationRegistry.getArguments().getString("agent567RelayPort")
            val relay = if (port == null) "10.0.2.2:8787" else {
                val number = port.toInt()
                require(number in 1..65535)
                "127.0.0.1:$number"
            }
            val endpoint = "$relay/relay/mobile-desktop-e2e/mobile"
            val sessionScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
            val gateway = RelayRemoteConversationGateway(scope = sessionScope, transportFactory = { target ->
                assertEquals("wss://$endpoint", target)
                KtorWebSocketRemoteTransport("ws://$endpoint", sessionScope)
            })
            try {
                withTimeout(20_000) {
                    gateway.connect("wss://$endpoint")
                    val events = mutableListOf<ChatStreamEvent>()
                    gateway.stream(
                        localSessionId = "emulator-session",
                        deviceId = "desktop-harness",
                        remoteSessionId = null,
                        messages = listOf(ChatMessage(ChatRole.User, "emulator hello")),
                    ).collect { events += it }
                    assertEquals(listOf("desktop:emulator hello"), events.filterIsInstance<ChatStreamEvent.Delta>().map { it.text })
                    val submitted = events.filterIsInstance<ChatStreamEvent.State>().single { it.detailCode == "remote_session_id" }
                    assertEquals("desktop-e2e-session", submitted.detail)
                    assertEquals(ChatStreamEvent.Done, events.last())
                }
            } finally {
                try {
                    withTimeout(5_000) { gateway.disconnect("desktop-harness") }
                } finally {
                    sessionScope.cancel()
                }
            }
        }
}
