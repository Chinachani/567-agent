package org.agent567.android

import android.content.Intent
import android.net.Uri
import android.content.ClipData
import android.content.ClipboardManager
import androidx.activity.result.contract.ActivityResultContracts
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.launch
import org.agent567.android.domain.session.MAX_SHARED_TEXT_CHARACTERS
import org.agent567.android.domain.session.SharedDraftContent
import org.agent567.android.domain.session.SharedContentReadQueue
import org.agent567.android.domain.session.PendingFileAttachment
import org.agent567.android.ui.media.readGrantedFileAttachments
import org.agent567.android.ui.i18n.Str
import android.content.res.Configuration
import androidx.compose.ui.graphics.toArgb
import org.agent567.android.ui.theme.Agent567Palette
import android.graphics.drawable.ColorDrawable
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.tooling.preview.Preview
import org.agent567.android.app.ThemeMode

class MainActivity : ComponentActivity() {
    override fun onStart() {
        org.agent567.android.core.net.AndroidNetworkAvailability.refresh(applicationContext)
        super.onStart()
    }

    private var pendingTaskSession by mutableStateOf<String?>(null)
    private var pendingTaskAction by mutableStateOf<String?>(null)
    private var pendingSharedContent by mutableStateOf<SharedDraftContent?>(null)
    private val appContainer get() = (application as Agent567Application).appContainer
    private val shareQueue by lazy {
        SharedContentReadQueue(
            scope = lifecycleScope,
            canRead = { !appContainer.tokenStore.accessToken.isNullOrBlank() },
            currentEpoch = { appContainer.sharedContentEpoch.value },
            onContentChanged = { pendingSharedContent = it },
            onReadFailed = { android.widget.Toast.makeText(this, Str.shareReadFailed, android.widget.Toast.LENGTH_LONG).show() },
        )
    }
    private var pendingPairingInvite by mutableStateOf<String?>(null)
    private var pendingWorkspaceDirectoryUri by mutableStateOf<String?>(null)
    private val workspaceDirectoryPicker = registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        if (uri == null) return@registerForActivityResult
        val granted = runCatching {
            val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
            contentResolver.takePersistableUriPermission(uri, flags)
            contentResolver.persistedUriPermissions.any { permission ->
                permission.uri == uri && permission.isReadPermission && permission.isWritePermission
            }
        }.getOrDefault(false)
        if (!granted) {
            android.widget.Toast.makeText(this, "项目目录授权未能保存，请重新选择可写目录", android.widget.Toast.LENGTH_LONG).show()
            return@registerForActivityResult
        }
        pendingWorkspaceDirectoryUri = uri.toString()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        val container = (application as Agent567Application).appContainer
        val savedMode = container.preferences.themeMode.value
        val systemDark = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        val dark = when (savedMode) {
            ThemeMode.Dark -> true
            ThemeMode.Light -> false
            ThemeMode.System -> systemDark
        }
        window.setBackgroundDrawable(ColorDrawable((if (dark) Agent567Palette.DarkPageBg else Agent567Palette.PageBg).toArgb()))
        pendingPairingInvite = pairingInviteFrom(intent)
        pendingTaskSession = intent.getStringExtra(org.agent567.android.ui.notifications.TASK_NOTIFICATION_SESSION_EXTRA)?.takeIf { it.isNotBlank() && it.length <= 256 }
        pendingTaskAction = intent.getStringExtra(org.agent567.android.ui.notifications.TASK_NOTIFICATION_ACTION_EXTRA)?.takeIf { it.length <= 32 }
        lifecycleScope.launch {
            container.sharedContentEpoch.collect { shareQueue.refresh() }
        }
        lifecycleScope.launch {
            container.tokenStore.tokens.collect { shareQueue.refresh() }
        }
        receiveShare(intent)

        setContent {
            App(
                container = container,
                pairingInvite = pendingPairingInvite,
                onPairingInviteHandled = ::clearHandledPairingInvite,
                notificationSessionId = pendingTaskSession,
                notificationAction = pendingTaskAction,
                onNotificationHandled = { pendingTaskSession = null; pendingTaskAction = null; intent.removeExtra(org.agent567.android.ui.notifications.TASK_NOTIFICATION_SESSION_EXTRA); intent.removeExtra(org.agent567.android.ui.notifications.TASK_NOTIFICATION_ACTION_EXTRA) },
                sharedContent = pendingSharedContent,
                onSharedTextHandled = shareQueue::handled,
                pendingWorkspaceDirectoryUri = pendingWorkspaceDirectoryUri,
                onWorkspaceDirectoryHandled = { uri -> if (pendingWorkspaceDirectoryUri == uri) pendingWorkspaceDirectoryUri = null },
                onRequestWorkspaceDirectory = {
                    workspaceDirectoryPicker.launch((application as Agent567Application).workspaceDirectoryUri())
                },
                onCopyTermuxCommand = { command ->
                    val clipboard = getSystemService(ClipboardManager::class.java)
                    clipboard?.setPrimaryClip(ClipData.newPlainText("567 Agent Termux", command))
                    android.widget.Toast.makeText(this, if (clipboard == null) "剪贴板不可用" else "已复制到剪贴板", android.widget.Toast.LENGTH_SHORT).show()
                },
                onOpenTermux = {
                    val launchIntent = packageManager.getLaunchIntentForPackage("com.termux")
                    if (launchIntent != null) startActivity(launchIntent)
                    else android.widget.Toast.makeText(this, "未找到 Termux，请先安装", android.widget.Toast.LENGTH_LONG).show()
                },
            )
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        pendingPairingInvite = pairingInviteFrom(intent)
        pendingTaskSession = intent.getStringExtra(org.agent567.android.ui.notifications.TASK_NOTIFICATION_SESSION_EXTRA)?.takeIf { it.isNotBlank() && it.length <= 256 }
        pendingTaskAction = intent.getStringExtra(org.agent567.android.ui.notifications.TASK_NOTIFICATION_ACTION_EXTRA)?.takeIf { it.length <= 32 }
        receiveShare(intent)
    }

    private fun receiveShare(incoming: Intent) {
        if (incoming.action !in setOf(Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE)) return
        val retained = Intent(incoming)
        if (!shareQueue.enqueue { epoch -> readShare(retained, epoch) }) {
            android.widget.Toast.makeText(this, Str.shareQueueFull, android.widget.Toast.LENGTH_LONG).show()
            return
        }
        // Retain URI grants/metadata only; decode one share at a time. Never save bytes in a Bundle.
        incoming.removeExtra(Intent.EXTRA_TEXT)
        incoming.removeExtra(Intent.EXTRA_STREAM)
        incoming.removeExtra(SHARE_TARGET_SESSION_EXTRA)
        incoming.clipData = null
        incoming.action = Intent.ACTION_MAIN
    }

    @Suppress("DEPRECATION")
    private suspend fun readShare(incoming: Intent, epoch: Long): SharedDraftContent {
                val rawText = incoming.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString().orEmpty()
                val id = java.util.UUID.randomUUID().toString()
                if (rawText.length > MAX_SHARED_TEXT_CHARACTERS) {
                    return SharedDraftContent(id, textTooLong = true, epoch = epoch)
                }
                val uris = buildList {
                    if (incoming.action == Intent.ACTION_SEND_MULTIPLE) addAll(incoming.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM).orEmpty())
                    else incoming.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)?.let(::add)
                    incoming.clipData?.let { clip -> for (i in 0 until minOf(clip.itemCount, 11)) clip.getItemAt(i).uri?.let(::add) }
                }.distinct().take(11)
                val grant = incoming.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION != 0
                val granted = if (grant) uris.filter { uri -> uri.scheme == "content" && checkUriPermission(uri, android.os.Process.myPid(), android.os.Process.myUid(), Intent.FLAG_GRANT_READ_URI_PERMISSION) == android.content.pm.PackageManager.PERMISSION_GRANTED } else emptyList()
                val files = readGrantedFileAttachments(applicationContext, granted)
                return SharedDraftContent(
                    id = id,
                    epoch = epoch,
                    text = rawText.trim(),
                    files = files.mapIndexed { index, file -> PendingFileAttachment("share-$id-$index", file.fileName, file.mimeType, file.bytes) },
                    rejected = files.size != uris.size,
                    targetSessionId = incoming.getStringExtra(SHARE_TARGET_SESSION_EXTRA)?.takeIf { it.isNotBlank() && it.length <= 256 },
                )
    }

    private fun clearHandledPairingInvite() {
        pendingPairingInvite = null
        if (pairingInviteFrom(intent) != null) {
            setIntent(Intent(intent).setData(null))
        }
    }
}

private fun Agent567Application.workspaceDirectoryUri(): Uri? =
    appContainer.localWorkspace.externalRootUri.value?.let(Uri::parse)

internal fun pairingInviteFrom(intent: Intent): String? {
    val data = intent.data ?: return null
    return data.toString().takeIf { (data.scheme == "vetta" || data.scheme == "agent567") && data.host == "pair" }
}

internal const val SHARE_TARGET_SESSION_EXTRA = "agent567.share.targetSession"

@Preview
@Composable
fun AppAndroidPreview() {
    App()
}
