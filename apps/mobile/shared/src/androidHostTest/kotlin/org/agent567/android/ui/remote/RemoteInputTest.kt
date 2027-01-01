package org.agent567.android.ui.remote

import androidx.compose.ui.geometry.Offset
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class RemoteInputTest {
    @Test fun dedicatedSymbolsCommitTextOnceAndNeverReleaseAPhysicalDigit() {
        val text = mutableListOf<String>()
        val keys = RemoteHardwareKeys(sendText = { text += it }) { _, _ -> error("Unexpected physical key") }
        for (code in listOf(18, 17, 77, 81)) {
            assertTrue(keys.handle(code, true))
            keys.release()
            assertTrue(keys.handle(code, false))
            keys.handle(code, true, repeat = true)
        }
        assertEquals(listOf("#", "*", "@", "+"), text)
    }

    @Test fun slowScrollPreservesBothAxesAndOneWheelNotch() {
        val scroll = RemoteScrollAccumulator()
        assertEquals(Offset.Zero, scroll.take(Offset(.25f, -.5f)))
        assertEquals(Offset(0f, -1f), scroll.take(Offset(.25f, -.5f)))
        assertEquals(Offset(1f, 0f), scroll.take(Offset(.5f, 0f)))
        val steps = List(320) { scroll.take(Offset(0f, 1f / 320) * RemoteWheelUnit) }
        assertEquals(40, steps.count { it == Offset(0f, 1f) })
        assertEquals(40f, steps.fold(0f) { total, step -> total + step.y })
    }

    @Test fun reversalAndLeavingTheCanvasDiscardOnlyStaleFractions() {
        val scroll = RemoteScrollAccumulator()
        scroll.take(Offset(.75f, -.75f))
        assertEquals(Offset(1f, 1f), scroll.take(Offset(.25f, 1f)))
        scroll.take(Offset(.75f, .75f))
        scroll.reset()
        assertEquals(Offset.Zero, scroll.take(Offset(.25f, .25f)))
        assertEquals(Offset.Zero, scroll.take(Offset(Float.NaN, 2f)))
        assertEquals(Offset(4096f, -4096f), scroll.take(Offset(5000f, -5000f)))
        assertEquals(Offset.Zero, scroll.take(Offset.Zero))
    }

    @Test fun repeatFocusLossAndLateKeyUpReleaseOnlyTheCurrentChord() {
        val events = mutableListOf<Pair<Int, Boolean>>()
        val keys = RemoteHardwareKeys { code, down -> events += code to down }
        assertFalse(keys.handle(4, true))
        assertTrue(keys.handle(113, true))
        keys.handle(31, true)
        keys.handle(31, true, repeat = true)
        keys.release()
        keys.release()
        keys.handle(31, false)
        keys.handle(113, false)
        keys.handle(31, true, repeat = true)
        keys.handle(31, true)
        keys.handle(31, false)
        assertEquals(
            listOf(113 to true, 31 to true, 31 to true, 31 to false, 113 to false, 31 to true, 31 to false),
            events,
        )
    }
}
