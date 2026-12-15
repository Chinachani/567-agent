package org.agent567.android.ui.workspace

import android.app.Activity
import android.content.ContextWrapper
import android.content.Intent
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.ActivityResultRegistryOwner
import androidx.activity.result.contract.ActivityResultContract
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.core.app.ActivityOptionsCompat
import androidx.test.ext.junit.runners.AndroidJUnit4
import java.io.File
import java.io.OutputStream
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import org.agent567.android.domain.workspace.LocalWorkspaceProject
import org.agent567.android.domain.workspace.WorkspaceApk
import org.agent567.android.domain.workspace.WorkspaceApkSource
import org.agent567.android.domain.workspace.WorkspaceTemplate
import org.junit.Rule
import org.junit.runner.RunWith
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFails
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

@RunWith(AndroidJUnit4::class)
class WorkspaceApkInstallTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    @Test fun returningFromSettingsRequiresAnotherClickAndCancellationDiscardsTheCopy() {
        val project = LocalWorkspaceProject("test", "测试", WorkspaceTemplate.Android, 1, 1)
        val started = CompletableDeferred<Unit>()
        val cancelled = CompletableDeferred<Unit>()
        val source = object : WorkspaceApkSource {
            override suspend fun findApk(treeUri: String, project: LocalWorkspaceProject) =
                WorkspaceApk("content://test/app-debug.apk", 1024, 1_700_000_000_000)

            override suspend fun copyApk(
                treeUri: String,
                project: LocalWorkspaceProject,
                expected: WorkspaceApk,
                output: OutputStream,
            ): String {
                output.write(1)
                started.complete(Unit)
                try {
                    awaitCancellation()
                } finally {
                    cancelled.complete(Unit)
                }
            }
        }
        var permission = false
        val requests = mutableListOf<Intent>()
        var pending = 0
        val owner = object : ActivityResultRegistryOwner {
            override val activityResultRegistry = object : ActivityResultRegistry() {
                override fun <Input, Output> onLaunch(
                    requestCode: Int,
                    contract: ActivityResultContract<Input, Output>,
                    input: Input,
                    options: ActivityOptionsCompat?,
                ) {
                    pending = requestCode
                    requests += contract.createIntent(rule.activity, input)
                }
            }
        }
        val directory = File(rule.activity.cacheDir, "workspace-apk")
        val previous = directory.listFiles().orEmpty().toSet()
        rule.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides owner) {
                Column {
                    WorkspaceApkControls(source, "content://test/tree", project, ApkBuildState.Idle, false) { permission }
                }
            }
        }
        val install = rule.onNodeWithText("安装 APK")
        rule.waitUntil(5_000) { rule.onAllNodes(hasText("安装 APK") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        install.performClick()
        install.assertIsNotEnabled()
        rule.runOnIdle {
            assertEquals(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, requests.single().action)
            assertEquals("package:${rule.activity.packageName}", requests.single().dataString)
            permission = true
            owner.activityResultRegistry.dispatchResult(pending, Activity.RESULT_CANCELED, null)
        }
        rule.onNodeWithText("再次点击", substring = true).assertExists()
        rule.waitUntil(5_000) { rule.onAllNodes(hasText("安装 APK") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        assertFalse(started.isCompleted)
        install.performClick()
        rule.waitUntil(5_000) { started.isCompleted }
        rule.onNodeWithText("正在准备 APK…").assertIsNotEnabled()
        rule.onNodeWithText("取消准备").performClick()
        rule.waitUntil(5_000) { cancelled.isCompleted && directory.listFiles().orEmpty().all { it in previous } }
        rule.onNodeWithText("已取消准备安装。").assertExists()
        rule.runOnIdle { assertEquals(1, requests.size) }
    }

    @Suppress("DEPRECATION")
    @Test fun onlySignedMatchingPackagesCanUseTheDedicatedReadOnlyInstallUri() {
        val context = rule.activity
        val installed = File(context.applicationInfo.sourceDir)
        val otherHost = object : ContextWrapper(context) {
            override fun getPackageName() = "org.example.otherhost"
        }
        verifyWorkspaceApk(otherHost, installed, context.packageName)
        assertFails { verifyWorkspaceApk(otherHost, installed, "org.example.otherproject") }
        assertFails { verifyWorkspaceApk(context, installed, context.packageName) }
        assertFails { workspaceInstallIntent(context, installed) }
        val directory = File(context.cacheDir, "workspace-apk").apply { mkdirs() }
        val file = File.createTempFile("debug-", ".apk", directory)
        try {
            file.writeText("corrupt")
            assertFails { verifyWorkspaceApk(context, file, "org.example.app") }
            val intent = workspaceInstallIntent(context, file)
            val uri = assertNotNull(intent.data)
            assertEquals(Intent.ACTION_INSTALL_PACKAGE, intent.action)
            assertEquals("application/vnd.android.package-archive", intent.type)
            assertEquals("content", uri.scheme)
            assertEquals("${context.packageName}.workspace-apk", uri.authority)
            assertEquals(Intent.FLAG_GRANT_READ_URI_PERMISSION, intent.flags)
            assertTrue(intent.getBooleanExtra(Intent.EXTRA_RETURN_RESULT, false))
            val provider = assertNotNull(context.packageManager.resolveContentProvider(uri.authority!!, 0))
            assertFalse(provider.exported)
            assertTrue(provider.grantUriPermissions)
            assertEquals("corrupt", context.contentResolver.openInputStream(uri)?.bufferedReader()?.use { it.readText() })
        } finally {
            file.delete()
        }
    }
}
