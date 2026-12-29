package org.agent567.android.core.updates

import kotlinx.serialization.json.*
import kotlin.test.*

class ReleaseApkAssetTest {
    private val digest = "a".repeat(64)
    private fun asset(url: String = "https://github.com/Chinachani/567-agent/releases/download/v9.0.0/567-agent-9.0.0.apk", name: String = "567-agent-9.0.0.apk", sha: String = "sha256:$digest", size: Long = 1000) = buildJsonObject {
        put("name", name); put("browser_download_url", url); put("size", size); put("digest", sha)
    }

    @Test fun mirrorDiscoveryIgnoresPageMetadataAndNonProxyLinks() {
        val html = """<script src="https://analytics.example/"></script><span>https://git.example/</span>
            <span class="a">https://git.example/</span><span>https://127.0.0.1/</span><span>https://host.local/</span>
            <span>https://github.com/</span><a href="https://schema.org/">link</a>"""
        assertEquals(listOf("https://git.example/"), moreToolsMirrorPrefixes(html))
        assertTrue(matchesApkHeader("bytes 0-3/1000", "PK\u0003\u0004", 1000))
        assertFalse(matchesApkHeader("bytes 0-3/1001", "PK\u0003\u0004", 1000))
        assertFalse(matchesApkHeader("bytes 0-3/1000", "<htm", 1000))
        assertFalse(matchesApkHeader(null, "PK\u0003\u0004", 1000))
    }

    @Test fun officialAssetCarriesTheSizeAndDigestThatAMirrorCannotReplace() {
        val result = releaseApkAsset(JsonArray(listOf(asset())), "v9.0.0")!!
        assertEquals(1000L, result.size)
        assertEquals(digest, result.sha256)
        assertTrue(result.url.startsWith("https://github.com/Chinachani/567-agent/"))
    }

    @Test fun foreignRepositoriesCredentialsAndDebugPackagesAreNotOfferedAsProductionUpdates() {
        for (candidate in listOf(
            asset(url = "https://github.com/another/repo/releases/download/v9/file.apk"),
            asset(url = "$RELEASE_BASE/latest/download/567-agent-9.0.0.apk"),
            asset(url = "$RELEASE_BASE/download/v8.0.0/567-agent-9.0.0.apk"),
            asset(url = "$RELEASE_BASE/download/v9.0.0/567-agent-9.0.0-debug.apk"),
            asset(url = "https://user:secret@github.com/Chinachani/567-agent/releases/download/v9/file.apk"),
            asset(name = "567-agent-9.0.0-debugTest.apk"),
        )) assertNull(releaseApkAsset(JsonArray(listOf(candidate)), "v9.0.0"))
        assertNull(releaseApkAsset(JsonArray(listOf(asset())), "v9.0.1"))
    }

    @Test fun oldOrIncompleteMetadataKeepsTheReleaseLinkWithoutPretendingToHaveIntegrityData() {
        val result = releaseApkAsset(JsonArray(listOf(asset(sha = "", size = -1))), "v9.0.0")!!
        assertNull(result.size)
        assertNull(result.sha256)
    }
}
