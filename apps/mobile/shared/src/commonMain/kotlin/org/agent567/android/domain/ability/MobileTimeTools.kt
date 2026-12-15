package org.agent567.android.domain.ability

import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import kotlinx.serialization.json.*
import kotlin.time.Clock

/** Offline equivalents of the two time tools in mcp-server-time 2026.12.5. */
internal object MobileTimeTools {
    private const val CURRENT = "get_current_time"
    private const val CONVERT = "convert_time"
    private const val DAY_MS = 86_400_000L
    private val clockTime = Regex("(?:[01][0-9]|2[0-3]):[0-5][0-9]")
    private val zoneIds by lazy {
        // The JVM also exposes legacy short IDs such as PST and CST that aren't IANA keys.
        val shortIanaIds = setOf("UTC", "GMT", "UCT", "CET", "EET", "MET", "WET", "EST", "MST", "HST", "PRC", "ROC", "ROK")
        TimeZone.getAvailableIDs().filterTo(mutableSetOf()) {
            !it.startsWith("SystemV/") && (it.length != 3 || it in shortIanaIds)
        }
    }

    val tools: List<JsonObject> get() {
        val local = TimeZone.getDefault().id
        fun zone(description: String) = buildJsonObject {
            put("type", "string")
            put("description", "$description，使用 IANA 名称，如 Asia/Shanghai。省略时使用手机当前时区。")
            put("default", local)
        }
        return listOf(
            buildJsonObject {
                put("name", CURRENT)
                put("description", "查询指定时区的当前日期、时间、星期和夏令时状态。")
                putJsonObject("inputSchema") {
                    put("type", "object")
                    putJsonObject("properties") { put("timezone", zone("查询时区")) }
                }
            },
            buildJsonObject {
                put("name", CONVERT)
                put("description", "将源时区今天的指定时间换算到目标时区。遇到重复时间会同时给出两次结果。")
                putJsonObject("inputSchema") {
                    put("type", "object")
                    putJsonObject("properties") {
                        put("source_timezone", zone("源时区"))
                        putJsonObject("time") {
                            put("type", "string")
                            put("description", "24 小时制时间，格式为 HH:MM。")
                        }
                        put("target_timezone", zone("目标时区"))
                    }
                    putJsonArray("required") { add("time") }
                }
            },
        )
    }

    fun call(name: String, arguments: JsonObject): String =
        callAt(name, arguments, Clock.System.now().toEpochMilliseconds(), TimeZone.getDefault())

    internal fun callAt(name: String, arguments: JsonObject, nowMs: Long, local: TimeZone): String {
        return try {
            when (name) {
                CURRENT -> timeResult(arguments.zone("timezone", local), nowMs).toString()
                CONVERT -> {
                    val source = arguments.zone("source_timezone", local)
                    val target = arguments.zone("target_timezone", local)
                    convert(source, target, arguments.string("time"), nowMs).toString()
                }
                else -> "Unknown tool: $name"
            }
        } catch (error: IllegalArgumentException) {
            "Error executing tool $name: ${error.message}"
        }
    }

    private fun JsonObject.string(key: String): String {
        val value = this[key] ?: throw IllegalArgumentException("Missing required argument: $key")
        require(value is JsonPrimitive && value.isString) { "$key must be a string" }
        return value.content
    }

    private fun JsonObject.zone(key: String, local: TimeZone): TimeZone {
        if (key !in this) return local
        val id = string(key)
        require(id.isNotEmpty()) { "Missing required argument: $key" }
        // getTimeZone alone silently maps unknown names to GMT.
        require(id in zoneIds) { "Invalid timezone: '$id' is not a known IANA timezone name" }
        return TimeZone.getTimeZone(id)
    }

    private fun timeResult(zone: TimeZone, instant: Long): JsonObject {
        val date = Date(instant)
        val timestamp = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ssZ", Locale.US).apply { timeZone = zone }.format(date)
        val weekday = SimpleDateFormat("EEEE", Locale.US).apply { timeZone = zone }.format(date)
        return buildJsonObject {
            put("timezone", zone.id)
            put("datetime", timestamp.dropLast(2) + ":" + timestamp.takeLast(2))
            put("day_of_week", weekday)
            put("is_dst", zone.inDaylightTime(date))
        }
    }

    private fun convert(source: TimeZone, target: TimeZone, time: String, nowMs: Long): JsonObject {
        require(clockTime.matches(time)) { "Invalid time format. Expected HH:MM [24-hour format]" }
        val minutes = time.take(2).toInt() * 60 + time.takeLast(2).toInt()
        val localNow = nowMs + source.getOffset(nowMs)
        val wallTime = localNow - localNow.mod(DAY_MS) + minutes * 60_000L

        // Try the offsets on both sides of a transition. Only instants that round-trip to
        // the requested wall time count, including both readings of a non-hour overlap.
        val offsets = setOf(
            source.getOffset(wallTime - DAY_MS),
            source.getOffset(wallTime),
            source.getOffset(wallTime + DAY_MS),
        )
        val instants = offsets
            .map { offset -> wallTime - offset }
            .filter { instant -> instant + source.getOffset(instant) == wallTime }
            .sorted()
        require(instants.isNotEmpty()) {
            val date = SimpleDateFormat("yyyy-MM-dd", Locale.US).apply { timeZone = source }.format(Date(nowMs))
            "Invalid time: $time does not exist in ${source.id} on $date (skipped by a clock change)"
        }

        fun difference(instant: Long): String {
            val hours = (target.getOffset(instant) - source.getOffset(instant)) / 3_600_000.0
            return String.format(Locale.US, "%+.2f", hours).removeSuffix("0") + "h"
        }

        val first = instants.first()
        val firstSource = timeResult(source, first)
        return buildJsonObject {
            put("source", firstSource)
            put("target", timeResult(target, first))
            put("time_difference", difference(first))
            if (instants.size == 1) {
                put("later_occurrence", JsonNull)
            } else {
                val later = instants.last()
                val laterSource = timeResult(source, later)
                val start = firstSource.text("datetime")
                putJsonObject("later_occurrence") {
                    put(
                        "note",
                        "$time occurs twice in ${source.id} on ${start.take(10)} because a clock change repeats it: " +
                            "first at $start, then at ${laterSource.text("datetime")}. " +
                            "source and target are the first occurrence; this is the second.",
                    )
                    put("source", laterSource)
                    put("target", timeResult(target, later))
                    put("time_difference", difference(later))
                }
            }
        }
    }
}
