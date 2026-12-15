package org.agent567.android.domain.ability

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** APK-owned adapters. A catalog can describe a service, but cannot choose code, paths or hosts. */
internal enum class PhoneMcp(
    val id: String,
    val version: String,
    val digest: String,
    val label: String,
    val detail: String,
    val destination: String,
    val credential: String? = null,
) {
    Time(
        "mcp:time", "2026.12.5", "c292305a44a7859b962ff3baaed563b395f40c926147df3e76306db2b18b6dc8",
        "手机本地 · 离线", "在手机上查询当前时间、换算时区。使用系统时钟和时区数据。", "手机本地 · 系统时钟",
    ),
    Files(
        "mcp:filesystem", "2.4.3", "d9c0d596fe0a32d2e76f33de48e75525c178874d019dd60ad8a7813528e07fd3",
        "手机项目 · 文件", "列目录、读取和写入文本。只访问当前对话绑定的手机项目。写入还需在工作台允许 AI 写入。", "当前对话绑定的手机项目",
    ),
    Git(
        "mcp:git", "2026.12.11", "d4da28de74f7ae008a7f79e23b5444a6ac889e4e70c449bc934e28e30e2b9eba",
        "手机项目 · Termux", "查看项目的 Git 状态。请绑定共享目录中的 Git 项目，在 Termux 安装 Git，并在工作台允许 AI 执行项目命令。", "手机 Termux · 当前项目的 Git 状态",
    ),
    Memory(
        "mcp:memory", "2.2.3", "edc90804f9a6489300f90b31d73792f932893569d93f139865ee022b697871d6",
        "手机本地 · 加密存储", "在手机上管理实体、事实和关系。同一账号的对话共享这些记忆，移除时一并删除。", "手机本地 · 当前账号的记忆库",
    ),
    GitHub(
        "mcp:github", "1.0.0", "a4c8071d843979dd8c71b82f10fb6fdcc0834ed9a0787449b890729529ec5880",
        "GitHub 官方服务 · 只读", "在 GitHub 创建仅允许所需仓库读取权限的个人访问令牌。连接时会验证令牌并获取只读工具，可用工具取决于账号权限。",
        "https://api.githubcopilot.com/mcp/", "GitHub 个人访问令牌",
    ),
    Brave(
        "mcp:brave-search", "2.2.0", "80346dedd2b6e9a0381a213b6d9d43b3ab20c8f7a5c64781c8f7e31a58832c54",
        "手机直连 · 网页搜索", "使用 Brave Search API 的网页搜索。配置时只保存密钥，首次搜索时验证。搜索会消耗你的 Brave API 配额。",
        "https://api.search.brave.com/res/v1/web/search", "Brave Search API Key",
    );

    fun matches(version: String, source: JsonObject, metadata: JsonObject): Boolean {
        val authentication = when (this) {
            GitHub -> "credentials"
            Brave -> "api-key"
            else -> "none"
        }
        val runtime = if (this == GitHub) "streamable-http" else "stdio"
        val slug = id.substringAfter(':')
        if (this.version != version || source.text("path") != "mcps/$slug" || source.text("contentSha256") != digest ||
            metadata.text("runtimeMode") != runtime || metadata.text("authentication") != authentication ||
            metadata["installable"] != JsonPrimitive(true)) return false
        // The reviewed GitHub and Brave entries have no upstream repository mapping.
        if (credential != null) return "repository" !in source && "upstreamPath" !in source
        return source.text("repository") == "modelcontextprotocol/servers" && source.text("upstreamPath") == "src/$slug"
    }
}
