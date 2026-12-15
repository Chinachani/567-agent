package org.agent567.android.ui.workspace

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.net.Uri
import android.os.IBinder
import android.provider.Settings
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.LifecycleStartEffect
import kotlinx.coroutines.delay
import org.agent567.android.domain.workspace.termuxServiceIntent

@Composable
internal actual fun LocalServicePreview(port: Int, bindTermux: Boolean, onClose: () -> Unit) {
    var portText by remember { mutableStateOf(port.toString()) }
    var currentPort by remember { mutableIntStateOf(port) }
    var attempt by remember { mutableIntStateOf(0) }
    val validPort = portText.toIntOrNull()?.takeIf { it in 1..65535 }
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        val focus = LocalFocusManager.current
        fun refresh() {
            currentPort = validPort ?: return
            focus.clearFocus()
            attempt++
        }
        Surface(Modifier.fillMaxSize()) {
            Column {
                Row(Modifier.fillMaxWidth().padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(
                        value = portText,
                        onValueChange = { value -> if (value.length <= 5 && value.all { it in '0'..'9' }) portText = value },
                        modifier = Modifier.weight(1f),
                        label = { Text("127.0.0.1 端口") },
                        singleLine = true,
                        isError = validPort == null,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = ImeAction.Go),
                        keyboardActions = KeyboardActions(onGo = { refresh() }),
                    )
                    IconButton(onClick = ::refresh, enabled = validPort != null) { Icon(Icons.Default.Refresh, "重新加载服务") }
                    IconButton(onClick = onClose) { Icon(Icons.Default.Close, "关闭服务预览") }
                }
                if (bindTermux) BindVisibleTermuxService()
                key(attempt) { LocalServicePage(currentPort) }
            }
        }
    }
}

/** Associate Termux with the visible preview. Binding never dispatches a RUN_COMMAND request. */
@Composable
private fun BindVisibleTermuxService() {
    val context = LocalContext.current
    LifecycleStartEffect(context) {
        val connection = object : ServiceConnection {
            override fun onServiceConnected(name: ComponentName, service: IBinder) = Unit
            override fun onServiceDisconnected(name: ComponentName) = Unit
        }
        val bound = try {
            context.bindService(termuxServiceIntent(), connection, Context.BIND_AUTO_CREATE)
        } catch (_: SecurityException) {
            false
        }
        onStopOrDispose {
            if (bound) context.unbindService(connection)
        }
    }
}

@Composable
private fun LocalServicePage(port: Int) {
    val context = LocalContext.current
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }
    val timeout = "端口 $port 的首页响应超时。请检查启动日志和端口。如果切换应用后网页一直加载，请在 Termux 应用信息中将省电策略设为「无限制」，再重新加载。"
    LaunchedEffect(loading) {
        if (loading) {
            delay(8_000)
            error = timeout
            loading = false
        }
    }
    if (loading) LinearProgressIndicator(Modifier.fillMaxWidth())
    val message = error
    if (message != null) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp)) {
            Text(message)
            if (message == timeout) {
                TextButton(onClick = {
                    context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:com.termux")))
                }) { Text("打开 Termux 应用设置") }
            }
        }
        return
    }
    AndroidView(
        modifier = Modifier.fillMaxSize(),
        factory = {
            WebView(it).apply {
                settings.javaScriptEnabled = true
                settings.allowFileAccess = false
                settings.allowContentAccess = false
                settings.cacheMode = WebSettings.LOAD_NO_CACHE
                webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                        val url = request.url
                        return url.scheme != "http" || url.host != "127.0.0.1" || url.port != port
                    }

                    override fun onPageCommitVisible(view: WebView, url: String) {
                        loading = false
                    }

                    override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
                        if (!request.isForMainFrame) return
                        loading = false
                        error = "服务已响应，首页返回 HTTP ${response.statusCode}。请检查项目的 / 路由。"
                    }

                    override fun onReceivedError(view: WebView, request: WebResourceRequest, failure: WebResourceError) {
                        if (!request.isForMainFrame) return
                        loading = false
                        error = if (failure.errorCode == ERROR_TIMEOUT) timeout
                            else "无法连接 127.0.0.1:$port。请确认项目服务已启动，端口与启动日志一致。"
                    }
                }
                loadUrl("http://127.0.0.1:$port/")
            }
        },
        onRelease = {
            it.stopLoading()
            it.webViewClient = WebViewClient()
            it.destroy()
        },
    )
}
