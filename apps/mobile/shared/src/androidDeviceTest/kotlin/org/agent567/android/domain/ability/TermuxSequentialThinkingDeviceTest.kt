package org.agent567.android.domain.ability

import androidx.activity.ComponentActivity
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import com.russhwolf.settings.MapSettings
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.agent567.android.domain.workspace.LocalWorkspaceFileSystem
import org.junit.Assume.assumeTrue
import kotlin.test.Test
import kotlin.test.assertContains
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

class TermuxSequentialThinkingDeviceTest {
    @Test
    fun offlineDeviceCanBrowseThePackagedChineseCatalogAndResolveTheSameVersion() {
        val packaged = HttpMobileAbilitySource()
        try {
            val offline = object : MobileAbilitySource by TestAbilitySource() {
                override suspend fun bundledCatalog() = packaged.bundledCatalog()
                override suspend fun catalog(): List<MobileAbility> = error("No connection")
            }
            runBlocking {
                val registry = MobileAbilities(MapSettings(), { "offline" }, offline)
                val page = registry.search("", AbilityKind.Skill, page = 2)
                assertContains(page.warning, "本地目录")
                assertTrue(page.total > 700 && page.page == 2)
                val skill = assertNotNull(registry.resolve("skill:webapp-testing"))
                assertTrue(skill.revision.matches(gitObjectId))
                assertTrue(assertNotNull(skill.bundledSkill).bytes in 1..SKILL_LIMIT)
                for (entry in registry.catalog.value.entries.filter { it.isSkill }) {
                    val pinned = assertNotNull(entry.bundledSkill, entry.id)
                    assertEquals(pinned.bytes > SKILL_LIMIT, entry.unavailableReason != null, entry.id)
                }
                assertTrue(registry.search("顺序思考", AbilityKind.Mcp).entries.any { it.isSequential })
                val catalog = registry.catalog.value
                val available = catalog.page("", AbilityKind.Mcp, 1, emptyList(), phoneOnly = true)
                assertTrue(available.entries.any { it.isSequential })
                assertTrue(available.entries.all { it.unavailableReason == null })
                for (adapter in PhoneMcp.entries) {
                    val entry = assertNotNull(registry.resolve(adapter.id))
                    assertEquals(adapter, entry.adapter, adapter.id)
                    assertEquals(null, entry.unavailableReason, adapter.id)
                    assertContains(available.entries, entry)
                }
                for (id in listOf("mcp:fetch", "mcp:postgres", "mcp:sqlite")) {
                    val restricted = catalog.page(id, AbilityKind.Mcp, 1, emptyList()).entries.single()
                    assertNotNull(restricted.unavailableReason, id)
                    assertEquals(0, catalog.page(id, AbilityKind.Mcp, 1, emptyList(), phoneOnly = true).total, id)
                }
                assertTrue(registry.installed().isEmpty())
            }
        } finally {
            packaged.close()
        }
    }

    @Test
    fun officialCatalogSupportsChineseLookupAndSkillInstallation() {
        assumeTrue(InstrumentationRegistry.getArguments().getString("testLiveCatalog") == "true")
        val source = HttpMobileAbilitySource()
        try {
            runBlocking {
                val settings = MapSettings()
                val registry = MobileAbilities(settings, { "market-test" }, source)
                val sequential = assertNotNull(registry.resolve(SEQUENTIAL_ID))
                assertTrue(sequential.isSequential)
                assertTrue(registry.search("顺序思考", AbilityKind.Mcp).entries.contains(sequential))
                val skill = assertNotNull(registry.resolve("skill:webapp-testing"))
                assertContains(registry.install(skill, registry.accountKey()) { true }, "已在手机安装")
                val restored = MobileAbilities(settings, { "market-test" }, source).installed().single()
                assertEquals(skill.id, restored.entry.id)
                assertTrue(validSkillText(restored.skill))
            }
        } finally {
            source.close()
        }
    }

    // Opt in only on a disposable device with Termux, Node and npm ready.
    @Test
    fun installAndCallViaTermuxPendingIntent() {
        assumeTrue(InstrumentationRegistry.getArguments().getString("testTermuxMcp") == "true")
        ActivityScenario.launch(ComponentActivity::class.java).use { scenario ->
            scenario.onActivity { LocalWorkspaceFileSystem.initialize(it) }
            runBlocking {
                val adapter = platformSequentialThinking()
                val installation = adapter.install { true }
                assertEquals(SEQUENTIAL_TOOL, installation.tools.single().text("name"))
                val arguments = buildJsonObject {
                    put("thought", "检查跨应用回调")
                    put("thoughtNumber", 3)
                    put("totalThoughts", 1)
                    put("nextThoughtNeeded", false)
                }
                val result = adapter.call(installation.publicKey, arguments) { true }
                assertContains(result, "\"totalThoughts\":3")
            }
        }
    }
}
