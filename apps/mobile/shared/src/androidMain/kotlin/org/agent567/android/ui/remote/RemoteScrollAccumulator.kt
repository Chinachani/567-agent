package org.agent567.android.ui.remote

import androidx.compose.ui.geometry.Offset
import kotlin.math.sign

internal const val RemoteWheelUnit = 40f

/** Some hosts round each message to whole pixels. Keep subpixel motion until it is usable. */
internal class RemoteScrollAccumulator {
    private var remainder = Offset.Zero

    fun reset() {
        remainder = Offset.Zero
    }

    fun take(delta: Offset): Offset {
        if (!delta.x.isFinite() || !delta.y.isFinite()) return Offset.Zero
        val x = accumulate(remainder.x, delta.x)
        val y = accumulate(remainder.y, delta.y)
        val whole = Offset(wholeUnits(x), wholeUnits(y))
        remainder = Offset(x, y) - whole
        return whole
    }

    private fun accumulate(rest: Float, movement: Float): Float {
        val carried = if (rest * movement < 0f) 0f else rest
        return (movement + carried).coerceIn(-4096f, 4096f)
    }

    private fun wholeUnits(value: Float) = (value + sign(value) * 1e-6f).toInt().toFloat()
}
