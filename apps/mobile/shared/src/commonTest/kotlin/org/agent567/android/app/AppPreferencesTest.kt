package org.agent567.android.app

import com.russhwolf.settings.MapSettings
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class AppPreferencesTest {
    @Test
    fun oldDollarSnapshotsRecoverSignedQuotaAndAreReplacedByExactUnits() {
        val settings = MapSettings()
        val old = "agent567.prefs.auth_quota_usd"
        val preferences = AppPreferences(settings)
        settings.putString(old, "-2.0E-6")
        assertEquals(-1L, preferences.authQuota)
        settings.putString(old, "1E+99999999")
        assertEquals(0L, preferences.authQuota)
        preferences.authQuota = Long.MAX_VALUE
        assertEquals(null, settings.getStringOrNull(old))
        assertEquals(Long.MAX_VALUE, AppPreferences(settings).authQuota)
        preferences.clearAuthSnapshot()
        assertEquals(0L, preferences.authQuota)
    }

    @Test
    fun toolRoundLimitIsOptInAndSurvivesRestart() {
        val settings = MapSettings()
        val preferences = AppPreferences(settings)
        assertEquals(null, preferences.toolRoundLimit.value)
        preferences.setToolRoundLimit(17)
        assertFailsWith<IllegalArgumentException> { preferences.setToolRoundLimit(0) }
        assertFailsWith<IllegalArgumentException> { preferences.setToolRoundLimit(-1) }
        val restored = AppPreferences(settings)
        assertEquals(17, restored.toolRoundLimit.value)
        restored.setToolRoundLimit(null)
        assertEquals(null, AppPreferences(settings).toolRoundLimit.value)
        assertEquals(17, AppPreferences(settings).suggestedToolRounds)
    }

    @Test
    fun startupDefaultsToNewChatAndMigratesHome() {
        val settings = MapSettings()
        assertEquals(StartupPage.NewChat, AppPreferences(settings).startupPage.value)
        settings.putBoolean("agent567.prefs.auto_resume", true)
        settings.putString("agent567.prefs.startup_page", "home")
        assertEquals(StartupPage.NewChat, AppPreferences(settings).startupPage.value)
    }

    @Test
    fun startupPageMigratesEnabledResumeAndExplicitChoiceTakesPrecedence() {
        val settings = MapSettings()
        settings.putBoolean("agent567.prefs.auto_resume", true)
        assertEquals(StartupPage.LastSession, AppPreferences(settings).startupPage.value)
        for (page in StartupPage.entries) {
            AppPreferences(settings).setStartupPage(page)
            assertEquals(page, AppPreferences(settings).startupPage.value)
        }
        settings.putString("agent567.prefs.startup_page", "unknown")
        assertEquals(StartupPage.NewChat, AppPreferences(settings).startupPage.value)
        val legacy = MapSettings()
        legacy.putString("vetta.prefs.auto_resume", "true")
        assertEquals(StartupPage.LastSession, AppPreferences(legacy).startupPage.value)
    }

    @Test
    fun imageGenerationIsEnabledByDefault() {
        assertEquals(true, AppPreferences(MapSettings()).imageGenEnabled)
    }

    @Test
    fun newInstallUsesLightThemeByDefault() {
        assertEquals(ThemeMode.Light, AppPreferences(MapSettings()).themeMode.value)
    }

    @Test
    fun explicitDirectDownloadSourceSurvivesReopeningPreferences() {
        val storage = MapSettings()
        val preferences = AppPreferences(storage)
        assertEquals(AppPreferences.DOWNLOAD_SOURCE_AUTO, preferences.downloadSource)
        preferences.downloadSource = AppPreferences.DOWNLOAD_SOURCE_GITHUB
        assertEquals(AppPreferences.DOWNLOAD_SOURCE_GITHUB, AppPreferences(storage).downloadSource)
    }

    @Test
    fun productPreferencesPersistBehaviorChoices() {
        val preferences = AppPreferences(MapSettings())

        preferences.setStartupPage(StartupPage.NewChat)
        preferences.setMotionEnabled(false)
        preferences.setConfirmBeforeDelete(false)

        assertEquals(StartupPage.NewChat, preferences.startupPage.value)
        assertEquals(false, preferences.motionEnabled.value)
        assertEquals(false, preferences.confirmBeforeDelete.value)
    }

    @Test
    fun workspaceProjectBindingSurvivesRestart() {
        val storage = MapSettings()
        AppPreferences(storage).setWorkspaceProjectId("project-550e8400-e29b-41d4-a716-446655440000")

        assertEquals(
            "project-550e8400-e29b-41d4-a716-446655440000",
            AppPreferences(storage).workspaceProjectId.value,
        )
    }

    @Test
    fun mobileWebSearchIsOffUntilExplicitlyEnabled() {
        val storage = MapSettings()
        val preferences = AppPreferences(storage)
        assertEquals(false, preferences.workspaceWebSearchEnabled.value)

        preferences.setWorkspaceWebSearchEnabled(true)
        assertEquals(true, AppPreferences(storage).workspaceWebSearchEnabled.value)
    }

    @Test
    fun booleanPreferencesReadExistingTypedValues() {
        val settings = MapSettings()
        settings.putBoolean("vetta.prefs.auto_resume", false)
        settings.putBoolean("vetta.prefs.motion_enabled", false)
        settings.putBoolean("vetta.prefs.confirm_delete", false)

        val preferences = AppPreferences(settings)

        assertEquals(StartupPage.NewChat, preferences.startupPage.value)
        assertEquals(false, preferences.motionEnabled.value)
        assertEquals(false, preferences.confirmBeforeDelete.value)
    }

    @Test
    fun booleanPreferencesStillReadLegacyStringValues() {
        val settings = MapSettings()
        settings.putString("vetta.prefs.auto_resume", "false")

        assertEquals(StartupPage.NewChat, AppPreferences(settings).startupPage.value)
    }

    @Test fun modelProtocolSurvivesRestartAndIsIsolatedFromOtherModelsGroupsAndServices() {
        val storage = MapSettings()
        val prefs = AppPreferences(storage)
        prefs.setModelContextOverride("Codex", "gpt-5", 64000)
        prefs.setModelInferenceApi("Codex", "gpt-5", org.agent567.android.core.chat.InferenceApi.Completions)
        val restored = AppPreferences(storage)
        assertEquals(org.agent567.android.core.chat.InferenceApi.Completions, restored.getModelInferenceApi("Codex", "gpt-5"))
        assertEquals(null, restored.getModelInferenceApi("Other", "gpt-5"))
        assertEquals(null, restored.getModelInferenceApi("Codex", "other"))
        restored.setServerUrl("https://custom.example/api/v1")
        assertEquals(null, restored.getModelInferenceApi("Codex", "gpt-5"))
        restored.setServerUrl(prefs.serverUrl.value)
        restored.setModelInferenceApi("Codex", "gpt-5", null)
        assertEquals(null, AppPreferences(storage).getModelInferenceApi("Codex", "gpt-5"))
        assertEquals(64000L, restored.getModelContextOverride("Codex", "gpt-5"))
    }
}
