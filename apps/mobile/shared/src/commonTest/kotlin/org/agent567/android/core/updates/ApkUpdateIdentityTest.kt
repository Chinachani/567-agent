package org.agent567.android.core.updates

import kotlin.test.*

class ApkUpdateIdentityTest {
    private val installed = ApkUpdateIdentity("com.api567.agent", 10500, setOf("release-signer"))

    @Test fun aNewerPackageWithTheCurrentIdentityCanBeOfferedForSystemInstallation() {
        validateApkUpdate(installed, installed.copy(versionCode = 10501))
    }

    @Test fun onlyTheInstalledProductionSignerCanAuthorizeAnUpdate() {
        val release = installed.copy(versionCode = 10501)
        validateReleaseApk(installed, release, "v1.5.1", "1.5.1")
        assertFailsWith<IllegalArgumentException> { validateReleaseApk(installed, release, "v1.5.2", "1.5.1") }
        assertFailsWith<IllegalArgumentException> {
            validateReleaseApk(installed, release.copy(signers = setOf("other")), "v1.5.1", "1.5.1")
        }
    }

    @Test fun testAndDebugMayExportASignedReleaseButCannotInstallItAsAnUpdate() {
        for (suffix in listOf("test", "debug")) {
            val test = installed.copy(packageName = "$RELEASE_PACKAGE.$suffix", signers = setOf("test-key"))
            val release = installed.copy(versionCode = 10501)
            validateReleaseApk(test, release, "v1.5.1", "1.5.1")
            assertFailsWith<IllegalArgumentException> { validateApkUpdate(test, release) }
            for (invalid in listOf(
                installed, release.copy(packageName = test.packageName), release.copy(signers = emptySet()),
                release.copy(signers = test.signers), release.copy(signers = test.signers + release.signers),
            )) assertFailsWith<IllegalArgumentException> { validateReleaseApk(test, invalid, "v1.5.1", "1.5.1") }
        }
    }

    @Test fun foreignPackagesDowngradesAndUnprovenSigningIdentitiesAreRejected() {
        for (candidate in listOf(
            installed.copy(packageName = "com.api567.agent.test", versionCode = 10501),
            installed, installed.copy(versionCode = 10400),
            installed.copy(versionCode = 10501, signers = setOf("debug-signer")),
            installed.copy(versionCode = 10501, signers = emptySet()),
        )) assertFailsWith<IllegalArgumentException> { validateApkUpdate(installed, candidate) }
    }
}
