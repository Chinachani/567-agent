package org.agent567.android.core.chat

import org.agent567.android.core.model.ChatStreamEvent
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull

class OpenAiSseParserTest {
    @Test
    fun distinguishesMissingCacheInformationFromAReportedMissAndSkipsInvalidCounts() {
        fun hitRate(fields: String): Int? {
            val parser = OpenAiSseStreamParser()
            val usage = """{"prompt_tokens":20,"completion_tokens":2,"total_tokens":22,$fields}"""
            val events = parser.parseLine("""data: {"choices":[],"usage":$usage}""")
            val result = events.filterIsInstance<ChatStreamEvent.State>().single().usage
            assertEquals(22, result?.totalTokens)
            return result?.cacheHitPercent
        }

        assertEquals(30, hitRate(""""cached_tokens":6"""))
        assertEquals(0, hitRate(""""prompt_tokens_details":{"cached_tokens":0},"cached_tokens":6"""))
        assertNull(hitRate(""""cached_tokens":21"""))
        assertNull(hitRate(""""cached_tokens":null"""))
        assertNull(hitRate(""""prompt_tokens_details":{}"""))
    }

    @Test
    fun mixedTextUsageAndOutOfOrderCallsAreDeliveredOnce() {
        val parser = OpenAiSseStreamParser()
        val calls = """[{"index":1,"id":"b","function":{"name":"second","arguments":"{}"}},{"index":0,"id":"a","function":{"name":"first","arguments":"{}"}}]"""
        val delta = """{"content":"checking","tool_calls":$calls}"""
        val frame = """{"choices":[{"delta":$delta,"finish_reason":"tool_calls"}],"usage":{"total_tokens":12}}"""
        val events = parser.parseLine("data: $frame") + parser.parseLine("data: [DONE]")
        assertEquals("checking", events.filterIsInstance<ChatStreamEvent.Delta>().single().text)
        assertEquals(listOf("a", "b"), events.filterIsInstance<ChatStreamEvent.Tool>().map { it.toolCallId })
        assertEquals(listOf("a", "b"), parser.completedToolCalls().map { it.id })
        assertEquals(12, events.filterIsInstance<ChatStreamEvent.Finished>().single().usage?.totalTokens)
    }

    @Test
    fun bufferedToolMessagesPreserveAccompanyingTextAndSkipNullContent() {
        val call = """{"id":"a","function":{"name":"first","arguments":"{}"}}"""
        for (content in listOf("null", """[{"type":"text","text":"checking"}]""")) {
            val message = """{"content":$content,"tool_calls":[$call]}"""
            val events = OpenAiSseParser.parseNonStreamJson("""{"choices":[{"message":$message}]}""")
            assertEquals(if (content == "null") null else "checking", events.filterIsInstance<ChatStreamEvent.Delta>().singleOrNull()?.text)
            assertEquals("a", events.filterIsInstance<ChatStreamEvent.Tool>().single().toolCallId)
        }
    }

    @Test
    fun negativeToolIndexCannotEnterReplay() {
        val parser = OpenAiSseStreamParser()
        val invalid = """{"index":-1,"id":"a","function":{"name":"first","arguments":"{}"}}"""
        val events = parser.parseLine("""data: {"choices":[{"delta":{"tool_calls":[$invalid]},"finish_reason":"tool_calls"}]}""")
        assertIs<ChatStreamEvent.Error>(events.single())
        assertEquals(emptyList(), parser.completedToolCalls())
    }

    @Test fun bufferedResponseIncludesLengthStopBeforeDone() {
        val events = OpenAiSseParser.parseNonStreamJson("""{"choices":[{"message":{"content":"partial"},"finish_reason":"length"}]}""")
        assertEquals(listOf(ChatStreamEvent.Delta("partial"), ChatStreamEvent.Finished("length"), ChatStreamEvent.Done), events)
    }

    @Test
    fun parsesDelta() {
        val line =
            """data: {"id":"1","choices":[{"index":0,"delta":{"content":"你好"}}]}"""
        val event = OpenAiSseParser.parseLine(line)
        assertIs<ChatStreamEvent.Delta>(event)
        assertEquals("你好", event.text)
    }

    @Test
    fun parsesDone() {
        val event = OpenAiSseParser.parseLine("data: [DONE]")
        assertEquals(ChatStreamEvent.Done, event)
    }

    @Test
    fun parsesFinishReason() {
        val line =
            """data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":2,"total_tokens":3}}"""
        val event = OpenAiSseParser.parseLine(line)
        assertIs<ChatStreamEvent.Finished>(event)
        assertEquals("stop", event.finishReason)
        assertEquals(3, event.usage?.totalTokens)
    }

    @Test
    fun usageOnlyTailFrameIsPreservedWithoutCompletingAgain() {
        val parser = OpenAiSseStreamParser()
        assertEquals(1, parser.parseLine("""data: {"choices":[{"delta":{"content":"Answer"}}]}""").size)
        parser.parseLine("""data: {"choices":[{"delta":{},"finish_reason":"stop"}]}""")
        val tail = parser.parseLine("""data: {"choices":[],"usage":{"prompt_tokens":11,"completion_tokens":22,"total_tokens":33}}""")
        assertEquals(33, tail.filterIsInstance<ChatStreamEvent.State>().single().usage?.totalTokens)
        assertEquals(listOf(ChatStreamEvent.Done), parser.parseLine("data: [DONE]"))
    }

    @Test
    fun contentFinishAndUsageInOneFramePreserveAllEvents() {
        val events = OpenAiSseStreamParser().parseLine("""data: {"choices":[{"delta":{"content":"Answer"},"finish_reason":"stop"}],"usage":{"total_tokens":33}}""")
        assertEquals("Answer", events.filterIsInstance<ChatStreamEvent.Delta>().single().text)
        assertEquals(33, events.filterIsInstance<ChatStreamEvent.State>().single().usage?.totalTokens)
        assertEquals("stop", events.filterIsInstance<ChatStreamEvent.Finished>().single().finishReason)
    }

    @Test
    fun streamingAndBufferedToolsKeepFactsWithoutImageOnlyProgress() {
        for (name in listOf("generate_image", "search", "custom_function")) {
            val chunk = """data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c","function":{"name":"$name","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}"""
            val streamParser = OpenAiSseStreamParser()
            val streamed = streamParser.parseLine(chunk).filterIsInstance<ChatStreamEvent.Tool>().single()
            assertEquals(listOf(ChatStreamEvent.Done), streamParser.parseLine("data: [DONE]"))
            assertEquals(listOf(org.agent567.android.core.model.ChatToolCall("c", name, "{}")), streamParser.completedToolCalls())
            val single = OpenAiSseParser.parseLine(chunk) as ChatStreamEvent.Tool
            val buffered = OpenAiSseParser.parseNonStreamJson("""{"choices":[{"message":{"tool_calls":[{"id":"c","function":{"name":"$name","arguments":"{}"}}]}}]}""").filterIsInstance<ChatStreamEvent.Tool>().single()
            for (call in listOf(streamed, single, buffered)) {
                assertEquals(name, call.toolName)
                assertEquals("{}", call.arguments)
                assertNull(call.phaseLabel)
            }
        }
    }

    @Test
    fun interruptedAndDuplicateCallsNeverBecomeExecutable() {
        val call = """{"index":0,"id":"a","function":{"name":"run","arguments":"{}"}}"""
        val duplicate = call.replace("\"index\":0", "\"index\":1")
        val cases = listOf(
            "length" to call,
            "content_filter" to call,
            "tool_calls" to "$call,$duplicate",
            "tool_calls" to call.replace("{}", "{unquoted:value}"),
        )
        for ((reason, calls) in cases) {
            val parser = OpenAiSseStreamParser()
            val frame = """{"choices":[{"delta":{"tool_calls":[$calls]},"finish_reason":"$reason"}]}"""
            assertIs<ChatStreamEvent.Error>(parser.parseLine("data: $frame").single(), reason)
            assertEquals(listOf(ChatStreamEvent.Done), parser.parseLine("data: [DONE]"))
            assertEquals(emptyList(), parser.completedToolCalls())
            val buffered = frame.replace("\"delta\"", "\"message\"")
            assertIs<ChatStreamEvent.Error>(OpenAiSseParser.parseNonStreamJson(buffered).single(), reason)
        }
    }

    @Test
    fun conflictingIdentityAtOneIndexCannotJoinTwoCalls() {
        val parser = OpenAiSseStreamParser()
        val start = """{"index":0,"id":"a","function":{"name":"read","arguments":"{"}}"""
        val end = """{"index":0,"id":"b","function":{"name":"write","arguments":"}"}}"""
        parser.parseLine("""data: {"choices":[{"delta":{"tool_calls":[$start]}}]}""")
        val result = parser.parseLine("""data: {"choices":[{"delta":{"tool_calls":[$end]},"finish_reason":"tool_calls"}]}""")
        assertIs<ChatStreamEvent.Error>(result.single())
        assertEquals(emptyList(), parser.completedToolCalls())
    }

    @Test
    fun parallelToolCallsKeepTheirOwnInterleavedArguments() {
        val parser = OpenAiSseStreamParser()
        val start = """[{"index":0,"id":"a","function":{"name":"run","arguments":"{"}},{"index":1,"id":"b","function":{"name":"run","arguments":"{"}}]"""
        val end = """[{"index":1,"function":{"arguments":"\"n\":2}"}},{"index":0,"function":{"arguments":"\"n\":1}"}}]"""
        assertEquals(emptyList(), parser.parseLine("""data: {"choices":[{"delta":{"tool_calls":$start}}]}"""))
        val result = parser.parseLine("""data: {"choices":[{"delta":{"tool_calls":$end},"finish_reason":"tool_calls"}]}""")
        assertEquals(2, result.filterIsInstance<ChatStreamEvent.Tool>().size)
        assertEquals(
            mapOf("a" to """{"n":1}""", "b" to """{"n":2}"""),
            parser.completedToolCalls().associate { it.id to it.arguments },
        )
    }

    @Test
    fun ignoresCommentsAndEmpty() {
        assertNull(OpenAiSseParser.parseLine(""))
        assertNull(OpenAiSseParser.parseLine(": keep-alive"))
        assertNull(OpenAiSseParser.parseLine("event: message"))
    }
}
