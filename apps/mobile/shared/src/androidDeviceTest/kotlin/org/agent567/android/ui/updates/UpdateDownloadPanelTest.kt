package org.agent567.android.ui.updates

import androidx.activity.ComponentActivity
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.flow.MutableStateFlow
import org.agent567.android.app.ThemeMode
import org.agent567.android.core.api.AppUpdateCheckResult
import org.agent567.android.ui.i18n.Str
import org.agent567.android.ui.theme.Agent567Theme
import org.agent567.android.ui.me.AboutScreen
import org.junit.Rule
import org.junit.runner.RunWith
import kotlin.test.*

@RunWith(AndroidJUnit4::class)
class UpdateDownloadPanelTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    private val update = AppUpdateCheckResult(
        true, "v9.0.0", "v1.0.0", "新版说明",
        "https://github.com/Chinachani/567-agent/releases/download/v9.0.0/567-agent-9.0.0.apk",
        apkName = "567-agent-9.0.0.apk", apkSize = 4096, apkSha256 = "a".repeat(64),
    )

    @Test fun productionPromptStartsTheInAppDownloadInOneClick() {
        var requested: AppUpdateCheckResult? = null
        rule.setContent { Agent567Theme(ThemeMode.Light) {
            AppUpdateDialog(update, onDownload = { requested = it }, onRecheck = { error("Already verified") }, onDismiss = {}, canInstall = true)
        } }
        rule.onNodeWithText(Str.updateRecheck).assertDoesNotExist()
        rule.onNodeWithText(Str.githubDownloadPackage).performClick()
        rule.runOnIdle { assertEquals(update, requested) }
    }

    @Test fun reopeningAboutWithOnlyAVersionRefreshesTheAssetAndOffersSaveOnlyOnTestBuilds() {
        val cached = update.copy(apkUrl = null, apkName = null, apkSize = null, apkSha256 = null, releaseNotes = "")
        var checks = 0
        var saved = false
        val downloads = object : UpdateDownloadActions {
            override val state = MutableStateFlow(UpdateDownloadState())
            override fun start(update: AppUpdateCheckResult) {
                assertEquals(this@UpdateDownloadPanelTest.update, update)
                state.value = UpdateDownloadState(UpdateDownloadPhase.Ready, update.latestVersion, 4096, 4096, saveOnly = true)
            }
            override fun pause() = error("Unexpected pause")
            override fun resume() = error("Unexpected resume")
            override fun install() = error("Unexpected installation")
            override fun save() { saved = true }
        }
        rule.setContent { Agent567Theme(ThemeMode.Light) {
            AboutScreen(onBack = {}, knownUpdate = cached, updateDownloads = downloads, onCheckUpdate = { callback ->
                checks++
                callback(update)
            })
        } }
        rule.onNodeWithText(Str.updateRecheck).assertDoesNotExist()
        rule.onNodeWithText(Str.updateReleaseSaveHint).assertIsDisplayed()
        rule.onNodeWithText(Str.updateDownloadRelease).performClick()
        rule.onNodeWithText(Str.updateDownloadInstall).assertDoesNotExist()
        rule.onNodeWithText(Str.updateSaveApk).performScrollTo().performClick()
        rule.runOnIdle { assertEquals(1, checks); assertTrue(saved) }
    }

    @Test fun userPausesResumesThenChoosesInstallationFromTheProgressPanel() {
        val state = mutableStateOf(UpdateDownloadState(UpdateDownloadPhase.Downloading, "v9.0.0", 1024, 4096))
        val actions = mutableListOf<String>()
        rule.setContent { Agent567Theme(ThemeMode.Light) {
            UpdateDownloadPanel(state.value,
                onPause = { actions += "pause"; state.value = state.value.copy(phase = UpdateDownloadPhase.Paused) },
                onResume = { actions += "resume"; state.value = state.value.copy(phase = UpdateDownloadPhase.Downloading) },
                onInstall = { actions += "install" })
        } }
        rule.onNodeWithText(Str.updateDownloadProgress(1024, 4096)).assertIsDisplayed()
        rule.onNodeWithText(Str.updateDownloadPause).performClick()
        rule.onNodeWithText(Str.updateDownloadPaused).assertIsDisplayed()
        rule.onNodeWithText(Str.updateDownloadResume).performClick()
        rule.onNodeWithText(Str.updateDownloadPause).assertIsDisplayed()
        rule.runOnIdle { state.value = state.value.copy(phase = UpdateDownloadPhase.Ready, downloadedBytes = 4096) }
        rule.onNodeWithText(Str.updateDownloadInstall).performClick()
        rule.runOnIdle { assertEquals(listOf("pause", "resume", "install"), actions) }
    }

    @Test fun aboutProgressExpandsUnderTheVersionRowAndAboveTheDownloadSource() {
        val previous = AndroidUpdateDownloadStore.state.value
        val state = UpdateDownloadState(UpdateDownloadPhase.Downloading, "v9.0.0", 1024, 4096, bytesPerSecond = 2048)
        try {
            rule.setContent { Agent567Theme(ThemeMode.Light) { AboutScreen(onBack = {}) } }
            rule.runOnIdle { AndroidUpdateDownloadStore.update(state) }
            val progress = rule.onNodeWithText(Str.updateDownloadProgress(1024, 4096))
            progress.performScrollTo().assertIsDisplayed()
            val checkBounds = rule.onNodeWithText(Str.updateCheck).getUnclippedBoundsInRoot()
            val progressBounds = progress.getUnclippedBoundsInRoot()
            val sourceBounds = rule.onNodeWithText(Str.githubDownloadSource).getUnclippedBoundsInRoot()
            assertTrue(checkBounds.bottom <= progressBounds.top)
            assertTrue(progressBounds.bottom <= sourceBounds.top)
            rule.onNodeWithText(Str.updateDownloadPause).performScrollTo().assertIsDisplayed()
            rule.onNodeWithText("2.0 KB/s").assertIsDisplayed()
            for (text in listOf(Str.updateDownloadProgress(1024, 4096), "2.0 KB/s")) {
                rule.onNodeWithText(text).performSemanticsAction(androidx.compose.ui.semantics.SemanticsActions.GetTextLayoutResult) { getLayout ->
                    val results = mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
                    assertTrue(getLayout(results))
                    assertEquals("tnum", results.single().layoutInput.style.fontFeatureSettings)
                }
            }
        } finally {
            rule.runOnIdle { AndroidUpdateDownloadStore.update(previous) }
        }
    }
}
