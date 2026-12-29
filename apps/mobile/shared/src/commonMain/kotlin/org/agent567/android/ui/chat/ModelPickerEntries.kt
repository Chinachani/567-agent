package org.agent567.android.ui.chat

import org.agent567.android.core.model.LlmModel

internal class ModelPickerEntry(
    val model: LlmModel,
    val group: String,
    val subtitle: String?,
    private val searchText: String,
) {
    fun matches(terms: List<String>): Boolean = terms.all(searchText::contains)
}

/** Resolve aliases inside each displayed group before filtering so typing never changes a label. */
internal fun modelPickerEntries(models: List<LlmModel>, grouped: Boolean): List<ModelPickerEntry> {
    val unique = models.distinctBy { it.id }
    fun LlmModel.group() = if (grouped) displayGroupName() else ""
    fun LlmModel.labelKey() = group() to name.trim().lowercase()
    val counts = unique.groupingBy { it.labelKey() }.eachCount()
    return unique.map { model ->
        val summary = model.capabilitySummary()
        val subtitle = if (counts.getValue(model.labelKey()) > 1) {
            val route = model.id.let { if (it.length <= 64) it else it.take(24) + "…" + it.takeLast(32) }
            listOfNotNull(route, summary).joinToString(" · ")
        } else {
            summary
        }
        val searchable = listOf(model.name, model.modelId, model.id, model.displayGroupName()).joinToString(" ").lowercase()
        ModelPickerEntry(model, model.group(), subtitle, searchable)
    }
}

private val modelSearchSpace = Regex("\\s+")

internal fun List<ModelPickerEntry>.matchingModels(query: String, selected: String?): Map<String, List<ModelPickerEntry>> {
    val terms = query.trim().lowercase().split(modelSearchSpace).filter { it.isNotEmpty() }
    val matches = filter { it.matches(terms) }.toMutableList()
    val active = matches.indexOfFirst { it.model.id == selected }
    if (active > 0) matches.add(0, matches.removeAt(active))
    return matches.groupBy { it.group }
}
