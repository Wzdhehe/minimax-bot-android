// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.runtime

import io.github.ccch1mneyyy.dsh_app.isolation.RuntimeDatabaseLayout
import java.io.IOException
import java.security.MessageDigest
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class BotCodeAssetsTest {
    private val preview = "io.github.ccch1mneyyy.dsh_app.bunny.preview"
    private val bot = "io.github.ccch1mneyyy.dsh_app.mbot"
    private val pin = "787f87af8420e55fb7f3c51e254db696e6eb3ab2"
    private val oldPin = "97818b2890b4acae1c6bd1200a226ff506680628"
    private val files = mapOf("bootstrap" to "bootstrap.cjs", "runtime" to "runtime.mjs",
        "filesystem" to "filesystem.mjs", "resources" to "resources.json", "sqlite-wrapper" to "sqlite-wrapper.cjs")

    private fun assets(
        abi: String = "arm64-v8a", arch: String? = "aarch64", supported: List<String> = listOf(abi),
        pkg: String = preview, debug: Boolean = true, revision: String = pin, layout: String = "primary+bunny",
        release: Boolean = false,
        change: (JSONObject) -> Unit = {},
    ): BotCodeAssets {
        val entries = JSONObject()
        for ((name, path) in files) {
            val sha = MessageDigest.getInstance("SHA-256").digest(path.toByteArray()).joinToString("") { "%02x".format(it) }
            entries.put(name, JSONObject().put("bytes", path.length).put("sha256", sha).put("path", path))
        }
        val doc = JSONObject().put("schemaVersion", 1).put("pinCommit", revision).put("databaseLayout", layout)
            .put("abi", abi).put("files", entries)
        change(doc)
        return BotCodeAssets(pkg, debug, supported, arch, release) { path ->
            require(path.startsWith("mbot/"))
            (if (path == "mbot/product-manifest.json") doc.toString() else path.removePrefix("mbot/")).byteInputStream()
        }
    }

    @Test fun bothPreviewsMapTheExactAbiAndReadAllFiveAssets() {
        for ((abi, arch) in listOf("arm64-v8a" to "aarch64", "x86_64" to "x86_64")) {
            val code = assets(abi, arch)
            assertEquals(RuntimeDatabaseLayout.BUNNY, code.layout)
            assertEquals("/app/base.apk!/lib/$abi", code.nativeDirectory("/app/base.apk"))
            for ((name, path) in files) assertArrayEquals(path.toByteArray(), code.read(name))
        }
    }

    @Test fun releaseAdmissionIsBoundToNonDebugArm64Preview() {
        val code = assets(debug = false, release = true)
        assertEquals(RuntimeDatabaseLayout.BUNNY, code.layout)
        for (name in files.keys) code.read(name)
        assertThrows(IOException::class.java) { assets(release = true) }
        assertThrows(IOException::class.java) { assets("x86_64", "amd64", debug = false, release = true) }
        assertThrows(IOException::class.java) { assets(debug = false, release = true, layout = "primary") }
        assertThrows(IOException::class.java) { assets(debug = false, release = true, revision = oldPin) }
        assertThrows(IOException::class.java) { assets(debug = false, release = true) { it.put("schemaVersion", 2) } }
    }

    @Test fun previewRequiresDebugDualLayoutAndDedicatedPin() {
        assertThrows(IOException::class.java) { assets(debug = false) }
        assertThrows(IOException::class.java) { assets(layout = "primary") }
        assertThrows(IOException::class.java) { assets(revision = oldPin) }
        assertThrows(IOException::class.java) { assets(pkg = bot) }
        assertThrows(IOException::class.java) { assets { it.remove("schemaVersion") } }
    }

    @Test fun rejectsUnsupportedOrTranslatedProcessBeforeOpeningCode() {
        assertThrows(IOException::class.java) { assets(supported = listOf("x86_64")) }
        assertThrows(IOException::class.java) { assets(abi = "armeabi-v7a") }
        assertThrows(IOException::class.java) { assets(arch = null) }
        assertThrows(IOException::class.java) { assets(arch = "x86_64", supported = listOf("x86_64", "arm64-v8a")) }
        assertThrows(IOException::class.java) { assets(abi = "x86_64") }
    }

    @Test fun legacyBotStillAcceptsBothFlavorsAndPrimaryLayout() {
        for (abi in listOf("x86_64", "arm64-v8a")) {
            val code = assets(abi, pkg = bot, debug = false, revision = oldPin) { it.remove("databaseLayout") }
            assertEquals(RuntimeDatabaseLayout.PRIMARY, code.layout)
        }
    }

    @Test fun refusesChangedCodeAndExtraEntries() {
        assertThrows(IOException::class.java) { assets { it.getJSONObject("files").put("other", 1) } }
        for ((key, bad) in listOf("sha256" to "0".repeat(64), "bytes" to 1, "path" to "../runtime.mjs")) {
            assertThrows(IOException::class.java) {
                assets { it.getJSONObject("files").getJSONObject("runtime").put(key, bad) }.read("runtime")
            }
        }
    }
}
