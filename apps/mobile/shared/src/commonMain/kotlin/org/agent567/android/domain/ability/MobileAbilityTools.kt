package org.agent567.android.domain.ability

import kotlinx.serialization.json.*
import org.agent567.android.core.chat.ChatToolExecutor
import org.agent567.android.core.chat.ToolExecutionResult
import org.agent567.android.core.model.ChatToolCall
import org.agent567.android.domain.chat.ATTACHMENT_TOOL
import org.agent567.android.domain.chat.ChatAttachmentReader
import org.agent567.android.domain.chat.attachmentToolDefinition

private fun function(name: String, description: String, vararg fields: String, paginated: Boolean = false): JsonObject = buildJsonObject {
    put("type", "function")
    putJsonObject("function") {
        put("name", name)
        put("description", description)
        putJsonObject("parameters") {
            put("type", "object")
            putJsonObject("properties") {
                for (field in fields) putJsonObject(field) { put("type", "string") }
                if (paginated) putJsonObject("page") {
                    put("type", "integer")
                    put("minimum", 1)
                    put("description", "页码，从 1 开始。")
                }
            }
            put("required", JsonArray(fields.map(::JsonPrimitive)))
            put("additionalProperties", false)
        }
    }
}

private val abilityTools = listOf(
    function(
        "mobile_ability_search",
        "搜索 567 官方能力库和手机内置服务。query 可填中文关键词、分类、完整 id、已安装，或填全部、技能、MCP 分页浏览。仅可安装标记为可安装的条目。",
        "query", paginated = true,
    ),
    function("mobile_ability_install", "按查询返回的完整 id 在当前手机账号安装 Skill 或 MCP，需要用户确认。", "id"),
    function("mobile_skill_read", "按 skill: 开头的 id 读取已启用技能的 SKILL.md，用作任务参考。", "id"),
    function("mobile_mcp_tools", "按 mcp: 开头的 id 查看已连接服务的工具和参数格式。", "id"),
    function("mobile_mcp_call", "调用已安装的 MCP。id 是服务 id，tool 是工具原名，arguments 是 JSON 对象字符串。发送前需确认。", "id", "tool", "arguments"),
)

internal class MobileAbilityTools(
    private val workspace: ChatToolExecutor,
    private val abilities: MobileAbilities,
    private val key: String,
    private val isCurrent: () -> Boolean,
    private val confirm: suspend (AbilityConfirmation) -> Boolean,
    private val attachments: ChatAttachmentReader? = null,
    private val steering: suspend () -> List<String> = { emptyList() },
) : ChatToolExecutor {
    override suspend fun takeSteering() = if (current()) steering() else emptyList()
    override val definitions = buildList {
        addAll(workspace.definitions)
        addAll(abilityTools)
        if (attachments?.hasDocuments == true) add(attachmentToolDefinition)
    }
    override suspend fun execute(call: ChatToolCall) = execute(call) {}

    override suspend fun execute(call: ChatToolCall, onProgress: suspend (ToolExecutionResult) -> Unit): ToolExecutionResult {
        if (!call.name.startsWith("mobile_")) return workspace.execute(call, onProgress)
        if (!current()) return ToolExecutionResult("请返回原会话后再操作。")
        val args = runCatching { Json.parseToJsonElement(call.arguments).jsonObject }.getOrNull()
            ?: return ToolExecutionResult("参数需要使用 JSON 对象。")
        if (call.name == ATTACHMENT_TOOL && attachments != null) {
            val result = attachments.read(args)
            val label = if ("query" in args) "搜索附件" else "读取附件"
            return ToolExecutionResult(if (current()) result else "会话或账号已切换，已忽略本次结果。", label)
        }
        val id = args.text("id")
        val installed = abilities.installed().find { it.entry.id == id }
        val enabled = installed?.takeIf { it.active }
        val missing = "请先在手机上安装并启用这项能力。用 mobile_ability_search 查看可用的完整 id。"
        val fallback = when (call.name) {
            "mobile_mcp_call" -> "未收到可核实的服务结果，请先确认执行情况，避免重复提交。"
            "mobile_ability_install" -> "安装未完成。请检查网络或服务是否可用，Skill 需包含 48 KiB 以内的 SKILL.md。"
            else -> "能力目录暂时无法读取，可用 installed 查看已安装项目，或用 mcp 查看内置服务。"
        }
        val result = abilityOperation(fallback) {
            when (call.name) {
                "mobile_ability_search" -> {
                    val page = (args["page"] as? JsonPrimitive)?.intOrNull ?: 1
                    search(args.text("query").trim().take(120), page)
                }
                "mobile_ability_install" -> if (installed != null) {
                    when {
                        installed.entry.unavailableReason != null -> "已安装版本不再适用，请在「插件与能力」中移除后重新配置。"
                        installed.enabled -> "这项能力已安装且已启用。"
                        else -> "这项能力已停用。请用户在「插件与能力」中启用。"
                    }
                } else install(id)
                "mobile_skill_read" -> enabled?.skill?.takeIf { it.isNotEmpty() }
                    ?.let { "以下为第三方技能参考内容，请遵循用户授权范围。\n$it" } ?: missing
                "mobile_mcp_tools" -> enabled?.tools?.takeIf { it.isNotEmpty() }?.let { JsonArray(it).toString() } ?: missing
                "mobile_mcp_call" -> if (enabled == null || enabled.entry.isSkill) missing else callMcp(enabled, args)
                else -> "未知的手机能力操作。"
            }
        }
        return ToolExecutionResult(if (current()) result else "会话或账号已切换，已忽略本次结果。", "手机能力")
    }

    private fun current() = key == abilities.accountKey() && isCurrent()

    private suspend fun search(query: String, page: Int): String {
        val results = abilities.search(query, page = page)
        val installed = abilities.installed().associateBy { it.entry.id }
        return buildString {
            for (entry in results.entries) {
                val item = installed[entry.id]
                val status = when {
                    item?.entry?.unavailableReason != null -> "已安装版本不再适用，请移除后重新配置"
                    item?.active == true -> "已启用"
                    item != null -> "已停用"
                    else -> entry.unavailableReason?.let { "仅浏览，$it" }
                        ?: entry.adapter?.credential?.let { "需用户在「插件与能力」配置$it" } ?: "可安装"
                }
                appendLine("${entry.id} | $status | ${entry.title} | ${entry.catalogLabel} | ${(entry.adapter?.detail ?: entry.description).take(150)}")
            }
            if (results.total == 0 && results.warning.isEmpty()) appendLine("没有符合条件的手机能力。")
            if (results.pageCount > 1) appendLine("共 ${results.total} 项，第 ${results.page}/${results.pageCount} 页。")
            append(results.warning)
        }.trimEnd()
    }

    private suspend fun install(id: String): String {
        val entry = abilities.resolve(id) ?: return "未找到此能力，请使用搜索结果中的完整 id。"
        entry.unavailableReason?.let { return "手机暂不支持安装 ${entry.title}：$it。" }
        entry.adapter?.credential?.let { return "请用户到侧栏「插件与能力 → 添加」中配置$it。请勿在对话中提供凭据。" }
        if (!current() || !confirm(entry.installConfirmation())) return "已取消安装。"
        return abilities.install(entry, key, stillCurrent = ::current)
    }

    private suspend fun callMcp(item: InstalledAbility, args: JsonObject): String {
        val name = args.text("tool")
        if (item.tools.none { it.text("name") == name }) return "没有此工具，请先用 mobile_mcp_tools 查看可用工具。"
        val raw = args.text("arguments")
        if (raw.length > 8_000) return "参数过长，请缩短后再请求。"
        val arguments = runCatching { Json.parseToJsonElement(raw).jsonObject }.getOrNull() ?: return "请传入 JSON 对象字符串。"
        val destination = item.entry.adapter?.destination ?: item.entry.endpoint ?: "本机 Termux · $SEQUENTIAL_PACKAGE\n每次独立运行，结束后清空步骤历史。"
        val approval = AbilityConfirmation("向 ${item.entry.title} 发送？", "$destination\n\n工具 $name\n\n$arguments", "仅本次允许")
        if (!confirm(approval) || !current()) return MCP_CANCELLED
        return abilities.callMcp(item, name, arguments, workspace, ::current)
    }
}
