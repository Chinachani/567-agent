package org.agent567.android.core.chat

import kotlin.test.*
import org.agent567.android.core.model.*

class ResponsesSseParserTest {
    private fun ResponsesSseStreamParser.event(json: String) = parseLine("data: $json") + parseLine("")
    private val tool = """{"type":"function_call","status":"completed","call_id":"call-1","name":"generate_image","arguments":"{\"prompt\":\"a cat\"}"}"""
    @Test fun toolsAreReleasedOnceOnlyAfterCompletedAndUsageIsPreserved() {
        val parser = ResponsesSseStreamParser()
        assertTrue(parser.event("""{"type":"response.function_call_arguments.delta","delta":"partial"}""").isEmpty())
        assertTrue(parser.event("""{"type":"response.output_item.done","output_index":0,"item":$tool}""").isEmpty())
        val events = parser.event("""{"type":"response.completed","response":{"status":"completed","output":[$tool],"usage":{"input_tokens":20,"output_tokens":4,"total_tokens":24,"cached_tokens":5}}}""")
        assertEquals(1, events.filterIsInstance<ChatStreamEvent.Tool>().size)
        assertEquals("call-1", events.filterIsInstance<ChatStreamEvent.Tool>().single().toolCallId)
        assertEquals(24, events.filterIsInstance<ChatStreamEvent.Finished>().single().usage?.totalTokens)
        assertEquals(25, events.filterIsInstance<ChatStreamEvent.Finished>().single().usage?.cacheHitPercent)
        assertEquals(ChatStreamEvent.Done, events.last())
        assertTrue(parser.event("""{"type":"response.completed","response":{"status":"completed","output":[$tool]}}""").isEmpty())
    }
    @Test
    fun completedToolsMatchCallIdsWhenTheGatewayOmitsReasoning() {
        val parser = ResponsesSseStreamParser()
        val second = tool.replace("call-1", "call-2")
        parser.event("""{"type":"response.output_item.done","output_index":2,"item":$second}""")
        parser.event("""{"type":"response.output_item.done","output_index":1,"item":$tool}""")
        val reformatted = tool.replace("arguments\":\"{", "arguments\":\"{ ")
        val events = parser.event("""{"type":"response.completed","response":{"status":"completed","output":[$reformatted,$second]}}""")
        assertEquals(listOf("call-1", "call-2"), events.filterIsInstance<ChatStreamEvent.Tool>().map { it.toolCallId })
        assertEquals(listOf("call-1", "call-2"), parser.completedToolCalls().map { it.id })
    }

    @Test
    fun messageTextIsNotRepeatedWhenFinalOutputOmitsAnEarlierReasoningItem() {
        val parser = ResponsesSseStreamParser()
        val text = parser.event("""{"type":"response.output_text.delta","item_id":"msg-a","output_index":1,"delta":"hello"}""")
        val message = """{"type":"message","id":"msg-a","content":[{"type":"output_text","text":"hello world"}]}"""
        val final = parser.event("""{"type":"response.completed","response":{"status":"completed","output":[$message,$tool]}}""")
        assertEquals("hello world", (text + final).filterIsInstance<ChatStreamEvent.Delta>().joinToString("") { it.text })
        assertEquals(1, final.filterIsInstance<ChatStreamEvent.Tool>().size)
    }

    @Test
    fun changedOrDroppedCompletedCallsCancelTheWholeBatch() {
        for (output in listOf(
            tool.replace("a cat", "a dog"),
            tool.replace("generate_image", "run"),
            tool.replace("call-1", "call-2"),
            "$tool,$tool",
            """{"type":"message","content":[]}""",
        )) {
            val parser = ResponsesSseStreamParser()
            parser.event("""{"type":"response.output_item.done","output_index":0,"item":$tool}""")
            val events = parser.event("""{"type":"response.completed","response":{"status":"completed","output":[$output]}}""")
            assertIs<ChatStreamEvent.Error>(events.single())
            assertTrue(parser.completedToolCalls().isEmpty())
        }
    }

    @Test
    fun duplicatedDoneItemsAndReservedIdsAreRejectedBeforeReplay() {
        val parser = ResponsesSseStreamParser()
        val done = """{"type":"response.output_item.done","output_index":0,"item":$tool}"""
        assertTrue(parser.event(done).isEmpty())
        assertIs<ChatStreamEvent.Error>(parser.event(done).single())
        assertTrue(parser.completedToolCalls().isEmpty())

        val reserved = tool.replace("call-1", "call-1|other")
        val events = ResponsesSseStreamParser().parseNonStreamJson("""{"status":"completed","output":[$reserved]}""")
        assertIs<ChatStreamEvent.Error>(events.single())
    }

    @Test
    fun finalCallCanReuseAnItemIdButCannotReplaceIt() {
        val prior = tool.replace("{\"type\"", "{\"id\":\"fc_a\",\"type\"")
        val done = """{"type":"response.output_item.done","output_index":1,"item":$prior}"""
        val parser = ResponsesSseStreamParser()
        parser.event(done)
        parser.event("""{"type":"response.completed","response":{"status":"completed","output":[$tool]}}""")
        assertEquals("call-1|fc_a", parser.completedToolCalls().single().id)

        val conflict = ResponsesSseStreamParser()
        conflict.event(done)
        val changed = prior.replace("fc_a", "fc_b")
        val result = conflict.event("""{"type":"response.completed","response":{"status":"completed","output":[$changed]}}""")
        assertIs<ChatStreamEvent.Error>(result.single())
        assertTrue(conflict.completedToolCalls().isEmpty())
    }

    @Test
    fun emptyFinalOutputFallsBackToCompletedCallsInIndexOrder() {
        val parser = ResponsesSseStreamParser()
        val second = tool.replace("call-1", "call-2")
        parser.event("""{"type":"response.output_item.done","output_index":2,"item":$second}""")
        parser.event("""{"type":"response.output_item.done","output_index":1,"item":$tool}""")
        val events = parser.event("""{"type":"response.completed","response":{"status":"completed","output":[]}}""")
        assertEquals(listOf("call-1", "call-2"), events.filterIsInstance<ChatStreamEvent.Tool>().map { it.toolCallId })
    }

    @Test fun toolFactsNeverInventAnImageProgressLabelForAnyFunction() {
        for (name in listOf("generate_image", "search", "custom_function")) {
            val response = """{"status":"completed","output":[{"type":"function_call","call_id":"c","name":"$name","arguments":"{}"}]}"""
            val call = ResponsesSseStreamParser().parseNonStreamJson(response).filterIsInstance<ChatStreamEvent.Tool>().single()
            assertEquals(name, call.toolName)
            assertNull(call.phaseLabel)
        }
    }
    @Test
    fun rejectsUnquotedToolArgumentsEvenWhenTheGatewayUsesLenientJson() {
        val call = """{"type":"function_call","call_id":"a","name":"run","arguments":"{unquoted:value}"}"""
        val parser = ResponsesSseStreamParser()
        val events = parser.parseNonStreamJson("""{"status":"completed","output":[$call]}""")
        assertIs<ChatStreamEvent.Error>(events.single())
        assertTrue(parser.completedToolCalls().isEmpty())
    }

    @Test
    fun completedEnvelopeCannotReleaseAnUnfinishedTool() {
        for (state in listOf("incomplete", "in_progress")) {
            val pending = tool.replace("completed", state)
            val response = """{"status":"completed","output":[$pending]}"""
            val parser = ResponsesSseStreamParser()
            val events = parser.event("""{"type":"response.completed","response":$response}""")
            assertIs<ChatStreamEvent.Error>(events.single())
            assertTrue(parser.completedToolCalls().isEmpty())
            assertIs<ChatStreamEvent.Error>(ResponsesSseStreamParser().parseNonStreamJson(response).single())
        }
    }

    @Test fun failuresIncompleteAndTruncatedResponsesNeverReleaseTools() {
        for (end in listOf(
            """{"type":"response.failed","response":{"error":{"message":"unsupported"}}}""",
            """{"type":"response.incomplete","response":{"status":"incomplete","output":[$tool]}}""",
        )) {
            val parser = ResponsesSseStreamParser()
            parser.event("""{"type":"response.output_item.done","output_index":0,"item":$tool}""")
            val events = parser.event(end)
            assertTrue(events.none { it is ChatStreamEvent.Tool })
            assertTrue(events.any { it is ChatStreamEvent.Error })
        }
        val parser = ResponsesSseStreamParser()
        assertTrue(parser.event("""{"type":"response.output_item.done","output_index":0,"item":$tool}""").isEmpty())
        assertTrue(parser.event("[DONE]").isEmpty())
        assertTrue(parser.finish().isEmpty()) // transport requires a real terminal marker
    }
    @Test fun multilineFramingAndNonStreamJsonDoNotDuplicateTextAndRejectMalformedTools() {
        val parser = ResponsesSseStreamParser()
        parser.parseLine("data: {\"type\":\"response.output_text.delta\",")
        parser.parseLine("data: \"delta\":\"hello\",\"output_index\":0,\"content_index\":0}")
        val events = parser.parseLine("") + parser.event("""{"type":"response.completed","response":{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"hello world"}]}]}}""")
        assertEquals("hello world", events.filterIsInstance<ChatStreamEvent.Delta>().joinToString("") { it.text })
        val plain = ResponsesSseStreamParser().parseNonStreamJson("""{"status":"completed","output":[{"type":"message","content":[{"type":"refusal","refusal":"cannot help"}]}]}""")
        assertEquals("cannot help", plain.filterIsInstance<ChatStreamEvent.Delta>().single().text)
        val empty = ResponsesSseStreamParser().parseNonStreamJson("""{"status":"completed","output":[]}""")
        assertEquals("stop", empty.filterIsInstance<ChatStreamEvent.Finished>().single().finishReason)
        assertEquals(ChatStreamEvent.Done, empty.last())
        val malformedTool = """[{"type":"function_call","call_id":"c","name":"generate_image","arguments":"{"}]"""
        assertTrue(ResponsesSseStreamParser().parseNonStreamJson("""{"status":"completed","output":$malformedTool}""").any { it is ChatStreamEvent.Error })
    }
    @Test fun oversizedEventsAndToolCountsAreRejected() {
        assertTrue(ResponsesSseStreamParser().parseLine("data: " + "x".repeat(1_000_001)).any { it is ChatStreamEvent.Error })
        val parser = ResponsesSseStreamParser()
        for (i in 0..15) assertTrue(parser.event("""{"type":"response.output_item.done","output_index":$i,"item":$tool}""").isEmpty())
        assertTrue(parser.event("""{"type":"response.output_item.done","output_index":16,"item":$tool}""").any { it is ChatStreamEvent.Error })
    }

    @Test fun capturesSignedReasoningAndDistinguishesStreamErrorsFromCancellation() {
        val parser = ResponsesSseStreamParser()
        val signed = """{"type":"reasoning","id":"rs_1","encrypted_content":"enc_abc","summary":[]}"""
        val unsigned = """{"type":"reasoning","id":"rs_2","summary":[{"type":"summary_text","text":"hi"}]}"""
        assertTrue(parser.event("""{"type":"response.output_item.done","output_index":0,"item":$signed}""").isEmpty())
        assertTrue(parser.event("""{"type":"response.output_item.done","output_index":1,"item":$unsigned}""").isEmpty())
        val events = parser.event("""{"type":"response.completed","response":{"status":"completed","output":[$signed,$unsigned,{"type":"message","content":[{"type":"output_text","text":"ok"}]}]}}""")
        assertTrue(events.any { it is ChatStreamEvent.Done })
        assertEquals(1, parser.completedReasoningItems().size)
        assertTrue(parser.completedReasoningItems().single().contains("enc_abc"))

        val failedParser = ResponsesSseStreamParser()
        val failedEvents = failedParser.event("""{"type":"response.failed","response":{"error":{"code":"invalid_encrypted_content","message":"cannot verify"}}}""")
        val failedErr = failedEvents.filterIsInstance<ChatStreamEvent.Error>().single().exception as org.agent567.android.core.error.Agent567Exception.Protocol
        assertTrue(failedParser.lastFailureFromStreamError)
        assertEquals("invalid_encrypted_content", failedErr.providerCode)

        val topErrorParser = ResponsesSseStreamParser()
        val topErrorEvents = topErrorParser.event("""{"type":"error","error":{"code":"invalid_encrypted_content","message":"cannot verify"}}""")
        assertTrue(topErrorParser.lastFailureFromStreamError)
        assertTrue(topErrorEvents.single() is ChatStreamEvent.Error)

        val cancelledParser = ResponsesSseStreamParser()
        val cancelledEvents = cancelledParser.event("""{"type":"response.cancelled","response":{"error":{"code":"invalid_encrypted_content","message":"cancelled"}}}""")
        assertFalse(cancelledParser.lastFailureFromStreamError)
        assertTrue(cancelledEvents.single() is ChatStreamEvent.Error)
    }
}
