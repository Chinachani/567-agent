package org.agent567.android.domain.workspace

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.Transient

/** Project templates available without a computer or an external runtime. */
@Serializable
enum class WorkspaceTemplate(
    val displayName: String,
    val description: String,
) {
    Html("HTML 页面", "单页 HTML、CSS 和 JavaScript"),
    H5("H5 应用", "适合手机屏幕的 HTML5 起始项目"),
    Php("PHP 网站", "PHP 页面骨架，可交给电脑或 Termux 运行"),
    Node("Node 服务", "轻量 Node HTTP 服务，可在 Termux 或电脑运行"),
    Android("Android App", "原生 Kotlin 项目，可通过 Termux 构建调试 APK"),
    MiniProgram("小程序", "通用小程序页面和样式草稿"),
    Blank("空白项目", "仅含 AGENTS.md 项目说明，适合插件、脚本和自定义格式"),
}

@Serializable
data class LocalWorkspaceProject(
    val id: String,
    val name: String,
    val template: WorkspaceTemplate,
    val createdAtEpochMs: Long,
    val updatedAtEpochMs: Long,
    // The file system supplies this name. A project file must never redirect access to another folder.
    @Transient val directoryName: String = id,
)

internal fun nextProjectDirectory(name: String, occupied: Collection<String>): String {
    val base = name.trim().replace(Regex("\\s+"), " ")
        .replace(Regex("""[\p{Cc}/\\:*?"<>|]"""), "_")
        .take(80).trimEnd { it.isHighSurrogate() }.trim(' ', '.')
        .ifBlank { "未命名项目" }
    val taken = occupied.mapTo(mutableSetOf()) { it.lowercase() }
    var candidate = base
    var index = 2
    while (candidate.lowercase() in taken) candidate = "$base (${index++})"
    return candidate
}

data class LocalWorkspaceFile(
    val path: String,
    val sizeBytes: Long,
)

// Editable text also crosses Android's autofill and saved-state boundaries.
internal fun String.exceedsEditorLimit(): Boolean {
    if (length > 64 * 1024) return true
    var lines = 1
    for (i in indices) {
        if (this[i] == '\n' || (this[i] == '\r' && getOrNull(i + 1) != '\n')) {
            if (++lines > 2048) return true
        }
    }
    return false
}
internal const val MAX_PREVIEW_BYTES = 1024 * 1024

data class WorkspaceEditorFile(val text: String, val readOnlyReason: String? = null)

internal fun editorText(text: String): WorkspaceEditorFile = when {
    '\u0000' in text -> WorkspaceEditorFile("", "二进制文件，已启用只读预览。")
    text.exceedsEditorLimit() -> WorkspaceEditorFile(text, "长文本已切换为分段只读预览。")
    else -> WorkspaceEditorFile(text)
}

interface LocalWorkspaceRepository {
    val projects: StateFlow<List<LocalWorkspaceProject>>
    val externalRootUri: StateFlow<String?>

    suspend fun refresh()

    suspend fun createProject(name: String, template: WorkspaceTemplate): LocalWorkspaceProject

    suspend fun listFiles(projectId: String): List<LocalWorkspaceFile>

    suspend fun readFile(projectId: String, path: String): String?

    suspend fun readForEditor(projectId: String, path: String): WorkspaceEditorFile? =
        readFile(projectId, path)?.let(::editorText)

    /** Reads an execution log created by the local Termux bridge. */
    suspend fun readExecutionLog(projectId: String, runId: String): String?

    suspend fun writeFile(projectId: String, path: String, content: String)

    suspend fun deleteProject(projectId: String)

    /** Persists a user-selected SAF tree and moves future project I/O to that tree. */
    suspend fun attachExternalRoot(uri: String)

    suspend fun clearExternalRoot()
}

/** Host-test and preview implementation. Production Android wiring uses private app storage. */
class InMemoryLocalWorkspaceRepository : LocalWorkspaceRepository {
    private val projectData = linkedMapOf<String, MutableMap<String, String>>()
    private val _projects = MutableStateFlow<List<LocalWorkspaceProject>>(emptyList())
    override val projects: StateFlow<List<LocalWorkspaceProject>> = _projects.asStateFlow()
    private val _externalRootUri = MutableStateFlow<String?>(null)
    override val externalRootUri: StateFlow<String?> = _externalRootUri.asStateFlow()

    override suspend fun refresh() = Unit

    override suspend fun createProject(name: String, template: WorkspaceTemplate): LocalWorkspaceProject {
        val now = nowEpochMs()
        val directory = nextProjectDirectory(name, _projects.value.map { it.directoryName })
        val project = LocalWorkspaceProject(newProjectId(), directory, template, now, now, directory)
        projectData[project.id] = project.templateFiles().toMutableMap()
        _projects.value = _projects.value + project
        return project
    }

    override suspend fun listFiles(projectId: String): List<LocalWorkspaceFile> =
        projectData[projectId].orEmpty().map { (path, content) -> LocalWorkspaceFile(path, content.encodeToByteArray().size.toLong()) }.sortedBy { it.path }

    override suspend fun readFile(projectId: String, path: String): String? = projectData[projectId]?.get(path)

    override suspend fun readExecutionLog(projectId: String, runId: String): String? = null

    override suspend fun writeFile(projectId: String, path: String, content: String) {
        requireValidWorkspacePath(path)
        require(content.length <= MAX_WORKSPACE_FILE_CHARS) { "文件超过手机编辑上限" }
        val files = projectData[projectId] ?: error("项目不存在")
        files[path] = content
        touchProject(projectId)
    }

    override suspend fun deleteProject(projectId: String) {
        projectData.remove(projectId)
        _projects.value = _projects.value.filterNot { it.id == projectId }
    }

    override suspend fun attachExternalRoot(uri: String) {
        require(uri.startsWith("content://")) { "项目目录授权无效" }
        _externalRootUri.value = uri
    }

    override suspend fun clearExternalRoot() {
        _externalRootUri.value = null
    }

    private fun touchProject(projectId: String) {
        val now = nowEpochMs()
        _projects.value = _projects.value.map { if (it.id == projectId) it.copy(updatedAtEpochMs = now) else it }
    }

    private fun newProjectId(): String = "project-${nowEpochMs()}-${_projects.value.size}"
}

expect fun createPlatformLocalWorkspaceRepository(): LocalWorkspaceRepository

internal const val MAX_WORKSPACE_FILE_CHARS = 2_000_000
internal const val MAX_WORKSPACE_PROJECT_FILES = 200

internal fun requireValidWorkspacePath(path: String) {
    require(
        path.isNotBlank() &&
            path.length <= 240 &&
            !path.startsWith('/') &&
            !path.contains('\\') &&
            !path.contains('\u0000'),
    ) { "文件路径无效" }
    val segments = path.split('/')
    require(segments.all { segment ->
        segment.isNotBlank() &&
            segment != "." &&
            segment != ".." &&
            segment.length <= 120 &&
            segment != ".agent567-project.json" &&
            segment != ".567agent" &&
            !segment.endsWith(".tmp")
    }) { "文件路径无效" }
}

internal fun requireValidExecutionRunId(runId: String) {
    require(runId.matches(Regex("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}"))) { "运行记录标识无效" }
}

internal fun LocalWorkspaceProject.templateFiles(): Map<String, String> = when (template) {
    WorkspaceTemplate.Blank -> mapOf(
        "AGENTS.md" to """
# 项目说明

在这里写下项目用途、目标平台、格式要求和验证方法。也可以直接在对话里告诉助理。

## 给助理的约定

- 先查看已有文件和用户提供的示例。按目标平台的规范确定目录、文件后缀、入口和清单。缺少关键格式信息时，先询问用户。
- 只创建任务需要的文件，沿用用户指定的名称和格式。插件需要打包时，按宿主要求选择交付文件。
- 在已授权的范围内检查环境、运行或验证项目。交付时说明入口文件、使用步骤和实际验证结果。
""".trimIndent() + "\n",
    )
    WorkspaceTemplate.Html -> mapOf(
        "index.html" to htmlIndex("我的页面", "style.css", "app.js"),
        "style.css" to baseCss(),
        "app.js" to "document.querySelector('#app').textContent = '从手机开始编辑吧';\n",
    )
    WorkspaceTemplate.H5 -> mapOf(
        "index.html" to htmlIndex("我的 H5 应用", "style.css", "app.js"),
        "style.css" to baseCss() + "\nbody { min-height: 100dvh; }\n",
        "app.js" to "document.querySelector('#app').addEventListener('click', () => alert('你好，H5！'));\n",
    )
    WorkspaceTemplate.Php -> mapOf(
        "index.php" to "<?php\n${'$'}title = '我的 PHP 页面';\n?>\n<!doctype html>\n<html lang=\"zh-CN\">\n<head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title><?= htmlspecialchars(${ '$' }title) ?></title></head>\n<body><h1><?= htmlspecialchars(${ '$' }title) ?></h1><p>请在 PHP 运行时中预览这个项目。</p></body>\n</html>\n",
        "README.md" to "# PHP 项目\n\n安装 PHP 后，在工作台「运行」中执行 `php -S 127.0.0.1:8080 -t .`，点击「预览本机服务」查看页面。切换应用后网页无响应时，请将 Termux 的省电策略设为「无限制」。\n",
    )
    WorkspaceTemplate.Node -> mapOf(
        "package.json" to "{\n  \"name\": \"mobile-node-app\",\n  \"private\": true,\n  \"type\": \"module\",\n  \"scripts\": {\"start\": \"node server.js\"}\n}\n",
        "server.js" to "import { createServer } from 'node:http';\n\nconst server = createServer((_request, response) => {\n  response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });\n  response.end('这是从 567 Agent 手机上创建的 Node 服务\\n');\n});\n\nserver.listen(3000, '127.0.0.1', () => console.log('Node service listening on http://127.0.0.1:3000'));\n",
        "README.md" to "# Node 服务\n\n安装 Node 后，在工作台「运行」中执行 `node server.js`，点击「预览本机服务」访问 3000 端口。切换应用后网页无响应时，请将 Termux 的省电策略设为「无限制」。\n",
    )
    WorkspaceTemplate.Android -> mapOf(
        APK_BUILD_SCRIPT to ANDROID_DEBUG_BUILDER,
        "README.md" to """# Android App

## 手机构建调试 APK

适用于当前单模块 Kotlin 模板、Android 系统 API、资源和 assets。拓展依赖、插件、Java 源码或发布签名请使用 Gradle。

1. 在 Termux 安装工具：`$APK_INSTALL_TOOLS`。
2. 在工作台「运行」填入 `$APK_BUILD_COMMAND` 并确认执行。首次构建从 Google 和 Maven Central 下载约 68 MB 的 Android SDK 平台和 Kotlin 依赖，校验后缓存。
3. 确认构建成功，在「运行」核对 `$APK_OUTPUT` 的大小和修改时间，点击「安装 APK」并在系统中确认。首次如需允许此来源安装应用，授权后返回并再次点击「安装 APK」。

构建失败时，输出位置可能仍有旧包。调试签名保存在 Termux 的 `~/.567agent/android`，清除 Termux 数据会丢失签名。

## Gradle 构建

使用 JDK 17 或 21、Gradle 9.1.0 和 Android SDK 36（含 Build Tools 36.0.0）。设置 `ANDROID_HOME` 指向 SDK。

```bash
gradle --version
gradle assembleDebug
```

两种构建方式的调试签名可能不同。更新已安装的应用时请沿用原来的签名。
""".trimIndent() + "\n",
        "settings.gradle.kts" to """import org.gradle.api.initialization.resolve.RepositoriesMode

pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "mobile-android-app"
include(":app")
""".trimIndent() + "\n",
        "build.gradle.kts" to """plugins {
    id("com.android.application") version "9.0.1" apply false
}
""".trimIndent() + "\n",
        "gradle.properties" to """org.gradle.jvmargs=-Xmx2048m -Dfile.encoding=UTF-8
android.useAndroidX=true
kotlin.code.style=official
""".trimIndent() + "\n",
        "app/build.gradle.kts" to """plugins {
    id("com.android.application")
}

android {
    namespace = "com.example.mobileapp"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.example.mobileapp.p${id.removePrefix("project-").filter { it in '0'..'9' || it in 'a'..'f' }}"
        minSdk = 24
        targetSdk = 36
        versionCode = 1
        versionName = "1.0"
    }
}
""".trimIndent() + "\n",
        "app/src/main/AndroidManifest.xml" to """<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application
        android:theme="@style/AppTheme"
        android:label="Mobile App">
        <activity
            android:name=".MainActivity"
            android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
""".trimIndent() + "\n",
        "app/src/main/java/com/example/mobileapp/MainActivity.kt" to """package com.example.mobileapp

import android.app.Activity
import android.os.Bundle
import android.widget.TextView

class MainActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(TextView(this).apply {
            text = "这是从 567 Agent 手机上创建的 Android App"
            textSize = 20f
            setPadding(48, 48, 48, 48)
        })
    }
}
""".trimIndent() + "\n",
        "app/src/main/res/values/styles.xml" to """<resources>
    <style name="AppTheme" parent="android:style/Theme.Material.Light.NoActionBar">
        <item name="android:fontFamily">sans</item>
        <item name="android:colorAccent">#6750A4</item>
    </style>
</resources>
""".trimIndent() + "\n",
    )
    WorkspaceTemplate.MiniProgram -> mapOf(
        "pages/index/index.wxml" to "<view class=\"page\"><text>我的小程序</text></view>\n",
        "pages/index/index.wxss" to ".page { padding: 32rpx; }\n",
        "pages/index/index.js" to "Page({ data: { title: '我的小程序' } });\n",
        "README.md" to "# 小程序草稿\n\n可在手机上编辑页面和逻辑，导出后使用对应平台工具构建。\n",
    )
}

private fun htmlIndex(title: String, css: String, js: String): String =
    "<!doctype html>\n<html lang=\"zh-CN\">\n<head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>$title</title><link rel=\"stylesheet\" href=\"$css\"></head>\n<body><main id=\"app\"><h1>$title</h1><p>在 567 Agent 手机上继续编辑。</p></main><script src=\"$js\"></script></body>\n</html>\n"

private fun baseCss(): String = "* { box-sizing: border-box; }\nbody { margin: 0; padding: 24px; font-family: sans-serif; color: #202124; background: #f6f7f9; }\nmain { max-width: 720px; margin: 10vh auto; padding: 28px; border-radius: 20px; background: white; box-shadow: 0 8px 28px #00000012; }\n"

private fun nowEpochMs(): Long = kotlin.time.Clock.System.now().toEpochMilliseconds()
