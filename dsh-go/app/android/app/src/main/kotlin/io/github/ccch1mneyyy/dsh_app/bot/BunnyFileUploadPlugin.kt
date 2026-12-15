// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import android.os.Handler
import android.os.Looper
import io.flutter.embedding.engine.plugins.FlutterPlugin
import io.flutter.plugin.common.MethodChannel
import io.github.ccch1mneyyy.dsh_app.model.ModelBrokerFailure
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.asRequestBody
import org.json.JSONObject

private const val MAX_VIDEO_BYTES = 512L * 1024 * 1024
private val VIDEO_MIME = mapOf(
    "mp4" to "video/mp4",
    "mov" to "video/quicktime",
    "avi" to "video/x-msvideo",
    "mkv" to "video/x-matroska",
)

internal fun bunnyVideoMime(name: String): String? =
    VIDEO_MIME[name.substringAfterLast('.', "").lowercase()]

internal fun bunnyCleanUploadName(name: String): String {
    val clean = name.trim()
    if (clean.isEmpty() || clean.length > 200 || clean == "." || clean == ".." ||
        clean.any { it.code < 0x20 || it == '/' || it == '\\' || it == '"' }) {
        throw IllegalArgumentException("invalid_name")
    }
    return clean
}

/** Parses the MiniMax Files API response. Only the opaque file id is used. */
internal fun bunnyUploadFileId(text: String): String {
    val value = try { JSONObject(text) } catch (_: Exception) { throw IllegalArgumentException("upload_invalid_response") }
    val base = value.optJSONObject("base_resp")
    if (base != null && base.optInt("status_code", 0) != 0) throw IllegalArgumentException("upload_rejected")
    val id = value.optJSONObject("file")?.optString("file_id").orEmpty()
    if (!Regex("[A-Za-z0-9._-]{1,128}").matches(id)) throw IllegalArgumentException("upload_invalid_response")
    return id
}

/** Native-only video upload to the MiniMax Files API (`video_understanding`).
 * The provider key is injected natively and never returns to Dart; only the
 * resulting opaque `file_id` crosses the channel. One upload runs at a time. */
class BunnyFileUploadPlugin : FlutterPlugin {
    private var channel: MethodChannel? = null
    private val main = Handler(Looper.getMainLooper())
    private val busy = AtomicBoolean(false)
    private val active = AtomicReference<Call?>(null)
    private val workers = Executors.newSingleThreadExecutor { task ->
        Thread(task, "mbot-bunny-files").apply { isDaemon = true }
    }
    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .writeTimeout(120, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .followRedirects(false)
        .followSslRedirects(false)
        .build()

    override fun onAttachedToEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        val providers = BotProviderStore(binding.applicationContext)
        channel = MethodChannel(binding.binaryMessenger, "minimax/bunny-files").also { methods ->
            methods.setMethodCallHandler { call, result ->
                if (call.method != "uploadVideo") {
                    finish { result.notImplemented() }
                    return@setMethodCallHandler
                }
                val providerId = call.argument<String>("providerId")
                val modelId = call.argument<String>("modelId")
                val path = call.argument<String>("path")
                val name = call.argument<String>("name")
                if (providerId.isNullOrBlank() || providerId.length > 200 || modelId.isNullOrBlank() ||
                    modelId.length > 256 || path.isNullOrBlank() || path.length > 4096 ||
                    name.isNullOrBlank() || name.length > 200) {
                    finish { result.error("invalid_args", "Invalid upload arguments", null) }
                    return@setMethodCallHandler
                }
                val safeName = try { bunnyCleanUploadName(name) } catch (_: Exception) {
                    finish { result.error("invalid_args", "Invalid upload arguments", null) }
                    return@setMethodCallHandler
                }
                val mime = bunnyVideoMime(safeName)
                if (mime == null) {
                    finish { result.error("unsupported_video", "Only MP4, MOV, AVI or MKV video is supported", null) }
                    return@setMethodCallHandler
                }
                val file = File(path)
                if (!file.isFile || !file.canRead() || file.length() <= 0 || file.length() > MAX_VIDEO_BYTES) {
                    finish { result.error("file_invalid", "The selected video is unavailable or too large", null) }
                    return@setMethodCallHandler
                }
                if (!busy.compareAndSet(false, true)) {
                    finish { result.error("upload_busy", "Another upload is already running", null) }
                    return@setMethodCallHandler
                }
                val target = try {
                    providers.resolveUploadTarget(providerId, modelId)
                } catch (failure: ModelBrokerFailure) {
                    busy.set(false)
                    finish { result.error(failure.code.wire, "Provider key or model is unavailable", null) }
                    return@setMethodCallHandler
                } catch (_: Exception) {
                    busy.set(false)
                    finish { result.error("invalid_provider", "Provider settings are unavailable", null) }
                    return@setMethodCallHandler
                }
                val endpoint = try { target.uploadEndpoint() } catch (_: ModelBrokerFailure) {
                    busy.set(false)
                    finish { result.error("unsupported_provider", "This provider cannot upload video files", null) }
                    return@setMethodCallHandler
                } catch (_: Exception) {
                    busy.set(false)
                    finish { result.error("unsupported_provider", "This provider cannot upload video files", null) }
                    return@setMethodCallHandler
                }
                try {
                    workers.execute {
                        var failureCode: String? = null
                        var fileId: String? = null
                        try {
                            val multipart = MultipartBody.Builder().setType(MultipartBody.FORM)
                                .addFormDataPart("purpose", "video_understanding")
                                .addFormDataPart("file", safeName, file.asRequestBody(mime.toMediaTypeOrNull()))
                                .build()
                            val request = Request.Builder().url(endpoint)
                                .header("Authorization", target.authorizationHeader())
                                .post(multipart)
                                .build()
                            val call = client.newCall(request)
                            active.set(call)
                            try {
                                call.execute().use { response ->
                                    if (!response.isSuccessful) {
                                        failureCode = "upload_rejected"
                                    } else {
                                        val text = response.body?.string().orEmpty()
                                        if (text.length > 1_000_000) {
                                            failureCode = "upload_invalid_response"
                                        } else {
                                            try { fileId = bunnyUploadFileId(text) } catch (error: IllegalArgumentException) {
                                                failureCode = error.message ?: "upload_invalid_response"
                                            } catch (_: Exception) {
                                                failureCode = "upload_invalid_response"
                                            }
                                        }
                                    }
                                }
                            } finally { active.compareAndSet(call, null) }
                        } catch (_: Exception) {
                            if (failureCode == null) failureCode = "upload_failed"
                        } finally { busy.set(false) }
                        val code = failureCode
                        val id = fileId
                        finish {
                            if (code != null || id == null) result.error(code ?: "upload_failed", "Video upload failed", null)
                            else result.success(mapOf("fileId" to id))
                        }
                    }
                } catch (_: RejectedExecutionException) {
                    busy.set(false)
                    finish { result.error("upload_failed", "Video upload failed", null) }
                }
            }
        }
    }

    private fun finish(block: () -> Unit) {
        if (Looper.myLooper() == Looper.getMainLooper()) block() else main.post(block)
    }

    override fun onDetachedFromEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        channel?.setMethodCallHandler(null)
        channel = null
        active.getAndSet(null)?.cancel()
        workers.shutdownNow()
    }
}
