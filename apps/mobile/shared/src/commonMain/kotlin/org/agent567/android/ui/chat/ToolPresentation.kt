package org.agent567.android.ui.chat

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.agent567.android.domain.chat.ATTACHMENT_TOOL
import org.agent567.android.ui.i18n.Str

/** The small, user-facing projection shown in a tool trace header. */
data class ToolPresentation(
    val label: String,
    val summary: String? = null,
)

data class ToolQuestionResolution(
    val cancelled: Boolean,
    val answers: List<Pair<String, List<String>>>,
)

private val toolArgumentsJson = Json { ignoreUnknownKeys = true }

fun presentTool(toolName: String, arguments: String?): ToolPresentation {
    val args = arguments?.let(::parseArguments)
    val label =
        when {
            toolName.startsWith("mcp_") -> Str.toolIntegration
            toolName == "read" || toolName == "read_file" -> Str.toolReadFile
            toolName == "write" || toolName == "write_file" -> Str.toolWriteFile
            toolName == "edit" || toolName == "edit_file" -> Str.toolEditFile
            toolName == "bash" || toolName == "shell" -> Str.toolRunCommand
            toolName == "ask_user_question" -> Str.toolAskQuestion
            toolName == "generate_image" -> Str.toolGenerateImage
            toolName == "workspace_list_files" -> "读取项目文件列表"
            toolName == "workspace_read_file" -> "读取项目文件"
            toolName == "workspace_write_file" -> "写入项目文件"
            toolName == "workspace_project_info" -> "查看项目状态"
            toolName == "workspace_search" -> "搜索项目文件"
            toolName == "workspace_edit_file" -> "编辑项目文件"
            toolName == "workspace_check_environment" -> "检查开发环境"
            toolName == "workspace_run_command" -> "执行项目命令"
            toolName == "workspace_install_tool" -> "安装开发工具"
            toolName == "workspace_read_execution_log" -> "读取执行输出"
            toolName == "web_search" -> "联网搜索"
            toolName == ATTACHMENT_TOOL -> if (args.string("query") == null) "读取附件" else "搜索附件"
            toolName == "mobile_ability_search" -> "查找手机能力"
            toolName == "mobile_ability_install" -> "安装手机能力"
            toolName == "mobile_skill_read" -> "读取技能说明"
            toolName == "mobile_mcp_tools" -> "查看 MCP 工具"
            toolName == "mobile_mcp_call" -> "调用 MCP 服务"
            toolName == "grep" || toolName == "find" || toolName == "ls" || toolName == "dir_tree" || toolName == "tree" ->
                Str.toolSearchFiles
            else -> Str.toolAction
        }
    val summary =
        when {
            toolName == ATTACHMENT_TOOL -> args.string("query")
            toolName.startsWith("mobile_") -> args.firstString("tool", "id", "query")
            toolName == "read" || toolName == "read_file" ||
                toolName == "write" || toolName == "write_file" ||
                toolName == "edit" || toolName == "edit_file" ||
                toolName.startsWith("workspace_") ->
                args.firstString("file_path", "path", "uri")
            toolName == "bash" || toolName == "shell" -> args.string("command")?.let(::firstLine)
            toolName == "grep" -> args.string("pattern")?.let { "/${shorten(it, 56)}/" }
            toolName == "find" || toolName == "ls" || toolName == "dir_tree" || toolName == "tree" ->
                args.firstString("path", "pattern")
            toolName == "ask_user_question" -> args.firstQuestion()
            toolName.startsWith("mcp_") -> args.firstString("path", "uri", "url", "file_path")
            else -> args.firstString("path", "file_path", "command")
        }
    return ToolPresentation(label = label, summary = summary?.let { shorten(it, 72) })
}

/** Prefer a real progress message; otherwise show the localized tool action. */
fun toolActivityLabel(toolName: String, phaseLabel: String?): String =
    phaseLabel?.replace(Regex("[\\r\\n\\t]"), " ")?.trim()?.take(48)?.takeIf(String::isNotBlank)
        ?: presentTool(toolName, null).label

fun parseToolQuestionResolution(toolName: String, result: String?): ToolQuestionResolution? {
    if (toolName != "ask_user_question" || result.isNullOrBlank()) return null
    val value = runCatching { toolArgumentsJson.parseToJsonElement(result).jsonObject }.getOrNull() ?: return null
    val cancelled = value["cancelled"]?.jsonPrimitive?.contentOrNull?.toBooleanStrictOrNull() ?: return null
    val answers =
        (value["answers"] as? JsonArray).orEmpty().mapNotNull { item ->
            val answer = item as? JsonObject ?: return@mapNotNull null
            val question = answer.string("question") ?: return@mapNotNull null
            val selected =
                (answer["answers"] as? JsonArray).orEmpty().mapNotNull { selected ->
                    selected.jsonPrimitive.contentOrNull?.takeIf { it.isNotBlank() }
                }
            question to selected
        }
    return ToolQuestionResolution(cancelled = cancelled, answers = answers)
}

private fun parseArguments(value: String): JsonObject? =
    runCatching { toolArgumentsJson.parseToJsonElement(value).jsonObject }.getOrNull()

private fun JsonObject?.string(key: String): String? =
    (this?.get(key) as? kotlinx.serialization.json.JsonPrimitive)?.contentOrNull?.takeIf { it.isNotBlank() }

private fun JsonObject?.firstString(vararg keys: String): String? = keys.firstNotNullOfOrNull { string(it) }

private fun JsonObject?.firstQuestion(): String? {
    val questions = this?.get("questions") as? JsonArray ?: return null
    return questions.firstOrNull()?.let { (it as? JsonObject)?.string("question") }
}

private fun firstLine(value: String): String = value.lineSequence().firstOrNull()?.trim().orEmpty()

private fun shorten(value: String, maxLength: Int): String =
    if (value.length <= maxLength) value else "${value.take((maxLength - 1).coerceAtLeast(1))}…"
