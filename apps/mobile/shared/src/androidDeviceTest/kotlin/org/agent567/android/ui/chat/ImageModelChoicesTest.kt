package org.agent567.android.ui.chat

import androidx.activity.ComponentActivity
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performTextReplacement
import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlin.test.Test
import kotlin.test.assertEquals
import org.agent567.android.app.ThemeMode
import org.agent567.android.core.api.ApiGroupInfoDto
import org.agent567.android.core.model.LlmModel
import org.agent567.android.ui.i18n.Str
import org.agent567.android.ui.navigation.ChatSurface
import org.agent567.android.ui.theme.Agent567Theme
import org.junit.Rule
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ImageModelChoicesTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun manualModelRemainsVisibleWhenTheCatalogArrivesAfterOpening() {
        val catalog = mutableStateOf(emptyList<String>())
        val selected = mutableStateOf("studio")
        rule.setContent {
            Agent567Theme(ThemeMode.Dark) {
                ImageModelChoices("shared", listOf("z-image-turbo"), catalog.value, selected.value) { selected.value = it }
            }
        }
        rule.runOnIdle { catalog.value = listOf("z-image-turbo", "studio") }
        rule.onNodeWithText("studio").assertIsSelected()
        rule.onNodeWithText(Str.imageGenModelsTab).performClick()
        rule.onNodeWithText("studio").assertDoesNotExist()
        rule.onNodeWithText("z-image-turbo").performClick()
        rule.runOnIdle { assertEquals("z-image-turbo", selected.value) }
    }

    @Test
    fun searchMatchesRemoteGroupAndSendsTheExactModelId() {
        val models = (1..6).map { index ->
            LlmModel("provider-$index/route", "route", "同名模型", "567", groupName = "分组 $index")
        }
        var selected: String? = null
        rule.setContent {
            Agent567Theme(ThemeMode.Dark) {
                ChatScreen(
                    title = "电脑", surface = ChatSurface.Desktop, messages = emptyList(), draft = "",
                    pendingImages = emptyList(), isStreaming = false, models = models, selectedModel = models.last(),
                    modelPickerOpen = true, chatError = null, onDraftChange = {}, onSend = {}, onBack = {}, onStop = {},
                    onOpenModelPicker = {}, onCloseModelPicker = {}, onSelectModel = { selected = it.id },
                    onErrorAction = {}, onDismissError = {}, onImagesPicked = {}, onRemovePendingImage = {},
                )
            }
        }
        rule.onNodeWithText("分组 6").assertIsDisplayed()
        rule.onNode(hasSetTextAction() and hasText(Str.searchModelPlaceholder)).performTextReplacement("分组 3")
        rule.onNodeWithText("分组 6").assertDoesNotExist()
        rule.onNodeWithText("同名模型").performClick()
        rule.runOnIdle { assertEquals("provider-3/route", selected) }
    }

    @Test
    fun equalModelNamesInOneGroupShowRoutesAndSelectExactRoute() {
        val models = listOf("north", "south").map { route ->
            LlmModel("$route/model", "model", "同一名称", "567", groupName = "计算")
        }
        var selected: String? = null
        rule.setContent {
            Agent567Theme(ThemeMode.Light) {
                ChatScreen(
                    title = "电脑", surface = ChatSurface.Desktop, messages = emptyList(), draft = "",
                    pendingImages = emptyList(), isStreaming = false, models = models, selectedModel = models.first(),
                    modelPickerOpen = true, chatError = null, onDraftChange = {}, onSend = {}, onBack = {}, onStop = {},
                    onOpenModelPicker = {}, onCloseModelPicker = {}, onSelectModel = { selected = it.id },
                    onErrorAction = {}, onDismissError = {}, onImagesPicked = {}, onRemovePendingImage = {},
                )
            }
        }
        rule.onNodeWithText("north/model").assertIsDisplayed()
        rule.onNodeWithText("south/model").performClick()
        rule.runOnIdle { assertEquals("south/model", selected) }
    }

    @Test
    fun explicitFileDeliveryDefaultsTo32MiBAndRequiresChoosingALargerLimit() {
        rule.setContent {
            Agent567Theme(ThemeMode.Dark) {
                RemoteFileUploadPanel(
                    upload = { _, _ -> error("Nothing selected") },
                    onUsePath = {},
                    onUploaded = {},
                )
            }
        }
        rule.onNodeWithText("32 MiB").performClick()
        rule.onNodeWithText("1 GiB").performClick()
        rule.onNodeWithText("1 GiB").assertIsDisplayed()
        rule.onNodeWithText(Str.uploadChoose).assertIsDisplayed()
        rule.onNodeWithText(Str.uploadStart).assertDoesNotExist()
    }

    @Test
    fun drawingSheetSearchesWithinTheGroupAndKeepsTheSelectedModel() {
        val selected = mutableStateOf("z-image-turbo")
        val models = listOf("z-image-turbo", "google/gemini-3.1-flash-image-preview/2K", "gpt-image-2", "Grok-Imagine-Image-Pro")
        val expanded = mutableStateOf(false)
        rule.setContent {
            Agent567Theme(ThemeMode.Light) {
                ChatScreen(
                    title = "新对话", surface = ChatSurface.Cloud, messages = emptyList(), draft = "",
                    pendingImages = emptyList(), isStreaming = false, models = emptyList(), selectedModel = null,
                    modelPickerOpen = false, chatError = null, onDraftChange = {}, onSend = {}, onBack = {}, onStop = {},
                    onOpenModelPicker = {}, onCloseModelPicker = {}, onSelectModel = {}, onErrorAction = {},
                    onDismissError = {}, onImagesPicked = {}, onRemovePendingImage = {},
                    imagePickerOpen = true,
                    availableGroups = mapOf("默认分组" to ApiGroupInfoDto(), "绘图专用" to ApiGroupInfoDto()),
                    activeImageGroup = "默认分组",
                    activeImageModel = selected.value,
                    availableImageModels = models,
                    imageGroupModelIds = models + "studio",
                    imageGroupExpanded = expanded.value,
                    onToggleGroupExpanded = { expanded.value = it },
                    onSelectImageModel = { selected.value = it },
                )
            }
        }
        rule.onNodeWithText("z-image-turbo").assertIsDisplayed()
        rule.onNodeWithText("google/gemini-3.1-flash-image-preview/2K").assertIsDisplayed()
        rule.onNodeWithText("更改分组").performClick()
        rule.onNodeWithText("绘图专用").assertIsDisplayed()
        rule.onNodeWithText("收起分组").performClick()
        rule.onNode(hasSetTextAction() and hasText(Str.searchModelPlaceholder))
            .performClick()
            .performTextReplacement("GROK")
        rule.onNodeWithText("z-image-turbo").assertDoesNotExist()
        rule.onNode(hasSetTextAction() and hasText("GROK")).performImeAction()
        rule.onNodeWithText("Grok-Imagine-Image-Pro").assertIsDisplayed().performClick()
        rule.runOnIdle { assertEquals("Grok-Imagine-Image-Pro", selected.value) }
        rule.onNodeWithText("Grok-Imagine-Image-Pro").assertIsSelected()
    }
}
