// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.runtime

import io.github.ccch1mneyyy.dsh_app.BuildConfig
import java.io.File
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

/** Exercises generated BuildConfig and real staging on the Release build host. */
class BunnyReleaseStagingTest {
    @Test fun generatedIdentityAdmitsExactlyTheStagedBunnyAssets() {
        val path = System.getProperty("bunny.release.assets")
        assumeTrue(path != null || BuildConfig.APPLICATION_ID.endsWith(".bunny.preview"))
        val root = File(requireNotNull(path))
        assertFalse(BuildConfig.DEBUG)
        val assets = BotCodeAssets("io.github.ccch1mneyyy.dsh_app.bunny.preview", BuildConfig.DEBUG,
            listOf("arm64-v8a"), "aarch64", BunnyVariant.compiled()) { root.resolve(it).inputStream() }
        for (name in listOf("bootstrap", "runtime", "filesystem", "resources", "sqlite-wrapper"))
            assertTrue(assets.read(name).isNotEmpty())
    }
}
