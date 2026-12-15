package org.agent567.android.ui.formatting

import org.agent567.android.domain.device.SessionListItem
import org.agent567.android.ui.sessions.listSubtitle
import kotlin.test.Test
import kotlin.test.assertEquals

class DisplayFormatsTest {
    @Test fun sessionTimeAdvancesWithoutRebuildingTheStoredList() {
        val item = SessionListItem("one", "题目", "", "手机", "刚刚", true, updatedAtEpochMs = 10_000)
        assertEquals("手机 · 刚刚", item.listSubtitle(10_000))
        assertEquals("手机 · 2 分钟前", item.listSubtitle(130_000))
        assertEquals("进行中 · 手机", item.listSubtitle(130_000, running = true))
        assertEquals("手机 · 昨天", item.copy(updatedAtEpochMs = 0, timeLabel = "昨天").listSubtitle(130_000))
    }

    @Test fun keepsSmallNonzeroUsageDistinctFromZeroAndGroupsTokenCounts() {
        assertEquals("< 1%", formatContextRatio(6272, 1048576))
        assertEquals("< 1%", formatContextRatio(1, Long.MAX_VALUE))
        assertEquals("0%", formatContextRatio(0, 1048576))
        assertEquals("1%", formatContextRatio(1, 100))
        assertEquals("6,272", formatTokenCount(6272))
        assertEquals("1,048,576", formatTokenCount(1048576))
        assertEquals("0", formatTokenCount(0))
    }
    @Test fun formatsUnknownOverflowAndFutureValuesConsistently() {
        assertEquals("1分5秒", formatElapsedDuration(65_000))
        assertEquals("1时1分", formatElapsedDuration(3_660_000))
        assertEquals("1秒", formatElapsedDuration(-1))
        assertEquals("125%", formatContextRatio(125, 100))
        assertEquals("2147483647%", formatContextRatio(Long.MAX_VALUE, 1))
        assertEquals(org.agent567.android.ui.i18n.Str.contextUnknown, formatContextRatio(1, null))
        assertEquals(org.agent567.android.ui.i18n.Str.contextUnknown, formatContextPercent(null))
        assertEquals("刚刚", formatRelativeTime(100, 0))
        assertEquals("1 小时前", formatRelativeTime(0, 3_600_000))
    }
}
