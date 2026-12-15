package org.agent567.android.domain.workspace

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFails
import kotlin.test.assertTrue

class TermuxExecutionTest {
    @Test
    fun allowsSupportedDevelopmentCommands() {
        assertEquals("git status --short", validateTermuxCommand(" git status --short "))
        assertEquals("php -S 127.0.0.1:8080 -t .", validateTermuxCommand("php -S 127.0.0.1:8080 -t ."))
        assertEquals("./gradlew assembleDebug", validateTermuxCommand("./gradlew assembleDebug"))
    }

    @Test
    fun distinguishesMissingCommandsFromRunningOrFailedBuilds() {
        val error = "bash: line 1: git: command not found"
        assertEquals(TermuxFeedback(error) to false, formatTermuxOutput(error))
        val (missing, done) = formatTermuxOutput("$error\n__567_EXIT__=127\n")
        assertTrue(done && missing.copyCommand == "pkg install git")
        assertTrue(formatTermuxOutput("$error\n__567_EXIT__=1").first.text.contains("执行失败（退出码 1）\nbash"))
        val linkerError = "CANNOT LINK EXECUTABLE \"node\": cannot locate symbol \"_ZNSt6__ndk113__hash_memoryEPKvm\""
        assertEquals("pkg install libc++", formatTermuxOutput("$linkerError\n__567_EXIT__=1").first.copyCommand)
        val sslError = "CANNOT LINK EXECUTABLE \"node\": cannot locate symbol \"OSSL_PROVIDER_add_conf_parameter\""
        assertEquals("pkg install openssl", formatTermuxOutput("$sslError\n__567_EXIT__=1").first.copyCommand)
        assertEquals(null, formatTermuxOutput("pkg install git。\n__567_EXIT__=1").first.copyCommand)
        assertTrue(!formatTermuxOutput("Error: Cannot find module\n__567_EXIT__=1").first.text.contains("libc++"))
    }

    @Test
    fun packageInstallUsesOnlyFixedPackagesOutsideProjectCommandValidation() {
        val run = "550e8400-e29b-41d4-a716-446655440000"
        val workdir = "/sdcard/project-a"
        assertFails { validateTermuxCommand("pkg install -y nodejs") }
        assertFails { termuxInstallPlan(workdir, run, "git --allow-unauthenticated") }
        assertFails { termuxInstallPlan(workdir, run, "node; echo error") }
        val plan = termuxInstallPlan(workdir, run, "node")
        assertTrue(plan.request.command.endsWith("--force-confold nodejs"))
        assertTrue(plan.command.contains("cd \"\$HOME\" && ${plan.request.command}"))
        assertTrue(plan.request.command.contains("--no-remove"))
        assertTrue(plan.request.command.contains("DPkg::Lock::Timeout=0"))
        val (busy, done) = formatTermuxOutput("E: Unable to acquire the dpkg frontend lock\n__567_EXIT__=100\n")
        assertTrue(done && busy.exitCode == 100 && "等待原任务" in busy.text)
        assertEquals(0, formatTermuxOutput("success\n__567_EXIT__=0").first.exitCode)
        assertEquals(null, formatTermuxOutput("downloading").first.exitCode)
        assertTrue(plan.command.contains(".567agent/runs/$run.log"))
        assertEquals("npm", termuxPackageFor("npx"))
        for ((tool, provider) in mapOf("zipalign" to "aapt", "kotlinc" to "kotlin", "javac" to "openjdk-21", "keytool" to "openjdk-21")) {
            val feedback = formatTermuxOutput("缺少 $tool，请在 Termux 运行 $APK_INSTALL_TOOLS\n__567_EXIT__=1").first
            assertEquals("pkg install $provider", feedback.copyCommand)
        }
        assertEquals("libc++", termuxPackageFor("libc++"))
        for (name in APK_BUILD_TOOLS.split(' ')) assertEquals(name, termuxPackageFor(name))
        assertFails { termuxInstallPlan(workdir, run, "kotlin aapt") }
        assertFails { validateTermuxCommand("curl https://example.org") }
    }

    @Test
    fun rejectsCommandsOutsideTheExplicitMobileRuntimeSurface() {
        assertFails { validateTermuxCommand("rm -rf .") }
        assertFails { validateTermuxCommand("curl https://example.com") }
        assertFails { validateTermuxCommand("node; rm -rf .") }
        assertFails { validateTermuxCommand("git status \$(rm -rf ~)") }
        assertFails { validateTermuxCommand("git status\nrm -rf ~") }
        assertFails { validateTermuxCommand("node app.js *") }
    }

    @Test
    fun requiresUuidRunIdsForPrivateExecutionLogs() {
        assertFails { requireValidExecutionRunId("run-1") }
        requireValidExecutionRunId("550e8400-e29b-41d4-a716-446655440000")
    }

    @Test
    fun sharedStorageCommandQuotesTheExactProjectAndRejectsTraversal() {
        val run = "550e8400-e29b-41d4-a716-446655440000"
        val script = buildTermuxFallbackCommand("/sdcard/耳根/John's app/project-a", run, "git --version")
        assertTrue(script.contains("cd -- '/sdcard/耳根/John'\\''s app/project-a' || exit \$?"))
        assertFails { buildTermuxFallbackCommand("/sdcard/../home/project-a", run, "git --version") }
        assertFails { buildTermuxFallbackCommand("/sdcard-other/project-a", run, "git --version") }
    }

    @Test
    fun fallbackStopsIfTheBoundProjectDirectoryCannotBeOpened() {
        val script = buildTermuxFallbackCommand(
            "/data/data/com.termux/files/home/storage/shared/567/projects/project-a",
            "550e8400-e29b-41d4-a716-446655440000",
            "git status --short",
        )

        assertTrue(script.contains("cd -- '/data/data/com.termux/files/home/storage/shared/567/projects/project-a' || exit \$?"))
        assertTrue(script.indexOf("exit \$?") < script.indexOf("git status --short"))
        assertFails {
            buildTermuxFallbackCommand(
                "/data/data/com.termux/files/home/storage/shared/567/projects/project-a",
                "not-a-uuid",
                "git status --short",
            )
        }
    }
}
