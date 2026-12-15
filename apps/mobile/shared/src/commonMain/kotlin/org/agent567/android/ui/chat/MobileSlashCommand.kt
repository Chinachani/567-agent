package org.agent567.android.ui.chat

import kotlinx.serialization.json.JsonPrimitive
import org.agent567.android.domain.ability.InstalledAbility
import org.agent567.android.domain.workspace.requireValidWorkspacePath

enum class ComposerCategory(val title: String) {
    Image("绘图"), Skill("技能"), Mcp("MCP"), Ability("能力"), File("项目文件"),
}

data class MobileSlashCommand(
    val id: String,
    val label: String,
    val description: String,
    val category: ComposerCategory,
    val insertion: String = "/$id",
    val aliases: Set<String> = emptySet(),
) {
    internal fun matches(query: String) = query.isEmpty() || label.contains(query, true) ||
        id.contains(query, true) || description.contains(query, true) || category.title.contains(query, true) ||
        aliases.any { it.contains(query, true) }
}

data class MobileSlashRequest(
    val command: MobileSlashCommand?,
    val prompt: String,
    val unknownName: String? = null,
)

private val directImage = MobileSlashCommand(
    id = "image",
    label = "/image · 直接绘图",
    description = "使用已选择的绘图分组和模型，不经过主模型",
    category = ComposerCategory.Image,
    aliases = setOf("image", "draw", "绘图", "画图", "生图"),
)

internal fun installedCommands(items: List<InstalledAbility>): List<MobileSlashCommand> = items
    .filter { it.active }
    .map { item ->
        val entry = item.entry
        MobileSlashCommand(entry.id, entry.title, entry.description,
            if (entry.isSkill) ComposerCategory.Skill else ComposerCategory.Mcp)
    }
    .sortedWith(compareBy({ it.category }, { it.label }))

internal fun composerCommands(
    installed: List<MobileSlashCommand>,
    allowDirectImage: Boolean,
    hasProject: Boolean,
    webSearch: Boolean,
    supportsTools: Boolean = true,
) = buildList {
    if (allowDirectImage) add(directImage)
    val searchHint = when {
        !supportsTools -> "当前模型不支持工具，点按切换模型"
        !webSearch -> "已关闭，点按开启手机联网搜索"
        else -> "搜索网页并整理来源"
    }
    add(MobileSlashCommand("web_search", "联网搜索", searchHint, ComposerCategory.Ability, "请联网搜索：", setOf("搜索", "联网", "search")))
    addAll(installed)
    if (hasProject) add(MobileSlashCommand("workspace_list_files", "查看项目", "查看当前项目的文件与目录", ComposerCategory.Ability, "请检查当前项目的目录和文件，"))
    add(MobileSlashCommand("workspace_check_environment", "检查环境", "检查手机开发环境和 Termux 权限", ComposerCategory.Ability, "请检查手机开发环境和 Termux 权限。"))
    add(MobileSlashCommand("mobile_ability_search", "搜索能力库", "查找 567 官方技能和 MCP 服务", ComposerCategory.Ability, "请在 567 官方能力库中搜索："))
}

internal fun fileCommands(paths: List<String>): List<MobileSlashCommand> = paths.distinct().mapNotNull { path ->
    if (path.any(Char::isISOControl) || runCatching { requireValidWorkspacePath(path) }.isFailure) return@mapNotNull null
    MobileSlashCommand(path, path.substringAfterLast('/'), path.substringBeforeLast('/', ""),
        ComposerCategory.File, "@${JsonPrimitive(path)}")
}

internal data class ComposerQuery(val start: Int, val end: Int, val files: Boolean, val query: String) {
    fun insert(text: String, command: MobileSlashCommand): Pair<String, Int> {
        val replacement = command.insertion + if (text.getOrNull(end)?.isWhitespace() == true) "" else " "
        return text.replaceRange(start, end, replacement) to (start + replacement.length)
    }
}

/** Replace just the token at the caret. A slash inside a path or an at sign in an email is literal. */
internal fun composerQuery(text: String, cursor: Int): ComposerQuery? {
    if (cursor !in 1..text.length) return null
    var start = cursor - 1
    while (start >= 0 && !text[start].isWhitespace() && text[start] != '@') {
        if (text[start] == '/' && (start == 0 || text[start - 1].isWhitespace())) break
        start--
    }
    if (start < 0 || text[start] !in "@/") return null
    val files = text[start] == '@'
    val preceding = text.getOrNull(start - 1)
    if (preceding != null && !preceding.isWhitespace() && preceding !in "，。！？：、（(【" &&
        !(files && preceding in '\u4e00'..'\u9fff')) return null
    if (start > 0 && parseMobileSlashRequest(text)?.command != null) return null
    var end = cursor
    while (end < text.length && !text[end].isWhitespace() && text[end] !in "，。！？：、（）()【】") end++
    val token = text.substring(start + 1, end)
    if (token.any { it in "@\"" } || (!files && '/' in token)) return null
    return ComposerQuery(start, end, files, text.substring(start + 1, cursor))
}

/** Only direct drawing bypasses the normal chat, queue and tool authorization paths. */
fun parseMobileSlashRequest(text: String): MobileSlashRequest? {
    val trimmed = text.trim()
    if (!trimmed.startsWith("/")) return null
    val body = trimmed.drop(1)
    val name = body.takeWhile { !it.isWhitespace() }
    val command = directImage.takeIf { name.lowercase() in it.aliases }
    return MobileSlashRequest(command, body.drop(name.length).trim(), unknownName = name.takeIf { command == null })
}
