package org.agent567.android.ui.me

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import android.widget.Toast
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner

private fun Context.backgroundNetworkDescription(): String {
    val restricted = Build.VERSION.SDK_INT >= 28 && getSystemService(ActivityManager::class.java).isBackgroundRestricted
    val dataSaver = runCatching {
        getSystemService(ConnectivityManager::class.java).restrictBackgroundStatus ==
            ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED
    }.getOrDefault(false)
    val exempt = getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(packageName)
    return when {
        restricted -> "系统已限制后台活动。点此打开应用信息，允许后台运行。"
        dataSaver -> "系统正在限制后台流量。点此检查移动数据与后台联网权限。"
        exempt -> "已加入系统省电白名单。点此查看应用的后台运行设置。"
        else -> "锁屏或切换应用后回复中断？点此打开应用信息，将电量或省电策略设为「无限制」。"
    }
}

@Composable
internal actual fun rememberBackgroundNetworkSettings(): BackgroundNetworkSettings {
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    var description by remember(context) { mutableStateOf(context.backgroundNetworkDescription()) }
    DisposableEffect(owner, context) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) description = context.backgroundNetworkDescription()
        }
        owner.lifecycle.addObserver(observer)
        onDispose { owner.lifecycle.removeObserver(observer) }
    }
    return BackgroundNetworkSettings(description) {
        runCatching {
            context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}")))
        }.onFailure {
            Toast.makeText(context, "请在系统设置的应用管理中打开 567 Agent，查看电量和后台联网权限。", Toast.LENGTH_LONG).show()
        }
    }
}
