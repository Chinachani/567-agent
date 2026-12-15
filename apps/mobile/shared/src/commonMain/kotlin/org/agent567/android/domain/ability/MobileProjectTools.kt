package org.agent567.android.domain.ability

import kotlinx.serialization.json.*
import org.agent567.android.core.chat.ChatToolExecutor
import org.agent567.android.core.model.ChatToolCall
import org.agent567.android.domain.workspace.requireValidWorkspacePath

internal object MobileProjectTools {
    // The trailing slash rejects a .git file pointing at a different repository.
    private const val STATUS = "git --no-pager --no-optional-locks --git-dir=.git/ --work-tree=. " +
        "-c core.fsmonitor=false status --short --branch --ignore-submodules=all"
    private const val SELECT_PROJECT = "当前对话没有绑定可用的手机项目。请在右上角「对话选项 → 绑定项目」选择或创建项目。"

    private class Tool(
        val name: String,
        val target: String,
        description: String,
        val required: List<String> = emptyList(),
        optional: List<String> = emptyList(),
    ) {
        val fields = required + optional
        val schema = buildJsonObject {
            put("name", name)
            put("description", description)
            putJsonObject("inputSchema") {
                put("type", "object")
                putJsonObject("properties") {
                    for (field in fields) putJsonObject(field) {
                        put("type", "string")
                        put("minLength", 1)
                        if (field == "repo_path") put("const", ".")
                    }
                }
                put("required", JsonArray(required.map(::JsonPrimitive)))
                put("additionalProperties", false)
            }
        }
    }

    private val filesystem = listOf(
        Tool(
            "list_directory", "workspace_list_files",
            "列出项目目录的直接子项。path 为项目内相对路径，省略或填 . 表示根目录。",
            optional = listOf("path"),
        ),
        Tool("read_text_file", "workspace_read_file", "按项目内相对路径读取 UTF-8 文本文件。", listOf("path")),
        Tool("read_file", "workspace_read_file", "兼容旧名称，按项目内相对路径读取 UTF-8 文本文件。", listOf("path")),
        Tool("write_file", "workspace_write_file", "按项目内相对路径写入完整文本，需已开启项目 AI 写入。", listOf("path", "content")),
    )
    private val git = listOf(
        Tool(
            "git_status", "workspace_run_command",
            "查看当前项目根目录的 Git 状态。需共享项目目录、Termux 和 AI 命令执行权限。repo_path 仅可省略或填 .。",
            optional = listOf("repo_path"),
        ),
    )

    private fun supported(id: String) = when (id) {
        "mcp:filesystem" -> filesystem
        "mcp:git" -> git
        else -> emptyList()
    }

    fun tools(id: String): List<JsonObject> = supported(id).map { it.schema }

    suspend fun call(
        id: String,
        name: String,
        arguments: JsonObject,
        workspace: ChatToolExecutor,
        stillAllowed: () -> Boolean = { true },
    ): String {
        val tool = supported(id).find { it.name == name } ?: return "当前手机能力不支持此工具。"
        if (arguments.keys.any { it !in tool.fields }) return "包含不支持的参数。"
        for (field in tool.fields) {
            if (field !in arguments && field !in tool.required) continue
            if (arguments.text(field).isBlank()) return "参数 $field 必须是非空字符串。"
        }
        val path = arguments.text("path").ifEmpty { "." }
        if ("path" in arguments && !(name == "list_directory" && path == ".")) {
            try {
                requireValidWorkspacePath(path)
                require(':' !in path && path.none { it.isISOControl() })
            } catch (_: IllegalArgumentException) {
                return "路径无效，请使用当前项目内的相对路径。"
            }
            if (name == "write_file" && path.split('/').any { it.equals(".git", ignoreCase = true) }) {
                return "手机文件工具不允许写入 Git 元数据。"
            }
        }
        if ("repo_path" in arguments && arguments.text("repo_path") != ".") {
            return "repo_path 只允许当前项目根目录 .。"
        }

        val input = when (name) {
            "git_status" -> buildJsonObject { put("command", STATUS) }
            "list_directory" -> buildJsonObject {}
            else -> arguments
        }
        val call = ChatToolCall(name, tool.target, input.toString())
        // An installed MCP can outlive a project. The executor rechecks the original
        // binding and live permissions again when it performs the actual operation.
        val info = workspace.execute(ChatToolCall(name, "workspace_project_info", "{}")).result
        val project = try {
            Json.parseToJsonElement(info) as? JsonObject
        } catch (_: IllegalArgumentException) {
            null
        }
        if (project?.text("id").isNullOrBlank()) return SELECT_PROJECT
        if (!stillAllowed()) return MCP_CANCELLED
        val result = workspace.execute(call).result
        return if (name == "list_directory" && result.startsWith('[')) directoryEntries(result, path) else result
    }

    private fun directoryEntries(result: String, path: String): String {
        val prefix = if (path == ".") "" else "$path/"
        val children = linkedSetOf<String>()
        for (file in Json.parseToJsonElement(result).jsonArray) {
            val relative = file.jsonObject.text("path")
            if (!relative.startsWith(prefix)) continue
            val child = relative.removePrefix(prefix)
            children += if ('/' in child) "[DIR] ${child.substringBefore('/')}" else "[FILE] $child"
        }
        return children.joinToString("\n").ifEmpty { "此目录下没有可见文件。" }
    }
}
