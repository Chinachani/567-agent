package org.agent567.android.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.agent567.android.app.ThemeMode

/** Neutral workspace surfaces shared by every mobile screen. */
object Agent567Palette {
    val Black = Color(0xFF121316)
    val Gray666 = Color(0xFF606166)
    val GrayE5 = Color(0xFFD9DADE)
    val White = Color(0xFFFFFFFF)
    val PageBg = Color(0xFFF4F5F7)
    val CardBorder = Color(0xFFE3E4E7)
    val Success = Color(0xFF1A7F37)
    val Danger = Color(0xFFCF222E)
    val ChipBg = Color(0xFFEEEFF1)
    val DarkPageBg = Color(0xFF101114)
    val DarkSurface = Color(0xFF1A1B1F)
    val DarkElevated = Color(0xFF242529)
    val DarkBorder = Color(0xFF343539)
    val AccentLight = Black
    val AccentContainerLight = Color(0xFFE5E6E9)
    val AccentDark = White
    val AccentContainerDark = Color(0xFF303136)
    val AmberLight = Color(0xFF915207)
    val AmberContainerLight = Color(0xFFFBF1DD)
    val AmberDark = Color(0xFFF2BD66)
    val AmberContainerDark = Color(0xFF342819)
}

@Immutable
data class Agent567ExtraColors(
    val pageBackground: Color,
    val secondaryText: Color,
    val border: Color,
    val chipBackground: Color,
    val success: Color,
    val chatAccent: Color = Agent567Palette.AmberLight,
    val imageAccent: Color = Color(0xFF7142B5),
    val amberAccent: Color = Agent567Palette.AmberLight,
    val amberContainer: Color = Agent567Palette.AmberContainerLight,
    val surfaceSecondary: Color = Agent567Palette.ChipBg,
    val surfaceTertiary: Color = Agent567Palette.AccentContainerLight,
    val isDark: Boolean = false,
)

val LocalAgent567Extra = staticCompositionLocalOf { mobileExtraColors(dark = false) }

internal val LightScheme =
    lightColorScheme(
        primary = Agent567Palette.AccentLight,
        onPrimary = Agent567Palette.White,
        primaryContainer = Agent567Palette.AccentContainerLight,
        onPrimaryContainer = Agent567Palette.AccentLight,
        inversePrimary = Agent567Palette.AccentDark,
        secondary = Agent567Palette.Gray666,
        onSecondary = Agent567Palette.White,
        secondaryContainer = Agent567Palette.ChipBg,
        onSecondaryContainer = Agent567Palette.Black,
        background = Agent567Palette.PageBg,
        onBackground = Agent567Palette.Black,
        surface = Agent567Palette.White,
        surfaceTint = Color.Transparent,
        surfaceContainerLowest = Agent567Palette.White,
        surfaceContainerLow = Agent567Palette.White,
        surfaceContainer = Color(0xFFF1F2F4),
        surfaceContainerHigh = Agent567Palette.ChipBg,
        surfaceContainerHighest = Agent567Palette.AccentContainerLight,
        surfaceDim = Color(0xFFDCDDE0),
        surfaceBright = Agent567Palette.White,
        inverseSurface = Agent567Palette.DarkSurface,
        inverseOnSurface = Agent567Palette.White,
        onSurface = Agent567Palette.Black,
        surfaceVariant = Agent567Palette.ChipBg,
        onSurfaceVariant = Agent567Palette.Gray666,
        outline = Agent567Palette.GrayE5,
        outlineVariant = Agent567Palette.CardBorder,
        tertiary = Agent567Palette.AmberLight,
        onTertiary = Agent567Palette.White,
        tertiaryContainer = Agent567Palette.AmberContainerLight,
        onTertiaryContainer = Agent567Palette.AmberLight,
        errorContainer = Color(0xFFFFE9E9),
        onErrorContainer = Color(0xFF8E1722),
        error = Agent567Palette.Danger,
        onError = Agent567Palette.White,
    )

internal val DarkScheme =
    darkColorScheme(
        primary = Agent567Palette.AccentDark,
        onPrimary = Agent567Palette.Black,
        primaryContainer = Agent567Palette.AccentContainerDark,
        onPrimaryContainer = Agent567Palette.White,
        inversePrimary = Agent567Palette.AccentLight,
        secondary = Color(0xFFB5B6BC),
        secondaryContainer = Agent567Palette.DarkElevated,
        onSecondaryContainer = Agent567Palette.White,
        tertiary = Agent567Palette.AmberDark,
        onTertiary = Agent567Palette.Black,
        tertiaryContainer = Agent567Palette.AmberContainerDark,
        onTertiaryContainer = Agent567Palette.AmberDark,
        onSecondary = Agent567Palette.Black,
        background = Agent567Palette.DarkPageBg,
        onBackground = Agent567Palette.White,
        surface = Agent567Palette.DarkSurface,
        surfaceTint = Color.Transparent,
        surfaceContainerLowest = Agent567Palette.DarkPageBg,
        surfaceContainerLow = Agent567Palette.DarkSurface,
        surfaceContainer = Agent567Palette.DarkSurface,
        surfaceContainerHigh = Agent567Palette.DarkElevated,
        surfaceContainerHighest = Agent567Palette.AccentContainerDark,
        surfaceDim = Agent567Palette.DarkPageBg,
        surfaceBright = Color(0xFF35363B),
        inverseSurface = Agent567Palette.ChipBg,
        inverseOnSurface = Agent567Palette.Black,
        onSurface = Agent567Palette.White,
        surfaceVariant = Agent567Palette.DarkElevated,
        onSurfaceVariant = Color(0xFFB5B6BC),
        outline = Color(0xFF494A50),
        outlineVariant = Agent567Palette.DarkBorder,
        errorContainer = Color(0xFF402326),
        onErrorContainer = Color(0xFFFFC6CB),
        error = Color(0xFFFF8A91),
        onError = Agent567Palette.Black,
    )

/** Compact native hierarchy: page 22, toolbar 18, body 14–15, metadata 12. */
private val Agent567Typography =
    Typography(
        headlineLarge = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 30.sp, lineHeight = 38.sp),
        headlineMedium = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 25.sp, lineHeight = 32.sp),
        headlineSmall =
            TextStyle(
                fontWeight = FontWeight.SemiBold,
                fontSize = 23.sp,
                lineHeight = 30.sp,
            ),
        titleLarge =
            TextStyle(
                fontWeight = FontWeight.Medium,
                fontSize = 18.sp,
                lineHeight = 26.sp,
            ),
        titleMedium =
            TextStyle(
                fontWeight = FontWeight.Medium,
                fontSize = 16.sp,
                lineHeight = 22.sp,
            ),
        titleSmall =
            TextStyle(
                fontWeight = FontWeight.Medium,
                fontSize = 15.sp,
                lineHeight = 20.sp,
            ),
        bodyLarge =
            TextStyle(
                fontWeight = FontWeight.Normal,
                fontSize = 16.sp,
                lineHeight = 25.sp,
            ),
        bodyMedium =
            TextStyle(
                fontWeight = FontWeight.Normal,
                fontSize = 14.sp,
                lineHeight = 20.sp,
            ),
        bodySmall =
            TextStyle(
                fontWeight = FontWeight.Normal,
                fontSize = 12.sp,
                lineHeight = 16.sp,
            ),
        labelLarge =
            TextStyle(
                fontWeight = FontWeight.Medium,
                fontSize = 14.sp,
                lineHeight = 18.sp,
            ),
        labelMedium =
            TextStyle(
                fontWeight = FontWeight.Medium,
                fontSize = 12.sp,
                lineHeight = 16.sp,
            ),
        labelSmall =
            TextStyle(
                fontWeight = FontWeight.Normal,
                fontSize = 11.sp,
                lineHeight = 14.sp,
            ),
    )

private val Agent567Shapes =
    Shapes(
        extraSmall = RoundedCornerShape(10.dp),
        small = RoundedCornerShape(14.dp),
        medium = RoundedCornerShape(18.dp),
        large = RoundedCornerShape(22.dp),
        extraLarge = RoundedCornerShape(28.dp),
    )

@Composable
fun Agent567Theme(
    themeMode: ThemeMode,
    content: @Composable () -> Unit,
) {
    val dark =
        when (themeMode) {
            ThemeMode.System -> isSystemInDarkTheme()
            ThemeMode.Light -> false
            ThemeMode.Dark -> true
        }
    ApplyMobileSystemBars(dark)
    val extra = mobileExtraColors(dark)
    androidx.compose.runtime.CompositionLocalProvider(LocalAgent567Extra provides extra) {
        MaterialTheme(
            colorScheme = if (dark) DarkScheme else LightScheme,
            typography = Agent567Typography,
            shapes = Agent567Shapes,
            content = content,
        )
    }
}

internal fun mobileExtraColors(dark: Boolean): Agent567ExtraColors {
    val scheme = if (dark) DarkScheme else LightScheme
    return Agent567ExtraColors(
        pageBackground = scheme.background,
        secondaryText = scheme.onSurfaceVariant,
        border = scheme.outlineVariant,
        chipBackground = scheme.surfaceVariant,
        success = if (dark) Color(0xFF7DD8A4) else Agent567Palette.Success,
        chatAccent = scheme.tertiary,
        imageAccent = if (dark) Color(0xFFC5A2F5) else Color(0xFF7142B5),
        amberAccent = scheme.tertiary,
        amberContainer = scheme.tertiaryContainer,
        surfaceSecondary = scheme.surfaceContainerHigh,
        surfaceTertiary = scheme.surfaceContainerHighest,
        isDark = dark,
    )
}

val MaterialTheme.agent567Extra: Agent567ExtraColors
    @Composable
    get() = LocalAgent567Extra.current

@Composable
internal expect fun ApplyMobileSystemBars(dark: Boolean)
