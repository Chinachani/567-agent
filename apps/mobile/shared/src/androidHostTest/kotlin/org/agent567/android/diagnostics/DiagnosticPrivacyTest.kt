package org.agent567.android.diagnostics

import kotlin.test.Test
import kotlin.test.assertContains
import kotlin.test.assertFalse

class DiagnosticPrivacyTest {
    @Test
    fun removesMultilineBlocksAndVpnKeys() {
        val key = "Z".repeat(43) + "="
        for (label in listOf("OPENSSH PRIVATE KEY", "PRIVATE KEY", "OpenVPN Static key V1")) {
            val sample = "PrivateKey=$key\nwg0\t$key\t$key\t123\n-----BEGIN $label-----\nhide-me"
            val safe = redactDiagnosticText(sample)
            assertFalse(safe.contains(key))
            assertFalse(safe.contains("hide-me"))
            assertContains(safe, "123")
        }
        assertContains(redactDiagnosticText("PublicKey=$key"), key)
        for (row in listOf("wg0\t$key\t$key", "$key\t$key", "$key\t$key\t$key\t123")) {
            assertFalse(redactDiagnosticText(row).contains(key))
        }
    }

    @Test
    fun masksLargeAndTruncatedQuotedValues() {
        val value = "escaped\\\"".repeat(20_000) + "hide-me"
        val safe = redactDiagnosticText("""{"password":"$value","bytes":42,"secret":"hide-me truncated""")
        assertFalse(safe.contains("hide-me"))
        assertContains(safe, "bytes")
        assertContains(safe, "42")
    }

    @Test
    fun signedDownloadsKeepTheStatusAndMaskSecrets() {
        for (key in listOf("sig", "Signature", "X-Amz-Signature", "X-Goog-Credential", "x-goog-signature", "X-Amz-Security-Token")) {
            val line = "https://demo:hide-me@localhost:8080/file?part=2&$key=hide-me%2B&status=200"
            val safe = redactDiagnosticText(line)
            assertFalse(safe.contains("hide-me"))
            assertContains(safe, "status=200")
            assertContains(safe, "part=2")
        }
    }

    @Test
    fun keepsSafeContextAroundCredentials() {
        val line = """{"password":"hide-me here","sig":"hide-me","size":42}"""
        val safe = redactDiagnosticText("Cookie: sid=hide-me; csrf=hide-me\n$line\nBasic hide-me")
        assertFalse(safe.contains("hide-me"))
        assertContains(safe, "size")
    }
}
