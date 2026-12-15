package org.agent567.android.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import org.agent567.android.app.AppPreferences
import org.agent567.android.ui.navigation.AppRoute
import org.agent567.android.ui.navigation.MainTab
import org.agent567.android.ui.navigation.tab
import org.agent567.android.ui.navigation.PlatformBackHandler

internal enum class TourStep(val page: AppRoute, val title: String, val hint: String, val drawer: Boolean = false) {
    Phone(AppRoute.NewChat, "从一句话开始", "在这里输入第一条消息。首次发送前，先登录并选择对话分组。"),
    Assistant(AppRoute.NewChat, "随时回到助理", "左侧的助理会记住上次聊到哪里。点助理标题旁的切换按钮，可另建一位助理。下一步试发一条模拟消息。"),
    Demo(AppRoute.NewChat, "模拟对话", ""),
    Sessions(AppRoute.NewChat, "找回以前的对话", "点「会话」查看普通对话，按标题搜索或筛选手机、电脑。助理有自己独立的记录。"),
    NewChat(AppRoute.Sessions, "换个话题", "点「新建对话」直接在手机上开始。要用电脑，先选「电脑」再新建。点已有对话的标题就能继续。"),
    Programming(AppRoute.Sessions, "按项目编程", "想做网页或 App，先到「编程」。每个项目下可以开多段对话，共用同一份文件。"),
    Workspace(AppRoute.Programming, "从模板开始", "点「新建项目」选模板。文件夹打开工作台，项目旁的加号新建绑定此项目的对话。输入 @ 可选文件。"),
    Devices(AppRoute.NewChat, "接着用电脑工作", "在电脑的「设置 › 远程连接」打开配对码，在这里添加设备。连接后可继续电脑会话或远程操作。"),
    Menu(AppRoute.NewChat, "打开侧栏", "从左侧打开模型分组、任务跟进、能力库和设置。"),
    Models(AppRoute.NewChat, "选择模型分组", "对话和绘图可以分别选分组。输入 /image 就能直接用绘图模型。", true),
    Abilities(AppRoute.NewChat, "给助理加工具", "在能力库安装并启用技能或 MCP 服务。回到手机对话输入 /，就能按名称选择。", true),
    Settings(AppRoute.NewChat, "需要时再看一遍", "在「账户与设置」重放引导。在「使用体验」选择启动时打开的页面，例如直接进入助理。", true),
}

internal class TourTarget(val step: TourStep) {
    var bounds by mutableStateOf<Rect?>(null)
}

internal val LocalTourTarget = compositionLocalOf<TourTarget?> { null }

@Composable
internal fun Modifier.tourTarget(tab: MainTab): Modifier = when (tab) {
    MainTab.Assistant -> tourTarget(TourStep.Assistant)
    MainTab.Sessions -> tourTarget(TourStep.Sessions)
    MainTab.Programming -> tourTarget(TourStep.Programming)
    MainTab.Devices -> tourTarget(TourStep.Devices)
}

@Composable
internal fun Modifier.tourTarget(step: TourStep): Modifier {
    val target = LocalTourTarget.current?.takeIf { it.step == step } ?: return this
    val requester = remember(target) { BringIntoViewRequester() }
    LaunchedEffect(target) {
        withFrameNanos { }
        requester.bringIntoView()
    }
    return bringIntoViewRequester(requester).onGloballyPositioned { coordinates ->
        target.bounds = coordinates.boundsInRoot().takeUnless { it.isEmpty }
    }
}

/** Show the real screens in place, keeping the user's route, drafts and back stack intact. */
@Composable
internal fun MobileTourHost(
    preferences: AppPreferences,
    route: AppRoute,
    interrupted: Boolean,
    content: @Composable (AppRoute, preview: Boolean, start: () -> Unit) -> Unit,
) {
    var index by rememberSaveable { mutableIntStateOf(-1) }
    val step = TourStep.entries.getOrNull(index)
    val target = remember(step) { step?.let(::TourTarget) }
    fun finish() {
        preferences.tourPending = false
        index = -1
    }
    fun previous() { if (index > 0) index-- else finish() }
    fun next() { if (index < TourStep.entries.lastIndex) index++ else finish() }
    LaunchedEffect(route, interrupted) {
        when {
            interrupted || (route.tab == null && route != AppRoute.Me) -> index = -1
            route.tab != null && preferences.tourPending && index < 0 -> index = 0
        }
    }
    Box(Modifier.fillMaxSize()) {
        if (step == TourStep.Demo) {
            MobileTourDemo(onPrevious = ::previous, onNext = ::next, onSkip = ::finish)
        } else {
            CompositionLocalProvider(LocalTourTarget provides target) {
                Box(if (step == null) Modifier.fillMaxSize() else Modifier.fillMaxSize().clearAndSetSemantics { }) {
                    content(step?.page ?: route, step != null) { index = 0 }
                }
            }
            if (target != null) {
                key(step) { TourOverlay(target, index, ::previous, ::next, ::finish) }
            }
        }
        PlatformBackHandler(step != null, ::previous)
    }
}

@Composable
private fun TourOverlay(target: TourTarget, index: Int, previous: () -> Unit, next: () -> Unit, skip: () -> Unit) {
    val bounds = target.bounds
    val accent = MaterialTheme.colorScheme.primaryContainer
    val density = LocalDensity.current
    BoxWithConstraints(Modifier.fillMaxSize().pointerInput(target) {
        detectTapGestures { if (target.bounds?.contains(it) == true) next() }
    }) {
        val width = constraints.maxWidth.toFloat()
        val height = constraints.maxHeight.toFloat()
        Canvas(Modifier.fillMaxSize()) {
            val highlight = bounds?.let { RoundRect(it.inflate(3.dp.toPx()), CornerRadius(16.dp.toPx())) }
            val shade = Path().apply {
                fillType = PathFillType.EvenOdd
                addRect(Rect(0f, 0f, width, height))
                if (highlight != null) addRoundRect(highlight)
            }
            drawPath(shade, Color.Black.copy(alpha = 0.58f))
            if (highlight != null) drawPath(Path().apply { addRoundRect(highlight) }, accent, style = Stroke(2.dp.toPx()))
        }
        val rightSpace = width - (bounds?.right ?: width)
        val leftSpace = bounds?.left ?: 0f
        val side = maxOf(leftSpace, rightSpace) > with(density) { 294.dp.toPx() } && width > height
        val below = bounds != null && bounds.center.y < height / 2
        val align = when {
            side && leftSpace > rightSpace -> Alignment.CenterStart
            side -> Alignment.CenterEnd
            bounds == null -> Alignment.Center
            below -> Alignment.BottomCenter
            else -> Alignment.TopCenter
        }
        val available = when {
            side || bounds == null -> height
            below -> height - bounds.bottom
            else -> bounds.top
        }
        val cardWidth = if (side) with(density) { maxOf(leftSpace, rightSpace).toDp() }.coerceAtMost(440.dp) else 440.dp
        val cardHeight = with(density) { available.toDp() }.coerceAtLeast(176.dp)
        val compact = minOf(maxHeight, cardHeight) < 260.dp
        val progress = "${index + 1} / ${TourStep.entries.size}"
        Surface(
            modifier = Modifier.align(align).widthIn(max = cardWidth).fillMaxWidth().heightIn(max = cardHeight)
                .safeDrawingPadding().padding(12.dp).semantics { liveRegion = LiveRegionMode.Polite },
            shape = RoundedCornerShape(22.dp), tonalElevation = 2.dp,
        ) {
            Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
                if (!compact) {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(progress, style = MaterialTheme.typography.labelMedium)
                        TextButton(onClick = skip) { Text("跳过") }
                    }
                }
                Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        if (compact) Text(progress, style = MaterialTheme.typography.labelMedium)
                        Text(target.step.title, style = if (compact) MaterialTheme.typography.titleMedium else MaterialTheme.typography.titleLarge)
                    }
                    Text(target.step.hint, style = MaterialTheme.typography.bodyMedium)
                }
                Row(Modifier.fillMaxWidth().padding(top = 6.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    if (compact) TextButton(onClick = skip) { Text("跳过") }
                    if (index > 0) TextButton(onClick = previous) { Text("上一步") } else Spacer(Modifier.width(1.dp))
                    Button(onClick = next) { Text(if (index == TourStep.entries.lastIndex) "完成" else "下一步") }
                }
            }
        }
    }
}
