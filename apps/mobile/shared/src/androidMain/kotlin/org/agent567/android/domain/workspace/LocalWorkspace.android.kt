package org.agent567.android.domain.workspace

import android.content.Context
import android.net.Uri
import androidx.documentfile.provider.DocumentFile
import androidx.core.content.FileProvider
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.File
import java.io.OutputStream
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.agent567.android.core.net.Agent567Json

object LocalWorkspaceFileSystem {
    @Volatile private var appContext: Context? = null

    fun initialize(context: Context) {
        appContext = context.applicationContext
    }

    fun directory(): File? = appContext?.filesDir?.let { File(it, "local-workspaces") }

    fun context(): Context? = appContext

    fun externalRootUri(): String? = appContext?.getSharedPreferences("local-workspaces", Context.MODE_PRIVATE)
        ?.getString("external-root-uri", null)

    fun setExternalRootUri(uri: String?): Boolean {
        return appContext?.getSharedPreferences("local-workspaces", Context.MODE_PRIVATE)
            ?.edit()
            ?.putString("external-root-uri", uri)
            ?.commit()
            ?: false
    }
}

actual fun createPlatformLocalWorkspaceRepository(): LocalWorkspaceRepository =
    LocalWorkspaceFileSystem.directory()?.let(::AndroidLocalWorkspaceRepository) ?: InMemoryLocalWorkspaceRepository()

internal data class WorkspaceApk(val uri: String, val sizeBytes: Long, val modifiedAt: Long)

internal interface WorkspaceApkSource {
    suspend fun findApk(treeUri: String, project: LocalWorkspaceProject): WorkspaceApk?
    suspend fun copyApk(treeUri: String, project: LocalWorkspaceProject, expected: WorkspaceApk, output: OutputStream): String
}

internal fun LocalWorkspaceProject.matchesApkProject(expected: LocalWorkspaceProject): Boolean =
    template == WorkspaceTemplate.Android && expected.template == template &&
        id == expected.id && directoryName == expected.directoryName && createdAtEpochMs == expected.createdAtEpochMs

internal class AndroidLocalWorkspaceRepository(
    private val root: File,
) : LocalWorkspaceRepository, WorkspaceApkSource {
    private val lock = Mutex()
    private val _projects = MutableStateFlow<List<LocalWorkspaceProject>>(emptyList())
    override val projects: StateFlow<List<LocalWorkspaceProject>> = _projects.asStateFlow()
    private val _externalRootUri = MutableStateFlow(LocalWorkspaceFileSystem.externalRootUri())
    override val externalRootUri: StateFlow<String?> = _externalRootUri.asStateFlow()

    override suspend fun refresh() = withContext(Dispatchers.IO) {
        lock.withLock {
            val document = externalRoot()
            if (document == null) refreshPrivateProjects()
            else _projects.value = loadExternalProjects(document)
        }
    }

    override suspend fun createProject(name: String, template: WorkspaceTemplate): LocalWorkspaceProject = withContext(Dispatchers.IO) {
        lock.withLock {
            externalRoot()?.let { return@withLock createExternalProject(it, name, template) }
            root.mkdirs()
            val id = "project-${UUID.randomUUID()}"
            val directory = nextProjectDirectory(name, root.list().orEmpty().toList())
            val projectDir = File(root, directory)
            check(projectDir.mkdir()) { "无法创建本地项目目录" }
            val now = System.currentTimeMillis()
            val project = LocalWorkspaceProject(id, directory, template, now, now, directory)
            try {
                project.templateFiles().forEach { (path, content) -> writeFileWithin(projectDir, path, content) }
                writeMetadata(projectDir, project)
            } catch (error: Throwable) {
                projectDir.deleteRecursively()
                throw error
            }
            _projects.value = (_projects.value + project).sortedByDescending { it.updatedAtEpochMs }
            project
        }
    }

    override suspend fun listFiles(projectId: String): List<LocalWorkspaceFile> = withContext(Dispatchers.IO) {
        lock.withLock {
            externalRoot()?.let { return@withLock listExternalFiles(it, projectId) }
            val projectDir = projectDirectory(projectId)
            val result = mutableListOf<LocalWorkspaceFile>()
            collectFiles(projectDir, projectDir, result)
            result.sortedBy { it.path }
        }
    }

    override suspend fun readFile(projectId: String, path: String): String? = withContext(Dispatchers.IO) {
        lock.withLock {
            externalRoot()?.let { return@withLock readExternalFile(it, projectId, path) }
            val file = resolveFile(projectId, path) ?: return@withLock null
            if (!file.isFile || file.length() > MAX_WORKSPACE_FILE_CHARS * 4L) return@withLock null
            runCatching { file.inputStream().use { it.readWorkspaceText() } }.getOrNull()
        }
    }

    override suspend fun readForEditor(projectId: String, path: String) = withContext(Dispatchers.IO) {
        lock.withLock {
            val tree = externalRoot()
            val input = if (tree == null) {
                resolveFile(projectId, path)?.takeIf { it.isFile }?.inputStream()
            } else {
                val folder = externalProject(tree, projectId) ?: return@withLock null
                val file = externalFile(folder, path, strict = true)?.takeIf { it.isFile } ?: return@withLock null
                LocalWorkspaceFileSystem.context()?.contentResolver?.openInputStream(file.uri)
            }
            input?.use { it.readEditorPreview(path) }
        }
    }

    suspend fun previewUri(projectId: String, path: String): Uri = withContext(Dispatchers.IO) {
        lock.withLock {
            val tree = externalRoot()
            if (tree != null) {
                val folder = requireNotNull(externalProject(tree, projectId))
                return@withLock requireNotNull(externalFile(folder, path, strict = true)?.takeIf { it.isFile }).uri
            }
            val file = requireNotNull(resolveFile(projectId, path)?.takeIf { it.isFile })
            val context = requireNotNull(LocalWorkspaceFileSystem.context())
            FileProvider.getUriForFile(context, "${context.packageName}.attachments", file)
        }
    }

    override suspend fun readExecutionLog(projectId: String, runId: String): String? = withContext(Dispatchers.IO) {
        lock.withLock {
            requireValidExecutionRunId(runId)
            externalRoot()?.let { return@withLock readExternalExecutionLog(it, projectId, runId) }
            val file = File(projectDirectory(projectId), ".567agent/runs/$runId.log")
            if (!file.isFile) return@withLock null
            runCatching {
                file.inputStream().use { it.readTailBounded(EXECUTION_LOG_MAX_BYTES.toInt(), file.length()).toString(Charsets.UTF_8) }
            }.getOrNull()
        }
    }

    override suspend fun writeFile(projectId: String, path: String, content: String) = withContext(Dispatchers.IO) {
        lock.withLock {
            externalRoot()?.let { return@withLock writeExternalFile(it, projectId, path, content) }
            require(content.length <= MAX_WORKSPACE_FILE_CHARS) { "文件超过手机编辑上限" }
            val projectDir = projectDirectory(projectId)
            val file = resolveFile(projectId, path) ?: error("文件路径无效")
            val existing = listFilesUnlocked(projectDir).any { it.path == path }
            if (!existing && listFilesUnlocked(projectDir).size >= MAX_WORKSPACE_PROJECT_FILES) error("项目文件数量超过上限")
            writeFileWithin(projectDir, path, content)
            val current = _projects.value.firstOrNull { it.id == projectId } ?: readMetadata(projectDir) ?: error("项目不存在")
            val updated = current.copy(updatedAtEpochMs = System.currentTimeMillis())
            writeMetadata(projectDir, updated)
            _projects.value = _projects.value.map { if (it.id == projectId) updated else it }.sortedByDescending { it.updatedAtEpochMs }
        }
    }

    override suspend fun deleteProject(projectId: String) = withContext(Dispatchers.IO) {
        lock.withLock {
            externalRoot()?.let { rootDocument ->
                check(externalProject(rootDocument, projectId)?.delete() == true) { "无法删除项目，请刷新后重试" }
                _projects.value = _projects.value.filterNot { it.id == projectId }
                return@withLock
            }
            check(projectDirectory(projectId).deleteRecursively()) { "无法删除项目，请刷新后重试" }
            _projects.value = _projects.value.filterNot { it.id == projectId }
        }
    }

    override suspend fun attachExternalRoot(uri: String) = withContext(Dispatchers.IO) {
        lock.withLock {
            require(uri.startsWith("content://")) { "项目目录授权无效" }
            val parsed = Uri.parse(uri)
            val context = requireNotNull(LocalWorkspaceFileSystem.context())
            val document = DocumentFile.fromTreeUri(context, parsed)
            require(document?.isDirectory == true && document.canWrite()) { "请选择可写的项目目录" }
            require(context.contentResolver.persistedUriPermissions.any { permission ->
                permission.uri == parsed && permission.isReadPermission && permission.isWritePermission
            }) { "项目目录授权未能持久化，请重新选择目录" }
            val oldUri = _externalRootUri.value
            require(LocalWorkspaceFileSystem.setExternalRootUri(uri)) { "无法保存项目目录授权，请检查设备存储空间" }
            try {
                _externalRootUri.value = uri
                _projects.value = loadExternalProjects(document)
            } catch (error: Throwable) {
                LocalWorkspaceFileSystem.setExternalRootUri(oldUri)
                _externalRootUri.value = oldUri
                throw error
            }
            oldUri?.takeIf { it != uri }?.let(::releasePersistedPermission)
            Unit
        }
    }

    override suspend fun clearExternalRoot() = withContext(Dispatchers.IO) {
        lock.withLock {
            val oldUri = _externalRootUri.value
            require(LocalWorkspaceFileSystem.setExternalRootUri(null)) { "无法保存目录切换，请检查设备存储空间" }
            _externalRootUri.value = null
            oldUri?.let(::releasePersistedPermission)
            refreshPrivateProjects()
        }
    }

    private fun refreshPrivateProjects() {
        root.mkdirs()
        _projects.value = root.listFiles()
            .orEmpty()
            .filter { it.isDirectory && it.canonicalFile.parentFile == root.canonicalFile }
            .mapNotNull(::readMetadata)
            .orderedProjects()
    }

    private fun externalRoot(): DocumentFile? {
        val uri = _externalRootUri.value ?: return null
        val context = LocalWorkspaceFileSystem.context() ?: return null
        val document = DocumentFile.fromTreeUri(context, Uri.parse(uri))
        require(document?.isDirectory == true && document.canWrite()) {
            "共享项目目录授权已失效，请重新选择目录或切回应用内项目"
        }
        return document
    }

    private fun loadExternalProjects(rootDocument: DocumentFile): List<LocalWorkspaceProject> = rootDocument
        .listFiles()
        .filter { it.isDirectory }
        .mapNotNull { readExternalMetadata(it) }
        .orderedProjects()

    private fun List<LocalWorkspaceProject>.orderedProjects(): List<LocalWorkspaceProject> {
        val ids = mutableSetOf<String>()
        require(all { ids.add(it.id) }) { "发现相同项目的多个副本，请将副本移出项目目录后刷新" }
        return sortedByDescending { it.updatedAtEpochMs }
    }

    private fun createExternalProject(rootDocument: DocumentFile, name: String, template: WorkspaceTemplate): LocalWorkspaceProject {
        val id = "project-${UUID.randomUUID()}"
        val occupied = rootDocument.listFiles().mapNotNull { it.name }
        val directory = nextProjectDirectory(name, occupied)
        val projectDocument = requireNotNull(rootDocument.createDirectory(directory)) { "无法创建 SAF 项目目录" }
        val actualName = requireNotNull(projectDocument.name) { "无法读取项目文件夹名称" }
        check(occupied.none { it.equals(actualName, ignoreCase = true) } && projectDocument.listFiles().isEmpty()) {
            "项目目录已存在，请刷新后重试"
        }
        val now = System.currentTimeMillis()
        val project = LocalWorkspaceProject(id, actualName, template, now, now, actualName)
        try {
            project.templateFiles().forEach { (path, content) -> writeExternalContent(projectDocument, path, content) }
            writeExternalMetadata(projectDocument, project)
        } catch (error: Throwable) {
            projectDocument.delete()
            throw error
        }
        _projects.value = (_projects.value + project).sortedByDescending { it.updatedAtEpochMs }
        return project
    }

    private fun directoryName(projectId: String): String {
        require(projectId.matches(PROJECT_ID)) { "项目标识无效" }
        return _projects.value.singleOrNull { it.id == projectId }?.directoryName ?: error("项目不存在，请刷新后重试")
    }

    private fun externalProject(rootDocument: DocumentFile, projectId: String): DocumentFile? {
        val project = rootDocument.findFile(directoryName(projectId)) ?: return null
        return project.takeIf { it.isDirectory && readExternalMetadata(it)?.id == projectId }
    }

    suspend fun sharedProjectDirectory(treeUri: String, projectId: String): String? = withContext(Dispatchers.IO) {
        lock.withLock {
            if (treeUri != _externalRootUri.value || _projects.value.none { it.id == projectId }) return@withLock null
            externalRoot()?.let { externalProject(it, projectId)?.name }
        }
    }

    private fun apkProject(treeUri: String, project: LocalWorkspaceProject): DocumentFile {
        check(treeUri == _externalRootUri.value && project.id.matches(PROJECT_ID) &&
            _projects.value.singleOrNull { it.id == project.id }?.matchesApkProject(project) == true) {
            "项目目录已变化，请刷新后重试"
        }
        val folder = externalRoot()?.uniqueChild(project.directoryName)
        check(folder != null && folder.isDirectory) { "项目文件夹不存在，请刷新工作台" }
        check(readExternalMetadata(folder, strict = true)?.matchesApkProject(project) == true) {
            "项目元数据已变化，请刷新工作台"
        }
        return folder
    }

    private fun DocumentFile.uniqueChild(name: String): DocumentFile? {
        val matches = listFiles().filter { it.name == name }
        check(matches.size <= 1) { "共享目录中存在同名文件，请整理后刷新" }
        return matches.singleOrNull()
    }

    private fun DocumentFile.apkInfo() = externalFile(this, APK_OUTPUT, strict = true)?.takeIf { it.isFile }?.let {
        WorkspaceApk(it.uri.toString(), it.length(), it.lastModified())
    }

    override suspend fun findApk(treeUri: String, project: LocalWorkspaceProject): WorkspaceApk? = withContext(Dispatchers.IO) {
        lock.withLock { apkProject(treeUri, project).apkInfo() }
    }

    override suspend fun copyApk(
        treeUri: String,
        project: LocalWorkspaceProject,
        expected: WorkspaceApk,
        output: OutputStream,
    ): String = withContext(Dispatchers.IO) {
        lock.withLock {
            val folder = apkProject(treeUri, project)
            val apk = folder.apkInfo() ?: error("未找到调试 APK，请重新构建")
            check(apk == expected) { "APK 已变化，请刷新后重新确认" }
            val resolver = requireNotNull(LocalWorkspaceFileSystem.context()).contentResolver
            fun applicationId(folder: DocumentFile): String {
                val config = externalFile(folder, "app/build.gradle.kts", strict = true)?.takeIf { it.isFile }
                    ?: error("找不到 app/build.gradle.kts")
                val bytes = resolver.openInputStream(config.uri)?.use { it.readBounded(256 * 1024, strict = true) }
                    ?: error("无法读取 app/build.gradle.kts")
                return workspaceApplicationId(bytes.toString(Charsets.UTF_8))
            }
            val packageName = applicationId(folder)
            resolver.openInputStream(Uri.parse(apk.uri))?.use { it.copyWorkspaceApk(output, apk.sizeBytes) }
                ?: error("无法读取调试 APK，请刷新后重试")
            currentCoroutineContext().ensureActive()
            val latest = apkProject(treeUri, project)
            check(latest.apkInfo() == apk && applicationId(latest) == packageName) {
                "复制期间项目或 APK 已变化，请刷新后重试"
            }
            packageName
        }
    }

    private fun externalFile(project: DocumentFile, path: String, strict: Boolean = false): DocumentFile? {
        requireValidWorkspacePath(path)
        fun DocumentFile.child(name: String) = if (strict) uniqueChild(name) else findFile(name)
        var current = project
        val segments = path.split('/')
        segments.dropLast(1).forEach { segment ->
            current = current.child(segment)?.takeIf { it.isDirectory } ?: return null
        }
        return current.child(segments.last())
    }

    private fun listExternalFiles(rootDocument: DocumentFile, projectId: String): List<LocalWorkspaceFile> {
        val project = externalProject(rootDocument, projectId) ?: error("项目不存在")
        val result = mutableListOf<LocalWorkspaceFile>()
        collectExternalFiles(project, "", result)
        return result.sortedBy { it.path }
    }

    private fun collectExternalFiles(directory: DocumentFile, prefix: String, result: MutableList<LocalWorkspaceFile>) {
        if (result.size >= MAX_WORKSPACE_PROJECT_FILES) return
        directory.listFiles().forEach { child ->
            if (child.name == METADATA_FILE || child.name == ".567agent" || result.size >= MAX_WORKSPACE_PROJECT_FILES) return@forEach
            val path = if (prefix.isBlank()) child.name.orEmpty() else "$prefix/${child.name.orEmpty()}"
            if (path.length > 240 || path.isBlank()) return@forEach
            if (child.isDirectory) collectExternalFiles(child, path, result)
            else result += LocalWorkspaceFile(path, child.length())
        }
    }

    private fun readExternalFile(rootDocument: DocumentFile, projectId: String, path: String): String? {
        val project = externalProject(rootDocument, projectId) ?: return null
        val file = externalFile(project, path) ?: return null
        if (!file.isFile || file.length() > MAX_WORKSPACE_FILE_CHARS * 4L) return null
        val resolver = LocalWorkspaceFileSystem.context()?.contentResolver ?: return null
        return runCatching {
            resolver.openInputStream(file.uri)?.use { it.readWorkspaceText() }
        }.getOrNull()
    }

    private fun readExternalExecutionLog(rootDocument: DocumentFile, projectId: String, runId: String): String? {
        val project = externalProject(rootDocument, projectId) ?: return null
        val file = project.findFile(".567agent")?.findFile("runs")?.findFile("$runId.log") ?: return null
        if (!file.isFile) return null
        val resolver = LocalWorkspaceFileSystem.context()?.contentResolver ?: return null
        return runCatching {
            resolver.openInputStream(file.uri)?.use { input ->
                input.readTailBounded(EXECUTION_LOG_MAX_BYTES.toInt(), file.length()).toString(Charsets.UTF_8)
            }
        }.getOrNull()
    }

    private fun writeExternalFile(rootDocument: DocumentFile, projectId: String, path: String, content: String) {
        require(content.length <= MAX_WORKSPACE_FILE_CHARS) { "文件超过手机编辑上限" }
        val project = externalProject(rootDocument, projectId) ?: error("项目不存在")
        val existing = externalFile(project, path)
        if (existing == null && listExternalFiles(rootDocument, projectId).size >= MAX_WORKSPACE_PROJECT_FILES) error("项目文件数量超过上限")
        val current = _projects.value.first { it.id == projectId }
        writeExternalContent(project, path, content, existing)
        val updated = current.copy(updatedAtEpochMs = System.currentTimeMillis())
        writeExternalMetadata(project, updated)
        _projects.value = _projects.value.map { if (it.id == projectId) updated else it }.sortedByDescending { it.updatedAtEpochMs }
    }

    private fun writeExternalContent(project: DocumentFile, path: String, content: String, existing: DocumentFile? = null) {
        requireValidWorkspacePath(path)
        val segments = path.split('/')
        var parent = project
        segments.dropLast(1).forEach { segment ->
            parent = parent.findFile(segment)?.takeIf { it.isDirectory }
                ?: requireNotNull(parent.createDirectory(segment))
        }
        val name = segments.last()
        val target = existing ?: requireNotNull(parent.createFile("application/octet-stream", name)) { "无法创建 SAF 文件" }
        require(target.isFile) { "目标路径是目录，无法写入文件" }
        val resolver = requireNotNull(LocalWorkspaceFileSystem.context()).contentResolver
        resolver.openOutputStream(target.uri, "wt")?.use { output -> output.write(content.toByteArray(Charsets.UTF_8)) }
            ?: error("无法写入 SAF 文件")
    }

    private fun readExternalMetadata(project: DocumentFile, strict: Boolean = false): LocalWorkspaceProject? = runCatching {
        val file = if (strict) project.uniqueChild(METADATA_FILE) else project.findFile(METADATA_FILE)
        if (file == null || (strict && !file.isFile)) return@runCatching null
        val resolver = requireNotNull(LocalWorkspaceFileSystem.context()).contentResolver
        val raw = resolver.openInputStream(file.uri)?.use { it.readBounded(256 * 1024, strict).toString(Charsets.UTF_8) } ?: return@runCatching null
        decodeProject(raw, requireNotNull(project.name))
    }.getOrNull()

    private fun writeExternalMetadata(project: DocumentFile, value: LocalWorkspaceProject) {
        val existing = project.findFile(METADATA_FILE)
        val file = existing ?: requireNotNull(project.createFile("application/json", METADATA_FILE))
        val resolver = requireNotNull(LocalWorkspaceFileSystem.context()).contentResolver
        resolver.openOutputStream(file.uri, "wt")?.use { it.write(Agent567Json.encodeToString(value).toByteArray(Charsets.UTF_8)) }
            ?: error("无法写入项目元数据")
    }

    private fun projectDirectory(projectId: String): File {
        val project = File(root, directoryName(projectId)).canonicalFile
        require(project.parentFile == root.canonicalFile && project.isDirectory && readMetadata(project)?.id == projectId) {
            "项目目录已变化，请刷新后重试"
        }
        return project
    }

    private fun resolveFile(projectId: String, path: String): File? {
        requireValidWorkspacePath(path)
        val projectDir = projectDirectory(projectId)
        val file = File(projectDir, path).canonicalFile
        if (file != File(projectDir, path) || !file.path.startsWith(projectDir.path + File.separator)) return null
        return file
    }

    private fun collectFiles(projectDir: File, current: File, result: MutableList<LocalWorkspaceFile>) {
        if (result.size >= MAX_WORKSPACE_PROJECT_FILES) return
        current.listFiles().orEmpty().forEach { child ->
            if (child.name == METADATA_FILE || child.name == ".567agent" || result.size >= MAX_WORKSPACE_PROJECT_FILES) return@forEach
            val canonical = runCatching { child.canonicalFile }.getOrNull() ?: return@forEach
            if (canonical != child.absoluteFile || !canonical.path.startsWith(projectDir.canonicalPath + File.separator)) return@forEach
            if (canonical.relativeTo(projectDir).invariantSeparatorsPath.length > 240) return@forEach
            if (child.isDirectory) collectFiles(projectDir, child, result)
            else result += LocalWorkspaceFile(canonical.relativeTo(projectDir.canonicalFile).invariantSeparatorsPath, child.length())
        }
    }

    private fun listFilesUnlocked(projectDir: File): List<LocalWorkspaceFile> = buildList { collectFiles(projectDir, projectDir, this) }

    private fun readMetadata(directory: File): LocalWorkspaceProject? = runCatching {
        decodeProject(File(directory, METADATA_FILE).readText(), directory.name)
    }.getOrNull()

    private fun decodeProject(raw: String, directory: String): LocalWorkspaceProject? {
        val project = Agent567Json.decodeFromString<LocalWorkspaceProject>(raw)
        if (!project.id.matches(PROJECT_ID)) return null
        return project.copy(directoryName = directory)
    }

    private fun writeMetadata(directory: File, project: LocalWorkspaceProject) {
        File(directory, METADATA_FILE).writeText(Agent567Json.encodeToString(project), Charsets.UTF_8)
    }

    private fun writeFileWithin(projectDir: File, path: String, content: String) {
        requireValidWorkspacePath(path)
        val file = File(projectDir, path).canonicalFile
        require(file.path.startsWith(projectDir.canonicalPath + File.separator)) { "文件路径无效" }
        file.parentFile?.mkdirs()
        val temporary = File(file.parentFile, ".${file.name}.tmp")
        temporary.writeText(content, Charsets.UTF_8)
        if (file.exists()) file.delete()
        check(temporary.renameTo(file)) { "无法保存文件" }
    }

    private fun releasePersistedPermission(uri: String) {
        val context = LocalWorkspaceFileSystem.context() ?: return
        runCatching {
            context.contentResolver.releasePersistableUriPermission(
                Uri.parse(uri),
                android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION or android.content.Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
            )
        }
    }

    private companion object {
        const val METADATA_FILE = ".agent567-project.json"
        const val EXECUTION_LOG_MAX_BYTES = 4 * 1024 * 1024L
        val PROJECT_ID = Regex("project-[0-9a-fA-F-]{36}")
    }
}

internal const val MAX_WORKSPACE_APK_BYTES = 256L * 1024 * 1024

internal suspend fun InputStream.copyWorkspaceApk(output: OutputStream, declaredSize: Long) {
    require(declaredSize <= MAX_WORKSPACE_APK_BYTES) { "调试 APK 超过 256 MiB" }
    val buffer = ByteArray(64 * 1024)
    var copied = 0L
    while (true) {
        currentCoroutineContext().ensureActive()
        val count = read(buffer)
        if (count < 0) break
        check(count > 0) { "无法读取调试 APK，请刷新后重试" }
        copied += count
        require(copied <= MAX_WORKSPACE_APK_BYTES) { "调试 APK 超过 256 MiB" }
        check(declaredSize <= 0 || copied <= declaredSize) { "APK 大小已变化，请刷新后重试" }
        output.write(buffer, 0, count)
    }
    check(copied > 0 && (declaredSize <= 0 || copied == declaredSize)) { "APK 为空或复制不完整，请重新构建" }
}

internal fun workspaceApplicationId(script: String): String {
    val message = "无法确认包名，请在 app/build.gradle.kts 中单独一行设置唯一的 applicationId 字符串"
    val property = Regex("""\bapplicationId\b""")
    val lines = script.lineSequence().map { it.substringBefore("//").trim() }
    val declaration = lines.singleOrNull { property.containsMatchIn(it) } ?: error(message)
    require(declaration.length <= 512 && "/*" !in script && "\"\"\"" !in script) { message }
    val literal = Regex("""applicationId\s*=\s*"([a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z][a-zA-Z0-9_]*)+)"\s*;?""")
    return literal.matchEntire(declaration)?.groupValues?.get(1) ?: error(message)
}

private fun InputStream.readWorkspaceText(): String? =
    readBounded(MAX_WORKSPACE_FILE_CHARS * 4, strict = true).decodeToString(throwOnInvalidSequence = true)
        .takeIf { it.length <= MAX_WORKSPACE_FILE_CHARS && '\u0000' !in it }

internal fun InputStream.readEditorPreview(path: String): WorkspaceEditorFile {
    if (!workspaceFileKind(path).isText) return WorkspaceEditorFile("", "只读预览")
    val bytes = readBounded(MAX_PREVIEW_BYTES + 1)
    val truncated = bytes.size > MAX_PREVIEW_BYTES
    var end = minOf(bytes.size, MAX_PREVIEW_BYTES)
    val utf16 = bytes.size >= 2 && ((bytes[0] == 0xff.toByte() && bytes[1] == 0xfe.toByte()) ||
        (bytes[0] == 0xfe.toByte() && bytes[1] == 0xff.toByte()))
    if (utf16) {
        val text = String(bytes, 0, end, Charsets.UTF_16)
        if ('\u0000' !in text) return WorkspaceEditorFile(text, if (truncated) "UTF-16 只读预览前 1 MiB" else "UTF-16 只读预览")
    }
    // One byte of lookahead distinguishes a complete UTF-8 character from a split one.
    if (truncated) while (end > 0 && (bytes[end].toInt() and 0xc0) == 0x80) end--
    val text = try {
        bytes.decodeToString(0, end, throwOnInvalidSequence = true)
    } catch (_: java.nio.charset.CharacterCodingException) {
        return WorkspaceEditorFile("", "二进制或未知编码，请用其他应用打开。")
    }
    if (text.any { it < ' ' && it !in "\n\r\t\u000c" }) return WorkspaceEditorFile("", "二进制文件，请用其他应用打开。")
    if (truncated) return WorkspaceEditorFile(text, "只读预览前 1 MiB，查看全文请用其他应用打开。")
    return editorText(text)
}

private fun InputStream.readBounded(limit: Int, strict: Boolean = false): ByteArray {
    val output = ByteArrayOutputStream()
    val buffer = ByteArray(16 * 1024)
    while (output.size() < limit) {
        val count = read(buffer, 0, minOf(buffer.size, limit - output.size()))
        if (count <= 0) break
        output.write(buffer, 0, count)
    }
    if (strict && output.size() == limit) check(read() == -1) { "项目文件过大" }
    return output.toByteArray()
}

private fun InputStream.readTailBounded(limit: Int, totalLength: Long): ByteArray {
    var remaining = (totalLength - limit).coerceAtLeast(0L)
    val skipBuffer = ByteArray(16 * 1024)
    while (remaining > 0) {
        val skipped = skip(remaining.coerceAtMost(skipBuffer.size.toLong()))
        if (skipped > 0) {
            remaining -= skipped
        } else {
            val requested = minOf(skipBuffer.size.toLong(), remaining).toInt()
            val read = read(skipBuffer, 0, requested)
            if (read <= 0) break
            remaining -= read
        }
    }
    return readBounded(limit)
}
