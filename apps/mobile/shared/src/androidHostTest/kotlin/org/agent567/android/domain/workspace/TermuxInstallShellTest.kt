package org.agent567.android.domain.workspace

import java.io.File
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import org.junit.Assume.assumeTrue

class TermuxInstallShellTest {
    @Test fun pastedCommandResolvesTheSelectedFolderOrStopsBeforeRunning() {
        assumeTrue(File("/bin/bash").canExecute())
        val root = Files.createTempDirectory("termux-copy").toFile()
        try {
            val folder = root.resolve("项目 'one' & two").apply { mkdir() }
            fun run(): Pair<Int, String> {
                val command = interactiveProjectCommand("/sdcard/${folder.name}", "node server.js")
                    .replace("/sdcard/", "${root.path}/")
                val script = "node() { printf '%s' \"\$PWD/\$1\"; }\n$command"
                val process = ProcessBuilder("/bin/bash", "--noprofile", "--norc", "-c", script)
                    .directory(root).start()
                val output = process.inputStream.bufferedReader().use { it.readText() }
                return process.waitFor() to output
            }
            assertEquals(0 to "${folder.canonicalPath}/server.js", run())
            assertTrue(folder.delete())
            val (status, output) = run()
            assertTrue(status != 0 && output.isEmpty())
            val hint = termuxInstallHint("node")
            assertEquals("pkg install nodejs", hint.interactiveCommand(TermuxInstallSource.Current))
            val mirror = requireNotNull(hint.interactiveCommand(TermuxInstallSource.Cernet))
            assertTrue("mirrors.cernet.edu.cn" in mirror && "--no-remove nodejs" in mirror && "3>&1" !in mirror)
        } finally {
            root.deleteRecursively()
        }
    }

    @Test
    fun failedMirrorUpdateLogsStatusAndRecoveryThenCleansUpWithoutInstalling() {
        assumeTrue(File("/bin/bash").canExecute())
        val root = Files.createTempDirectory("termux mirror ").toFile()
        try {
            val temporary = root.resolve("tmp").apply { mkdir() }
            for (tool in listOf("mktemp", "mkdir", "rm", "find")) {
                val executable = listOf("/bin", "/usr/bin").map { File(it, tool) }.first { it.canExecute() }
                Files.createSymbolicLink(root.resolve(tool).toPath(), executable.toPath())
            }
            val runId = "550e8400-e29b-41d4-a716-446655440000"
            val plan = termuxInstallPlan("/sdcard/demo", runId, "node", TermuxInstallSource.Cernet)
            val script = """
                apt() {
                    if [[ "${'$'}*" != *" update" ]]; then echo unexpected-install; return 1; fi
                    printf 'dlstatus:1:10.0000:Retrieving file 1 of 1\n' >&3
                    return 100
                }
                ${plan.command.replace("'/sdcard/demo'", "\"\$HOME\"")}
            """.trimIndent()
            val process = ProcessBuilder("/bin/bash", "--noprofile", "--norc", "-c", script).apply {
                directory(root)
                environment().clear()
                environment().putAll(mapOf("HOME" to root.path, "PREFIX" to root.path, "PATH" to root.path))
                redirectErrorStream(true)
            }.start()
            val output = process.inputStream.bufferedReader().use { it.readText() }
            assertEquals(100, process.waitFor(), output)
            val log = root.resolve(".567agent/runs/$runId.log").readText()
            assertTrue("dlstatus:1:10.0000:" in log && "unexpected-install" !in log, log)
            assertTrue("工作台 → 设置 → Termux 安装源" in log && "默认源" in log, log)
            assertEquals(100, formatTermuxOutput(log).first.exitCode)
            assertTrue(temporary.listFiles()!!.isEmpty())
        } finally {
            root.deleteRecursively()
        }
    }
}
