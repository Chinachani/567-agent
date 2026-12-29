package org.agent567.android.ui.chat

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.agent567.android.core.model.LlmModel

class ModelPickerEntriesTest {
    @Test
    fun showsRoutesWithinGroupsAndKeepsLabelsStableWhenFiltered() {
        val first = LlmModel("route-a", "x", "同名", "分组 1")
        val second = first.copy(id = "route-b", name = " 同名 ")
        val other = first.copy(id = "route-c", providerName = "分组 2")
        val index = modelPickerEntries(listOf(first, second, other, first), grouped = true)
        assertEquals(3, index.size)
        val selected = index.matchingModels("", "route-b")
        assertEquals("route-b", selected.getValue("分组 1").first().subtitle)
        assertNull(selected.getValue("分组 2").single().subtitle)
        val filtered = index.matchingModels("分组 1  ROUTE-a", "route-b")
        assertEquals("route-a", filtered.values.single().single().subtitle)
    }

    @Test
    fun searchesTheFullIdentifierEvenWhenDisplayIsShortened() {
        val id = "model/" + "a".repeat(65) + "needle" + "b".repeat(65) + "/large"
        val model = LlmModel(id, "x", "Model", "test")
        val index = modelPickerEntries(listOf(model, model.copy(id = "other")), grouped = false)
        val match = index.matchingModels("needle", null).values.single().single()
        assertEquals(id, match.model.id)
        assertTrue(match.subtitle.orEmpty().endsWith("/large"))
    }
}
