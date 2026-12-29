package org.agent567.android.core.updates

internal data class ApkUpdateIdentity(val packageName: String, val versionCode: Long, val signers: Set<String>)

internal const val RELEASE_PACKAGE = "com.api567.agent"

internal fun validateReleaseApk(
    installed: ApkUpdateIdentity,
    incoming: ApkUpdateIdentity,
    releaseVersion: String,
    archiveVersion: String?,
) {
    require(incoming.packageName == RELEASE_PACKAGE && releaseVersion == "v$archiveVersion")
    require(incoming.signers.isNotEmpty() && incoming.signers.none(String::isBlank))
    if (installed.packageName == RELEASE_PACKAGE) {
        validateApkUpdate(installed, incoming)
    } else {
        // Test and debug can only export the digest-verified release. Their signers cannot authorize installation.
        require(installed.packageName == "$RELEASE_PACKAGE.test" || installed.packageName == "$RELEASE_PACKAGE.debug")
        require(incoming.versionCode > installed.versionCode)
        require(installed.signers.isNotEmpty() && installed.signers.intersect(incoming.signers).isEmpty())
    }
}

internal fun validateApkUpdate(installed: ApkUpdateIdentity, incoming: ApkUpdateIdentity) {
    require(incoming.packageName == installed.packageName) { "The update belongs to another application" }
    require(incoming.versionCode > installed.versionCode) { "The update is not newer than the installed application" }
    require(installed.signers.isNotEmpty() && incoming.signers == installed.signers) { "The update has a different signing identity" }
}
