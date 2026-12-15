package org.agent567.android.domain.ability

import java.nio.file.Files
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import kotlin.test.*
import org.junit.Assume.assumeTrue

class SequentialThinkingHostTest {
    @Test
    fun callbackRequiresBothSuccessCodesAndCompleteBoundedOutput() {
        assertEquals("ok\n", checkedTermuxOutput(-1, 0, "ok\n", 3))
        assertFailsWith<SequentialFailure> { checkedTermuxOutput(0, 0, "ok", 2) }
        assertFailsWith<SequentialFailure> { checkedTermuxOutput(-1, 24, "ok", 2) }
        assertFails { checkedTermuxOutput(-1, -1, "ok", 2) }
        assertFails { checkedTermuxOutput(-1, 0, "ok", null) }
        assertFails { checkedTermuxOutput(-1, 0, "ok", 20) }
        assertFails { checkedTermuxOutput(-1, 0, "x".repeat(65537), 65537) }
    }

    @Test
    fun overlappingRequestsAreRejectedAndInvalidDiscoveryDoesNotLeakOutput() = runBlocking {
        val started = CompletableDeferred<Unit>()
        val finish = CompletableDeferred<Unit>()
        val adapter = TermuxSequentialThinking { _, _ ->
            started.complete(Unit)
            finish.await()
            "private output"
        }
        val first = async { assertFailsWith<SequentialFailure> { adapter.install { true } } }
        started.await()
        assertContains(assertFailsWith<SequentialFailure> { adapter.install { true } }.reason, "正在运行")
        finish.complete(Unit)
        assertFalse("private output" in first.await().reason)
    }

    // Explicit opt-in only. The normal host suite never downloads or runs an npm package.
    @Test
    fun realPinnedServerRoundTripThroughTheAndroidPrograms() = runBlocking {
        assumeTrue(System.getenv("AGENT567_TEST_SEQUENTIAL_NPM") == "1")
        val home = Files.createTempDirectory("sequential-test").toFile()
        val marker = "测试步骤 ' & | ; `sample`"
        var tamper = false
        var installs = 0
        val adapter = TermuxSequentialThinking { stdin, allowed ->
            assertTrue(allowed())
            val script = if (stdin == null) {
                installs++
                sequentialInstallScript
            } else {
                assertFalse(marker in stdin)
                assertFalse("npm" in sequentialCallScript)
                sequentialCallScript
            }
            val process = ProcessBuilder("node", "--input-type=module", "--eval", script).directory(home).start()
            process.outputStream.bufferedWriter().use { if (stdin != null) it.appendLine(stdin) }
            assertTrue(process.waitFor(130, TimeUnit.SECONDS))
            val reply = process.inputStream.bufferedReader().readText()
            assertTrue(process.errorStream.bufferedReader().readText().isBlank())
            assertFalse(marker in reply)
            check(process.exitValue() == 0)
            if (tamper) reply.drop(4) else reply
        }
        try {
            val installation = adapter.install { true }
            assertEquals(SEQUENTIAL_TOOL, installation.tools.single().text("name"))
            val arguments = buildJsonObject {
                put("thought", marker)
                put("thoughtNumber", 3)
                put("totalThoughts", 1)
                put("nextThoughtNeeded", false)
                put("branchFromThought", 1)
                put("branchId", marker)
            }
            val result = adapter.call(installation.publicKey, arguments) { true }
            assertContains(result, "\"totalThoughts\":3")
            assertContains(result, marker)
            tamper = true
            assertFailsWith<SequentialFailure> { adapter.call(installation.publicKey, arguments) { true } }
            assertTrue(home.resolve(".567-sequential-$SEQUENTIAL_VERSION/runtime").deleteRecursively())
            assertFailsWith<SequentialFailure> { adapter.call(installation.publicKey, arguments) { true } }
            assertEquals(1, installs)
        } finally {
            home.deleteRecursively()
        }
    }
}
