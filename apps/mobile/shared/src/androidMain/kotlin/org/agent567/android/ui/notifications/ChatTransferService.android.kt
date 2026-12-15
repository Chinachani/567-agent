package org.agent567.android.ui.notifications

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.platform.LocalContext
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import org.agent567.android.diagnostics.MobileDiagnostics

/** Observe the jobs even when Compose stops drawing frames in the background. */
@Composable
internal actual fun ChatTransferLifecycle(active: Flow<Boolean>) {
    val context = LocalContext.current.applicationContext
    val owner = LocalLifecycleOwner.current
    DisposableEffect(context, owner, active) {
        val intent = Intent(context, ChatTransferService::class.java)
        var requested = false
        fun stop() {
            if (requested) context.stopService(intent)
            requested = false
        }
        val job = owner.lifecycleScope.launch {
            val visible = owner.lifecycle.currentStateFlow.map { it.isAtLeast(Lifecycle.State.STARTED) }
            combine(active, visible) { running, foreground -> running to foreground }
                .distinctUntilChanged().collectLatest { (running, foreground) ->
                    if (!running && requested) {
                        // A queued turn may take over immediately after the previous one finishes.
                        delay(1_500)
                        stop()
                    } else if (running && foreground && !requested) {
                        try {
                            ContextCompat.startForegroundService(context, intent)
                            requested = true
                        } catch (error: RuntimeException) {
                            MobileDiagnostics.record("WARN", "chat transfer service unavailable: ${error.javaClass.simpleName}")
                        }
                    }
                }
        }
        onDispose {
            job.cancel()
            stop()
        }
    }
}

/** Protect user-initiated transfers only. The ViewModel owns the requests and their cancellation. */
class ChatTransferService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        try {
            val channelId = "agent567_chat_transfer"
            if (Build.VERSION.SDK_INT >= 26) {
                getSystemService(NotificationManager::class.java).createNotificationChannel(
                    NotificationChannel(channelId, "对话传输", NotificationManager.IMPORTANCE_LOW),
                )
            }
            val notification = NotificationCompat.Builder(this, channelId)
                .setSmallIcon(android.R.drawable.stat_notify_sync)
                .setContentTitle("567 Agent 正在接收回复")
                .setContentText("返回应用查看进度或停止任务")
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setSilent(true)
                .setOngoing(true)
            packageManager.getLaunchIntentForPackage(packageName)?.let { launch ->
                launch.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                notification.setContentIntent(PendingIntent.getActivity(this, 0, launch, PendingIntent.FLAG_IMMUTABLE))
            }
            ServiceCompat.startForeground(
                this, 5673, notification.build(),
                if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC else 0,
            )
            MobileDiagnostics.record("INFO", "chat transfer service started")
        } catch (error: RuntimeException) {
            MobileDiagnostics.record("WARN", "chat transfer promotion failed: ${error.javaClass.simpleName}")
            stopSelf(startId)
        }
        return START_NOT_STICKY
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        MobileDiagnostics.record("WARN", "chat transfer service reached system time limit")
        stopSelf()
    }

    override fun onDestroy() {
        MobileDiagnostics.record("INFO", "chat transfer service stopped")
        super.onDestroy()
    }
}
