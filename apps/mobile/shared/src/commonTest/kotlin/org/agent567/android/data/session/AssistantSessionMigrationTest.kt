package org.agent567.android.data.session

import com.russhwolf.settings.MapSettings
import kotlinx.coroutines.runBlocking
import org.agent567.android.core.model.ChatRole
import org.agent567.android.domain.session.LocalMessage
import org.agent567.android.domain.session.MessageStatus
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertTrue

class AssistantSessionMigrationTest {
    @Test
    fun lateContextSnapshotKeepsTheNewAssistantName() = runBlocking {
        val settings = MapSettings()
        val store = SettingsSessionStore(settings)
        val snapshot = store.createSession(title = "旅行", assistantOwnerId = 7, createAdditionalAssistant = true)
        store.renameAssistant(7, snapshot.id, "行程")
        store.updateSession(snapshot.copy(context = snapshot.context.copy(pinnedText = "周末出发")))
        val restored = requireNotNull(SettingsSessionStore(settings).getSession(snapshot.id))
        assertEquals("行程", restored.title)
        assertEquals("周末出发", restored.context.pinnedText)
        assertTrue(restored.titleManuallyEdited)
    }

    @Test
    fun importPreservesLegacyAssistantAndAllNamedConversationsWithoutReplacingLocalChoice() = runBlocking {
        val settings = MapSettings().apply {
            putString("vetta.session.index", """{"items":[
                {"id":"history","title":"助理","createdAtEpochMs":1,"updatedAtEpochMs":5},
                {"id":"old","title":"助理","createdAtEpochMs":1,"updatedAtEpochMs":2,"assistantOwnerId":7}
            ]}""")
        }
        val destination = SettingsSessionStore(settings)
        assertEquals("old", destination.selectedAssistant(7)?.id)
        assertNull(destination.getSession("history")?.assistantOwnerId)
        val source = SettingsSessionStore(MapSettings())
        val first = source.createSession(title = "助理", assistantOwnerId = 7)
        val second = source.createSession(title = "读书", assistantOwnerId = 7, createAdditionalAssistant = true)
        val other = source.createSession(title = "另一个账号", assistantOwnerId = 8)
        source.selectAssistant(7, second.id)
        source.upsertMessage(LocalMessage("question", second.id, ChatRole.User, "书单", MessageStatus.Complete, 1))
        val archive = source.exportMigrationData(1_000_000)
        assertEquals(3, destination.importMigrationData(archive))
        assertEquals(0, destination.importMigrationData(archive))
        assertEquals("old", destination.selectedAssistant(7)?.id)
        assertEquals(other.id, destination.selectedAssistant(8)?.id)
        assertEquals(setOf("old", first.id, second.id),
            destination.sessions.value.filter { it.assistantOwnerId == 7L }.map { it.id }.toSet())
        assertEquals("history", destination.sessions.value.single { it.assistantOwnerId == null }.id)
        destination.selectAssistant(7, second.id)
        assertFailsWith<IllegalArgumentException> { destination.selectAssistant(7, other.id) }
        assertFailsWith<IllegalArgumentException> { destination.selectAssistant(7, "history") }
        assertFailsWith<IllegalArgumentException> { destination.renameAssistant(8, second.id, "越权") }

        val restarted = SettingsSessionStore(settings)
        assertEquals(second.id, restarted.createSession(assistantOwnerId = 7).id)
        assertEquals("读书", restarted.selectedAssistant(7)?.title)
        assertEquals("书单", restarted.getMessages(second.id).single().content)
        restarted.deleteSession(second.id)
        assertTrue(restarted.selectedAssistant(7)?.id in setOf("old", first.id))
        assertEquals(other.id, restarted.selectedAssistant(8)?.id)
    }

    @Test
    fun legacyBackupKeepsOwnerAndRejectsDesktopMirrorsBeforePublishing() = runBlocking {
        val store = SettingsSessionStore(MapSettings())
        val archive = """{"schemaVersion":1,"exportedAtEpochMs":1,"sessions":[
            {"id":"legacy","title":"助理","assistantOwnerId":0,"createdAtEpochMs":1,"updatedAtEpochMs":1}
        ],"messages":[]}"""
        val invalid = archive.replace("\"assistantOwnerId\":0", "\"assistantOwnerId\":0,\"origin\":\"Desktop\"")
        assertFailsWith<IllegalArgumentException> { store.importMigrationData(invalid) }
        assertTrue(store.sessions.value.isEmpty())
        assertEquals(1, store.importMigrationData(archive))
        assertEquals("legacy", store.selectedAssistant(0)?.id)
        assertNull(store.selectedAssistant(1))
    }
}
