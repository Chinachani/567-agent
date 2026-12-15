package org.agent567.android.ui.workspace

import android.content.ActivityNotFoundException
import android.net.Uri
import android.webkit.WebSettings
import android.webkit.WebView
import android.widget.Toast
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.OpenInNew
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.agent567.android.domain.workspace.AndroidLocalWorkspaceRepository
import org.agent567.android.domain.workspace.LocalWorkspaceRepository
import org.agent567.android.domain.workspace.OfficePreviewError
import org.agent567.android.domain.workspace.WorkspaceFileKind
import org.agent567.android.domain.workspace.readOfficePreview
import org.agent567.android.domain.workspace.workspaceFileKind
import org.agent567.android.ui.media.attachmentOpenIntent

@Composable
internal actual fun OpenWorkspaceFileButton(repository: LocalWorkspaceRepository, projectId: String, path: String) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var opening by remember(projectId, path) { mutableStateOf(false) }
    IconButton(enabled = !opening, onClick = {
        opening = true
        scope.launch {
            try {
                val uri = (repository as AndroidLocalWorkspaceRepository).previewUri(projectId, path)
                context.startActivity(attachmentOpenIntent(uri, path))
            } catch (error: CancellationException) {
                throw error
            } catch (_: ActivityNotFoundException) {
                Toast.makeText(context, "手机上没有可打开此格式的应用。", Toast.LENGTH_SHORT).show()
            } catch (_: Exception) {
                Toast.makeText(context, "无法打开文件，请刷新项目并检查目录授权。", Toast.LENGTH_SHORT).show()
            } finally {
                opening = false
            }
        }
    }) { Icon(Icons.Default.OpenInNew, "用其他应用打开") }
}

@Composable
internal actual fun WorkspaceDocument(repository: LocalWorkspaceRepository, projectId: String, path: String) {
    val resolver = LocalContext.current.contentResolver
    val kind = workspaceFileKind(path)
    var uri by remember(repository, projectId, path) { mutableStateOf<Uri?>(null) }
    var content by remember(repository, projectId, path) { mutableStateOf<String?>(null) }
    var error by remember(repository, projectId, path) { mutableStateOf<String?>(null) }
    LaunchedEffect(repository, projectId, path) {
        try {
            val source = (repository as AndroidLocalWorkspaceRepository).previewUri(projectId, path)
            if (kind == WorkspaceFileKind.Office) {
                content = withContext(Dispatchers.IO) {
                    readOfficePreview(path.substringAfterLast('.').lowercase()) {
                        requireNotNull(resolver.openInputStream(source))
                    }
                }
            }
            uri = source
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: OutOfMemoryError) {
            error = "内存不足，请用其他应用打开。"
        } catch (failure: OfficePreviewError) {
            error = failure.message
        } catch (_: Exception) {
            error = "无法预览，请检查文件和目录授权，或用其他应用打开。"
        }
    }
    val source = uri
    if (source == null) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { Text(error ?: "正在读取预览…") }
        return
    }
    when (kind) {
        WorkspaceFileKind.Pdf -> WorkspacePdf(source)
        WorkspaceFileKind.Image -> WorkspaceImage(source)
        WorkspaceFileKind.Audio, WorkspaceFileKind.Video -> WorkspacePlayer(source, audioOnly = kind == WorkspaceFileKind.Audio)
        WorkspaceFileKind.Office -> {
            val text = content.orEmpty()
            if (text.isBlank()) Text("没有可预览的文字，请用其他应用查看原件。")
            else if (path.endsWith(".xlsx", true) || path.endsWith(".ods", true)) WorkspaceTable(text, '\t', office = true)
            else WorkspaceTextPreview(text, "正文预览 · 完整排版请用其他应用打开")
        }
        else -> Text("请用其他应用打开此格式。")
    }
}

@Composable
actual fun WorkspacePreview(
    projectId: String,
    entryPath: String,
    text: String,
    readOnlyReason: String?,
    repository: LocalWorkspaceRepository,
    onClose: () -> Unit,
) {
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            Column(Modifier.fillMaxSize()) {
                Row(Modifier.fillMaxWidth().height(56.dp).padding(start = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(entryPath, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.StartEllipsis,
                        style = MaterialTheme.typography.titleSmall)
                    OpenWorkspaceFileButton(repository, projectId, entryPath)
                    IconButton(onClick = onClose) { Icon(Icons.Default.Close, "关闭预览") }
                }
                HorizontalDivider()
                when (workspaceFileKind(entryPath)) {
                    WorkspaceFileKind.Html -> if (readOnlyReason == null) HtmlPreview(projectId, entryPath, text, repository)
                        else WorkspaceTextPreview(text, readOnlyReason)
                    WorkspaceFileKind.Table -> WorkspaceTable(text, if (entryPath.endsWith(".csv", true)) ',' else '\t', hint = readOnlyReason)
                    WorkspaceFileKind.Text -> WorkspaceTextPreview(text, readOnlyReason)
                    else -> WorkspaceDocument(repository, projectId, entryPath)
                }
            }
        }
    }
}

@Composable
private fun HtmlPreview(projectId: String, path: String, text: String, repository: LocalWorkspaceRepository) {
    var html by remember(projectId, path, text) { mutableStateOf<String?>(null) }
    var error by remember(projectId, path, text) { mutableStateOf<String?>(null) }
    LaunchedEffect(projectId, path, text) {
        try {
            html = withContext(Dispatchers.IO) { inlineProjectResources(projectId, path, text, repository) }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            error = "页面资源过大或无法读取，请检查引用的脚本和样式。"
        }
    }
    val page = html
    if (page == null) {
        Text(error ?: "正在读取预览…", Modifier.padding(16.dp))
        return
    }
    AndroidView(
        modifier = Modifier.fillMaxSize(),
        factory = { context ->
            WebView(context).apply {
                settings.javaScriptEnabled = true
                settings.domStorageEnabled = false
                settings.allowFileAccess = false
                settings.allowContentAccess = false
                settings.cacheMode = WebSettings.LOAD_NO_CACHE
                loadDataWithBaseURL("https://567agent.local/", page, "text/html", "UTF-8", null)
            }
        },
        onRelease = { it.destroy() },
    )
}

private val resourceTag = Regex(
    """<link\s+[^>]{0,1024}?\bhref\s*=\s*["']([^"']{1,240})["'][^>]{0,1024}>|<script\s+[^>]{0,1024}?\bsrc\s*=\s*["']([^"']{1,240})["'][^>]{0,1024}>\s*</script>""",
    RegexOption.IGNORE_CASE,
)

internal suspend fun inlineProjectResources(
    projectId: String,
    entryPath: String,
    html: String,
    repository: LocalWorkspaceRepository,
): String {
    val directory = entryPath.substringBeforeLast('/', "")
    val result = StringBuilder()
    var offset = 0
    val limit = 512 * 1024
    require(html.length <= limit)
    var remaining = limit - html.length
    for ((index, match) in resourceTag.findAll(html).withIndex()) {
        require(index < 32)
        val css = match.groups[1] != null
        val src = match.groupValues[if (css) 1 else 2].substringBefore('?').substringBefore('#')
        if (':' in src || src.startsWith("//") || !src.endsWith(if (css) ".css" else ".js", true)) continue
        val path = if (src.startsWith('/') || directory.isEmpty()) src.removePrefix("/").removePrefix("./")
            else "$directory/${src.removePrefix("./")}"
        if (path.split('/').any { it.isEmpty() || it == ".." || it == "." }) continue
        val file = repository.readForEditor(projectId, path) ?: continue
        require(file.text.length + 20 <= remaining && file.readOnlyReason == null)
        remaining -= file.text.length + 20
        val tag = if (css) "style" else "script"
        result.append(html, offset, match.range.first).append("<$tag>\n").append(file.text).append("\n</$tag>")
        offset = match.range.last + 1
    }
    return result.append(html, offset, html.length).toString()
}
