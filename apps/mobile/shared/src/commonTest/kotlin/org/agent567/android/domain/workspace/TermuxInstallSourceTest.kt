package org.agent567.android.domain.workspace

import com.russhwolf.settings.MapSettings
import kotlinx.coroutines.test.runTest
import org.agent567.android.app.AppPreferences
import org.agent567.android.core.model.ChatToolCall
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFails
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class TermuxInstallSourceTest {
    private val cernet = "deb https://mirrors.cernet.edu.cn/termux/apt/termux-main stable main"
    private val runId = "550e8400-e29b-41d4-a716-446655440000"

    @Test
    fun currentSourceIsDefaultAndUnknownPreferencesCannotSupplyShellInput() {
        val settings = MapSettings()
        assertEquals(TermuxInstallSource.Current, AppPreferences(settings).termuxInstallSource.value)
        settings.putString("agent567.prefs.termux_install_source", "Cernet; echo injected")
        val source = AppPreferences(settings).termuxInstallSource.value
        assertEquals(TermuxInstallSource.Current, source)
        val command = termuxInstallCommand("node", source)
        assertFalse("Dir::Etc" in command || "injected" in command || "cernet" in command)
        assertEquals(APK_INSTALL_TOOLS, termuxTemplateInstallCommand(source))
    }

    @Test
    fun managedInstallsLogAptStatusAndKeepTheSinglePackageAllowlist() {
        for (source in TermuxInstallSource.entries) {
            val plan = termuxInstallPlan("/sdcard/demo", runId, "python3", source)
            assertTrue(plan.request.command in plan.command)
            assertTrue(".567agent/runs/$runId.log" in plan.command)
            assertTrue("--force-confold python" in plan.request.command)
            assertTrue("--no-remove" in plan.request.command)
            assertTrue("DPkg::Lock::Timeout=0" in plan.request.command)
            assertEquals(2, Regex("apt -o APT::Status-Fd=3").findAll(plan.request.command).count())
            assertFails { termuxInstallCommand("node --allow-unauthenticated", source) }
            assertFails { termuxInstallCommand(APK_BUILD_TOOLS, source) }
        }
    }

    @Test
    fun cernetIsIsolatedForBothManagedAndInteractiveTemplateInstalls() {
        val template = termuxTemplateInstallCommand(TermuxInstallSource.Cernet)
        assertTrue(APK_BUILD_TOOLS in template)
        assertFalse(" -y " in template || "noninteractive" in template)
        for (command in listOf(template, termuxInstallCommand("git", TermuxInstallSource.Cernet))) {
            assertTrue(cernet in command)
            assertTrue("工作台 → 设置 → Termux 安装源" in command && "默认源" in command)
            assertFalse("/etc/apt" in command || "trusted=" in command || "allow-unauthenticated" in command)
            assertFalse("AllowInsecureRepositories" in command || "termux-change-repo" in command)
            for (option in listOf("Dir::Etc::sourcelist=", "Dir::Etc::sourceparts=-", "Dir::State::lists=")) {
                assertEquals(2, command.split(option).size - 1)
            }
        }
    }

    @Test
    fun installedSourceMatchesConfirmationEvenWhenPreferencesChangeWhileWaiting() = runTest {
        val settings = MapSettings()
        AppPreferences(settings).setTermuxInstallSource(TermuxInstallSource.Cernet)
        val preferences = AppPreferences(settings)
        val repository = InMemoryLocalWorkspaceRepository()
        val project = repository.createProject("demo", WorkspaceTemplate.Node)
        val confirmed = mutableListOf<String>()
        val submitted = mutableListOf<String>()
        val bridge = object : TermuxBridge by UnavailableTermuxBridge() {
            override suspend fun inspect(externalRootUri: String?, projectId: String?) =
                TermuxEnvironment(true, true, "ready", "/sdcard/demo")

            override suspend fun installTool(
                externalRootUri: String,
                projectId: String,
                tool: String,
                source: TermuxInstallSource,
            ): TermuxExecutionRequest {
                val request = termuxInstallPlan("/sdcard/demo", runId, tool, source).request
                submitted.add(request.command)
                return request
            }
        }
        val tools = LocalWorkspaceToolExecutor(
            repository, project.id, allowWrites = false, allowExecution = true,
            termuxBridge = bridge, externalRootUri = "content://tree",
            installSourceProvider = { preferences.termuxInstallSource.value },
            confirmInstall = { name ->
                confirmed.add(termuxInstallCommand(name, this))
                preferences.setTermuxInstallSource(TermuxInstallSource.Current)
                true
            },
        )
        tools.execute(ChatToolCall("install", "workspace_install_tool", """{"tool":"node","source":"Current"}"""))
        assertTrue(cernet in confirmed.single())
        assertEquals(confirmed, submitted)
        assertEquals(TermuxInstallSource.Current, AppPreferences(settings).termuxInstallSource.value)
    }
}
