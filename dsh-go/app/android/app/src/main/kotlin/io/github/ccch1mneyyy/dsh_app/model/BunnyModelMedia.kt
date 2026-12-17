// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.model

import android.util.Base64
import io.github.ccch1mneyyy.dsh_app.isolation.BunnyLocalFileException
import io.github.ccch1mneyyy.dsh_app.isolation.BunnyLocalFileRegistry
import org.json.JSONArray
import org.json.JSONObject

private const val MAX_IMAGE_BYTES = 10 * 1024 * 1024
private const val MAX_TOTAL_MEDIA_BYTES = 20 * 1024 * 1024
private val MEDIA_ID = Regex("^lf_[A-Za-z0-9_-]{8,120}$")
private val MEDIA_MIMES = setOf("image/jpeg", "image/png", "image/gif", "image/webp")
private fun validMediaName(value: String): Boolean = value.length in 1..255 && value.none { ch -> ch == '/' || ch == '\\' || ch.code < 0x20 || ch.code == 0x7f || ch == '"' }

/**
 * Replaces JS media reference markers with provider-shaped inline data after
 * the small request has crossed the isolated bridge. Only images registered by
 * Main's SAF/cache registry and authorized for the active turn are read; the
 * per-image and per-request totals are bounded and re-checked while reading.
 * The raw path/URI never crosses any bridge or reaches the model.
 */
internal fun materializeBunnyMediaRefs(root: Any, apiFormat: String) {
    var remaining = MAX_TOTAL_MEDIA_BYTES
    fun reject(): Nothing = throw ModelBrokerFailure(ModelBrokerCode.INVALID_REQUEST)
    fun replace(value: Any?): Any? { return when (value) {
        is JSONArray -> {
            for (index in 0 until value.length()) {
                val child = value.opt(index)
                val next = replace(child)
                if (next !== child) value.put(index, next)
            }
            value
        }
        is JSONObject -> {
            if (value.length() == 1 && value.has("mbot_media_ref")) {
                val ref = value.opt("mbot_media_ref") as? JSONObject ?: reject()
                val id = ref.opt("id") as? String ?: reject()
                val mime = ref.opt("mime") as? String ?: reject()
                val name = ref.opt("name") as? String ?: reject()
                if (ref.length() != 3 || !MEDIA_ID.matches(id) || mime !in MEDIA_MIMES ||
                    !validMediaName(name)) reject()
                val bytes = try {
                    BunnyLocalFileRegistry.readMedia(id, "image", mime,
                        minOf(MAX_IMAGE_BYTES, remaining))
                } catch (_: BunnyLocalFileException) {
                    reject()
                } catch (_: Exception) {
                    reject()
                }
                remaining -= bytes.size
                val data = Base64.encodeToString(bytes, Base64.NO_WRAP)
                return when (apiFormat) {
                    "anthropic-messages" -> JSONObject().put("type", "image").put("source",
                        JSONObject().put("type", "base64").put("media_type", mime).put("data", data))
                    "google-generative-ai" -> JSONObject().put("inlineData",
                        JSONObject().put("mimeType", mime).put("data", data))
                    "openai-responses" -> JSONObject().put("type", "input_image")
                        .put("image_url", "data:" + mime + ";base64," + data)
                    "openai-completions" -> JSONObject().put("type", "image_url")
                        .put("image_url", JSONObject().put("url", "data:" + mime + ";base64," + data))
                    else -> reject()
                }
            }
            val keys = value.keys()
            while (keys.hasNext()) {
                val key = keys.next()
                val child = value.opt(key)
                val next = replace(child)
                if (next !== child) value.put(key, next)
            }
            value
        }
        else -> value
    }
    }
    replace(root)
}
