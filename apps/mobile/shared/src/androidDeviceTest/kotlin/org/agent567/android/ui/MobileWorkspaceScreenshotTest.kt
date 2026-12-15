package org.agent567.android.ui

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.agent567.android.app.ThemeMode
import org.agent567.android.ui.preview.*
import org.junit.Rule
import org.junit.runner.RunWith
import java.io.File
import java.security.MessageDigest
import kotlin.test.Test
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Captures real production Compose screens in an isolated emulator, never a logged-in app. */
@RunWith(AndroidJUnit4::class)
class MobileWorkspaceScreenshotTest {
    @get:Rule val composeRule = createAndroidComposeRule<ComponentActivity>()

    @Test fun captureMobileWorkspaceScreens() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val profile = InstrumentationRegistry.getArguments().getString("profile") ?: "phone"
        val output = File(instrumentation.targetContext.getExternalFilesDir(null), "workspace-screenshots/$profile").apply { mkdirs() }
        var scene by mutableStateOf("new-chat")
        var theme by mutableStateOf(ThemeMode.Light)
        instrumentation.runOnMainSync { composeRule.activity.enableEdgeToEdge() }
        composeRule.setContent {
            Box(Modifier.fillMaxSize().testTag("workspace-$scene")) {
                key(scene, theme) {
                    when (scene) {
                        "new-chat" -> AssistantPreview(theme, assistant = false)
                        "assistant" -> AssistantPreview(theme)
                        "conversation" -> AssistantPreview(theme, empty = false)
                        "programming" -> ProgrammingPreview(theme)
                        "editor", "permissions", "run" -> LocalEditorPreview(theme)
                        "sessions" -> SessionsPreview(theme)
                        "profile" -> ProfilePreview(theme)
                        "groups" -> ModelGroupsPreview(theme)
                        "connections" -> ConnectionsPreview(theme)
                        "picker" -> DesktopPickerPreview(theme)
                        "chat" -> ChatPreview(theme)
                        "welcome" -> WelcomePreview(theme)
                        "device" -> DevicePreview(theme)
                    }
                }
            }
        }
        val captures = mutableMapOf<List<Byte>, String>()
        val digest = MessageDigest.getInstance("SHA-256")
        for (mode in listOf(ThemeMode.Light, ThemeMode.Dark)) {
            for (page in listOf("new-chat", "assistant", "conversation", "programming", "editor", "permissions", "run", "sessions", "profile", "groups", "connections", "picker", "chat", "welcome", "device")) {
                composeRule.runOnIdle { scene = page; theme = mode }
                if (page == "permissions") composeRule.onNodeWithText("设置").performClick()
                if (page == "run") composeRule.onNodeWithText("运行").performClick()
                composeRule.waitForIdle()
                if (page == "groups") composeRule.onNodeWithText("保存").assertIsDisplayed()
                if (page == "conversation") composeRule.onNodeWithText("index.html", substring = true).assertExists()
                // Capture the rendered Compose node, so surface switching cannot produce
                // a stale or blank compositor frame even while other checks use the CPU.
                val screen = composeRule.onNodeWithTag("workspace-$page").assertIsDisplayed()
                val screenshot = screen.captureToImage().asAndroidBitmap()
                val file = File(output, "$page-${mode.name.lowercase()}.png")
                file.outputStream().use {
                    assertTrue(screenshot.compress(Bitmap.CompressFormat.PNG, 100, it))
                }
                screenshot.recycle()
                val duplicate = captures.put(digest.digest(file.readBytes()).toList(), file.name)
                assertNull(duplicate, "${file.name} repeats the image captured for $duplicate")
            }
        }
    }
}
