package org.agent567.android.domain.ability

import java.util.TimeZone
import kotlinx.serialization.json.*
import kotlin.test.*
import kotlin.time.Instant

class MobileTimeToolsTest {
    private fun callAt(name: String, now: String, arguments: JsonObject, local: String = "UTC"): String =
        MobileTimeTools.callAt(name, arguments, Instant.parse(now).toEpochMilliseconds(), TimeZone.getTimeZone(local))

    private fun convert(now: String, source: String, time: String, target: String): String =
        callAt("convert_time", now, buildJsonObject {
            put("source_timezone", source)
            put("time", time)
            put("target_timezone", target)
        })

    private fun String.result() = Json.parseToJsonElement(this).jsonObject
    private fun JsonObject.part(key: String) = getValue(key).jsonObject

    @Test
    fun toolSchemasAndPublicEntryPointMatchTheTimeContract() {
        val tools = MobileTimeTools.tools.associateBy { it.text("name") }
        assertEquals(setOf("get_current_time", "convert_time"), tools.keys)
        val current = tools.getValue("get_current_time").part("inputSchema")
        assertEquals(setOf("timezone"), current.part("properties").keys)
        assertFalse("required" in current)
        val convert = tools.getValue("convert_time").part("inputSchema")
        assertEquals(setOf("source_timezone", "time", "target_timezone"), convert.part("properties").keys)
        assertEquals(JsonArray(listOf(JsonPrimitive("time"))), convert["required"])
        val result = MobileTimeTools.call("get_current_time", buildJsonObject { put("timezone", "UTC") }).result()
        assertEquals(setOf("timezone", "datetime", "day_of_week", "is_dst"), result.keys)
        assertEquals("UTC", result.text("timezone"))
        assertTrue(result.text("datetime").endsWith("+00:00"))
        assertEquals(JsonPrimitive(false), result["is_dst"])
    }

    @Test
    fun omittedTimezonesUseLocalTimeAndSecondsHaveNoFraction() {
        val now = "2024-06-30T17:03:04.999Z"
        val local = "Asia/Shanghai"
        val current = callAt("get_current_time", now, buildJsonObject {}, local).result()
        assertEquals("Asia/Shanghai", current.text("timezone"))
        assertEquals("2024-07-01T01:03:04+08:00", current.text("datetime"))
        assertEquals("Monday", current.text("day_of_week"))
        val converted = callAt("convert_time", now, buildJsonObject { put("time", "00:00") }, local).result()
        assertEquals(converted["source"], converted["target"])
        assertEquals("2024-07-01T00:00:00+08:00", converted.part("source").text("datetime"))
        assertEquals("+0.0h", converted.text("time_difference"))
        assertEquals(JsonNull, converted["later_occurrence"])
    }

    @Test
    fun conversionUsesTheSourceDateAcrossNewYearInBothDirections() {
        val now = "2024-12-31T18:30:00Z"
        val west = convert(now, "Asia/Kathmandu", "00:15", "UTC").result()
        assertEquals("2025-01-01T00:15:00+05:45", west.part("source").text("datetime"))
        assertEquals("2024-12-31T18:30:00+00:00", west.part("target").text("datetime"))
        assertEquals("Tuesday", west.part("target").text("day_of_week"))
        assertEquals("-5.75h", west.text("time_difference"))
        val east = convert(now, "UTC", "23:59", "Asia/Kolkata").result()
        assertEquals("2025-01-01T05:29:00+05:30", east.part("target").text("datetime"))
        assertEquals("+5.5h", east.text("time_difference"))
    }

    @Test
    fun rejectsInvalidZonesInsteadOfFallingBackToGmt() {
        val now = "2024-01-01T00:00:00Z"
        for (id in listOf("Not/A_Zone", "europe/paris", "America", "GMT+05:30", "PST", " UTC")) {
            val current = MobileTimeTools.call("get_current_time", buildJsonObject { put("timezone", id) })
            assertContains(current, "Invalid timezone")
            assertContains(convert(now, id, "12:00", "UTC"), "Invalid timezone")
            assertContains(convert(now, "UTC", "bad", id), "Invalid timezone")
        }
        assertContains(convert(now, "", "12:00", "UTC"), "Missing required argument: source_timezone")
        assertContains(convert(now, "UTC", "12:00", ""), "Missing required argument: target_timezone")
        assertContains(MobileTimeTools.call("get_current_time", buildJsonObject { put("timezone", JsonNull) }), "must be a string")
    }

    @Test
    fun rejectsMissingMalformedOrOutOfRangeTimeAndUnknownTools() {
        for (time in listOf("", "12", "12:00:00", "24:00", "12:60", "-1:00", "12:00 PM", "09:10\n")) {
            val error = MobileTimeTools.call("convert_time", buildJsonObject { put("time", time) })
            assertContains(error, "Invalid time format")
        }
        assertContains(MobileTimeTools.call("convert_time", buildJsonObject {}), "Missing required argument: time")
        assertContains(MobileTimeTools.call("convert_time", buildJsonObject { put("time", 1200) }), "must be a string")
        assertContains(MobileTimeTools.call("other", buildJsonObject {}), "Unknown tool")
    }

    @Test
    fun springGapIsRejectedAndTargetOffsetsAreEvaluatedAtTheConvertedInstant() {
        val now = "2024-03-10T12:00:00Z"
        val ny = "America/New_York"
        assertContains(convert(now, ny, "02:30", "UTC"), "02:30 does not exist in America/New_York on 2024-03-10")
        val before = convert(now, "UTC", "06:59", ny).result()
        val after = convert(now, "UTC", "07:00", ny).result()
        assertEquals("2024-03-10T01:59:00-05:00", before.part("target").text("datetime"))
        assertEquals("2024-03-10T03:00:00-04:00", after.part("target").text("datetime"))
        assertEquals("-5.0h", before.text("time_difference"))
        assertEquals("-4.0h", after.text("time_difference"))
        assertEquals(JsonPrimitive(false), before.part("target")["is_dst"])
        assertEquals(JsonPrimitive(true), after.part("target")["is_dst"])
    }

    @Test
    fun fallOverlapIncludesBothOccurrencesInChronologicalOrder() {
        val result = convert("2024-11-03T12:00:00Z", "America/New_York", "01:30", "UTC").result()
        val later = result.part("later_occurrence")
        assertEquals("2024-11-03T01:30:00-04:00", result.part("source").text("datetime"))
        assertEquals("2024-11-03T05:30:00+00:00", result.part("target").text("datetime"))
        assertEquals("+4.0h", result.text("time_difference"))
        assertEquals("2024-11-03T01:30:00-05:00", later.part("source").text("datetime"))
        assertEquals("2024-11-03T06:30:00+00:00", later.part("target").text("datetime"))
        assertEquals("+5.0h", later.text("time_difference"))
        assertContains(later.text("note"), "01:30 occurs twice")
        assertEquals(JsonPrimitive(true), result.part("source")["is_dst"])
        assertEquals(JsonPrimitive(false), later.part("source")["is_dst"])
    }

    @Test
    fun lordHoweRepeatsOnlyThirtyMinutes() {
        val now = "2024-04-07T00:00:00Z"
        val result = convert(now, "Australia/Lord_Howe", "01:45", "UTC").result()
        assertEquals("-11.0h", result.text("time_difference"))
        assertEquals("-10.5h", result.part("later_occurrence").text("time_difference"))
        assertEquals(JsonNull, convert(now, "Australia/Lord_Howe", "01:15", "UTC").result()["later_occurrence"])
    }
}
