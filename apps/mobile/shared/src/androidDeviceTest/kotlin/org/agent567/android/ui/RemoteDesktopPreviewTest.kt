package org.agent567.android.ui

import android.content.pm.ActivityInfo
import android.content.res.Configuration
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.agent567.android.app.ThemeMode
import org.agent567.android.domain.remote.RemoteScreenStage
import org.agent567.android.domain.remote.RemoteStreamStats
import org.agent567.android.domain.remote.RemoteVideoPreference
import org.agent567.android.ui.i18n.Str
import org.agent567.android.ui.remote.RemoteConnectionPanel
import org.agent567.android.ui.remote.RemoteDesktopPreview
import org.agent567.android.ui.remote.RemotePreviewPhase
import org.agent567.android.ui.theme.Agent567Theme
import org.junit.Rule
import org.junit.runner.RunWith
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

@RunWith(AndroidJUnit4::class)
class RemoteDesktopPreviewTest {
    @get:Rule val composeRule = createAndroidComposeRule<ComponentActivity>()

    @Test fun landscapeShowsQualityAndNetworkMeasurementsTogetherWithLargeText() {
        val original = composeRule.activity.requestedOrientation
        try {
            composeRule.runOnUiThread { composeRule.activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE }
            composeRule.waitUntil(8000) {
                composeRule.activity.resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
            }
            composeRule.setContent {
                CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, 1.5f)) {
                    Agent567Theme(ThemeMode.Dark) {
                        RemoteConnectionPanel(
                            RemoteScreenStage.Receiving,
                            RemoteStreamStats(RemoteStreamStats.Route.Lan, 23.0, 50.0, 1920, 1080),
                            true, RemoteVideoPreference.Auto, true, { true }, {}, {},
                        )
                    }
                }
            }
            composeRule.onNodeWithText(Str.remoteVideoClear).assertIsDisplayed()
            composeRule.onNodeWithText("1920 × 1080").assertIsDisplayed()
            composeRule.onNodeWithContentDescription(Str.close).assertIsDisplayed()
        } finally {
            composeRule.runOnUiThread { composeRule.activity.requestedOrientation = original }
        }
    }

    @Test fun connectionPanelKeepsQualityAndStatusAccessibleAndExpandsDiagnosticsOnDemand() {
        var supported by mutableStateOf(false)
        var preference by mutableStateOf(RemoteVideoPreference.Auto)
        val actions = mutableListOf<String>()
        composeRule.setContent {
            Agent567Theme(ThemeMode.Dark) {
                RemoteConnectionPanel(
                    stage = RemoteScreenStage.Receiving,
                    stats = RemoteStreamStats(roundTripMs = 23.0, decodeMs = 4.0),
                    inputEnabled = false,
                    preference = preference,
                    preferenceSupported = supported,
                    onPreference = { preference = it; actions += it.wire; true },
                    onReconnect = { actions += "retry" },
                    onDismiss = { actions += "close" },
                )
            }
        }
        composeRule.onNodeWithText(Str.viewOnly).assertExists()
        composeRule.onNodeWithText("23 ms").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText(Str.remoteDecode).assertDoesNotExist()
        val smooth = composeRule.onNodeWithText(Str.remoteVideoSmooth)
        smooth.assertIsNotEnabled()
        composeRule.runOnIdle { supported = true }
        smooth.performScrollTo().assertIsEnabled().performClick()
        smooth.assertIsSelected()
        composeRule.onNodeWithText(Str.remoteVideoSent).assertExists()
        composeRule.onNodeWithText(Str.remoteConnectionDetails).performScrollTo().performClick()
        composeRule.onNodeWithText("4 ms").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText(Str.remoteCopyDiagnostics).performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText(Str.remoteReconnect).performClick()
        composeRule.runOnIdle { assertEquals(listOf("smooth", "close", "retry"), actions) }
    }

    @Test fun smallPreviewOffersRecoveryAtLargeTextSizeAndFullscreenOnlyAfterReady() {
        var phase by mutableStateOf(RemotePreviewPhase.Waiting)
        var closed = false
        var fullscreen = false
        var diagnostics = false
        composeRule.setContent {
            val density = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(density.density, 1.5f)) {
                Agent567Theme(ThemeMode.Dark) {
                    Box(Modifier.width(280.dp)) {
                        RemoteDesktopPreview(
                            phase, if (phase == RemotePreviewPhase.Failed) Str.remoteCaptureRevoked else null,
                            onRetry = { phase = RemotePreviewPhase.Waiting }, onClose = { closed = true },
                            onFullscreen = { fullscreen = true },
                            latency = if (phase == RemotePreviewPhase.Ready) "15 ms" else null,
                            onDiagnostics = { diagnostics = true },
                        ) { }
                    }
                }
            }
        }
        composeRule.onNodeWithText(Str.remoteCaptureWaiting).assertIsDisplayed()
        composeRule.onNodeWithText(Str.connectionStatus).assertIsDisplayed()
        composeRule.onNodeWithText(Str.remoteDesktopFullscreen).assertDoesNotExist()
        composeRule.runOnIdle { phase = RemotePreviewPhase.Failed }
        composeRule.onNodeWithText(Str.remoteCaptureRevoked).assertIsDisplayed()
        composeRule.onNodeWithText(Str.remoteReconnect).assertIsDisplayed().assertHeightIsAtLeast(48.dp).performClick()
        composeRule.onNodeWithText(Str.remoteCaptureWaiting).assertIsDisplayed()
        composeRule.runOnIdle { phase = RemotePreviewPhase.Ready }
        composeRule.onNodeWithText("15 ms").assertIsDisplayed().performClick()
        composeRule.runOnIdle { assertTrue(diagnostics) }
        composeRule.onNodeWithText(Str.remoteDesktopFullscreen).assertIsDisplayed().performClick()
        composeRule.runOnIdle { assertTrue(fullscreen); phase = RemotePreviewPhase.Failed }
        composeRule.onNodeWithText(Str.remoteClosePreview).assertIsDisplayed().assertHeightIsAtLeast(48.dp).performClick()
        composeRule.runOnIdle { assertTrue(closed) }
    }
}
