// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.runtime

import android.content.Context
import android.content.pm.ApplicationInfo
import android.os.Build
import android.os.Process
import io.github.ccch1mneyyy.dsh_app.isolation.RuntimeDatabaseLayout
import java.io.IOException
import java.io.InputStream
import java.security.MessageDigest
import org.json.JSONObject

/** Reads only admitted immutable code assets from this signed APK. Never a
 * Bundle-supplied filename, user-data path or provider credential. */
internal class BotCodeAssets(
    packageName: String,
    debuggable: Boolean,
    supportedAbis: List<String>,
    processArch: String?,
    releasePreview: Boolean = false,
    private val open: (String) -> InputStream,
) {
    constructor(context: Context) : this(
        context.packageName,
        (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0,
        Build.SUPPORTED_ABIS.toList(),
        if (Process.is64Bit()) System.getProperty("os.arch") else null,
        io.github.ccch1mneyyy.dsh_app.BuildConfig.BUNNY_RELEASE,
        { path -> context.assets.open(path) },
    )

    private val manifest: JSONObject
    val pinCommit: String
    val abi: String
    val layout: RuntimeDatabaseLayout
    init {
        val bytes = open("mbot/product-manifest.json").use { stream ->
            val result = java.io.ByteArrayOutputStream()
            val chunk = ByteArray(4096)
            while (true) {
                val count = stream.read(chunk)
                if (count < 0) break
                if (result.size() + count > 64 * 1024) throw IOException("bot_assets_invalid")
                result.write(chunk, 0, count)
            }
            result.toByteArray()
        }
        manifest = JSONObject(String(bytes, Charsets.UTF_8))
        val preview = packageName == "io.github.ccch1mneyyy.dsh_app.bunny.preview"
        pinCommit = if (preview) "787f87af8420e55fb7f3c51e254db696e6eb3ab2" else "97818b2890b4acae1c6bd1200a226ff506680628"
        if (manifest.getString("pinCommit") != pinCommit) throw IOException("bot_assets_invalid")
        layout = RuntimeDatabaseLayout.fromManifest(manifest.opt("databaseLayout"))
        abi = manifest.getString("abi")
        // Only the dedicated ARM64 build can opt into non-debug admission.
        if (releasePreview && (!preview || debuggable || abi != "arm64-v8a"))
            throw IOException("bot_assets_invalid")
        if (preview && ((!debuggable && !releasePreview) || layout != RuntimeDatabaseLayout.BUNNY || manifest.optInt("schemaVersion") != 1))
            throw IOException("bot_assets_invalid")
        // A device may advertise translated ABIs. Preview loads directly from
        // this process's signed APK and must match the running 64-bit VM.
        val processMatches = when (abi) {
            "arm64-v8a" -> processArch == "aarch64" || processArch == "arm64"
            "x86_64" -> processArch == "x86_64" || processArch == "amd64"
            else -> throw IOException("bot_architecture_unavailable")
        }
        if (abi !in supportedAbis || (preview && !processMatches)) throw IOException("bot_architecture_unavailable")
        val files = manifest.getJSONObject("files")
        if (files.keys().asSequence().toSet() != names.keys) throw IOException("bot_assets_invalid")
    }
    fun nativeDirectory(apk: String) = "$apk!/lib/$abi"

    fun read(name: String): ByteArray {
        val path = names[name] ?: throw IOException("bot_assets_invalid")
        val entry = manifest.getJSONObject("files").getJSONObject(name)
        val size = entry.getInt("bytes")
        val expected = entry.getString("sha256")
        if (entry.getString("path") != path || size !in 1..64 * 1024 * 1024 || !expected.matches(Regex("[0-9a-f]{64}"))) throw IOException("bot_assets_invalid")
        val bytes = ByteArray(size)
        open("mbot/$path").use { stream ->
            var offset = 0
            while (offset < size) {
                val count = stream.read(bytes, offset, size - offset)
                if (count <= 0) throw IOException("bot_assets_invalid")
                offset += count
            }
            if (stream.read() != -1) throw IOException("bot_assets_invalid")
        }
        val actual = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it.toInt() and 255) }
        if (actual != expected) throw IOException("bot_assets_invalid")
        return bytes
    }
    companion object {
        private val names = mapOf("bootstrap" to "bootstrap.cjs", "runtime" to "runtime.mjs", "filesystem" to "filesystem.mjs",
            "resources" to "resources.json", "sqlite-wrapper" to "sqlite-wrapper.cjs")
    }
}
