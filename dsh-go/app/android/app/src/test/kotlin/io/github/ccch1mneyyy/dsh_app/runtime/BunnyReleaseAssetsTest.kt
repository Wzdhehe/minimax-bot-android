// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.runtime

import java.io.FileNotFoundException
import java.io.IOException
import java.security.MessageDigest
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class BunnyReleaseAssetsTest {
    private val pkg = "io.github.ccch1mneyyy.dsh_app.bunny.preview"
    private val pin = "787f87af8420e55fb7f3c51e254db696e6eb3ab2"
    private val paths = mapOf("bootstrap" to "bootstrap.cjs", "runtime" to "runtime.mjs",
        "filesystem" to "filesystem.mjs", "resources" to "resources.json", "sqlite-wrapper" to "sqlite-wrapper.cjs")
    private fun digest(value: String) = MessageDigest.getInstance("SHA-256").digest(value.toByteArray())
        .joinToString("") { "%02x".format(it) }
    private fun manifest(): JSONObject {
        val files = JSONObject()
        for ((name,path) in paths) files.put(name,JSONObject().put("path",path)
            .put("bytes",path.length).put("sha256",digest(path)))
        return JSONObject().put("files",files).put("abi","arm64-v8a").put("pinCommit",pin)
            .put("schemaVersion",1).put("databaseLayout","primary+bunny")
    }
    private fun load(
        doc: String = manifest().toString(), expected: String = digest(doc),
        application: String = pkg, flavor: String = "arm64", type: String = "release",
        debug: Boolean = false, arch: String? = "aarch64",
        supported: List<String> = listOf("arm64-v8a"), absent: String? = null, damaged: String? = null
    ) = BotCodeAssets(application,debug,supported,arch,BunnyVariant(pkg,type,flavor,expected)) { path ->
        if (path == absent) throw FileNotFoundException()
        require(path.startsWith("mbot/"))
        when (path) {
            "mbot/product-manifest.json" -> doc
            damaged -> "X" + path.removePrefix("mbot/").drop(1)
            else -> path.removePrefix("mbot/")
        }.byteInputStream()
    }
    @Test fun verifiedReleaseLoadsAllAssets() {
        val code = load()
        for ((name,path) in paths) assertArrayEquals(path.toByteArray(),code.read(name))
        assertEquals("/base.apk!/lib/arm64-v8a",code.nativeDirectory("/base.apk"))
    }
    @Test fun debugFlagCannotSubstituteForReleaseProof() {
        assertThrows(IOException::class.java) { load(debug=true) }
        assertThrows(IOException::class.java) { load(type="debug") }
        assertThrows(IOException::class.java) { load(type="profile") }
        assertThrows(IOException::class.java) { load(flavor="x64") }
        assertThrows(IOException::class.java) { load(application="$pkg.fake") }
        assertThrows(IOException::class.java) { load(expected="") }
    }
    @Test fun signedManifestAndVersionMustBothMatch() {
        val original = manifest().toString()
        assertThrows(IOException::class.java) { load(doc=original+" ",expected=digest(original)) }
        for ((field,value) in listOf("pinCommit" to "0".repeat(40),"databaseLayout" to "primary",
            "schemaVersion" to 2,"schemaVersion" to "1","abi" to "x86_64"))
            assertThrows(IOException::class.java) { load(doc=manifest().put(field,value).toString()) }
    }
    @Test fun translatedOrUnsupportedProcessFailsClosed() {
        assertThrows(IOException::class.java) { load(arch="x86_64") }
        assertThrows(IOException::class.java) { load(arch=null) }
        assertThrows(IOException::class.java) { load(supported=listOf("x86_64")) }
        assertThrows(IOException::class.java) {
            load(doc=manifest().put("abi","x86_64").toString(),arch="x86_64",supported=listOf("x86_64"))
        }
    }
    @Test fun missingAndCorruptFilesNeverReturnCode() {
        assertThrows(IOException::class.java) { load(absent="mbot/product-manifest.json") }
        for ((name,path) in paths) {
            assertThrows(IOException::class.java) { load(absent="mbot/$path").read(name) }
            assertThrows(IOException::class.java) { load(damaged="mbot/$path").read(name) }
        }
    }
}
