// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.res.AssetFileDescriptor
import android.net.Uri
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import io.flutter.embedding.engine.plugins.FlutterPlugin
import io.flutter.embedding.engine.plugins.activity.ActivityAware
import io.flutter.embedding.engine.plugins.activity.ActivityPluginBinding
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import io.flutter.plugin.common.PluginRegistry
import io.github.ccch1mneyyy.dsh_app.MainActivity
import io.github.ccch1mneyyy.dsh_app.isolation.BunnyLocalFileBounds
import io.github.ccch1mneyyy.dsh_app.isolation.BunnyLocalFileException
import io.github.ccch1mneyyy.dsh_app.isolation.BunnyLocalFileRegistry
import java.io.Closeable
import java.io.File
import java.io.FileNotFoundException
import java.io.InputStream
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ThreadFactory
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/**
 * SAF-backed local file references for Bunny. Picking opens one document with
 * read-only access and keeps the descriptor in the Main registry; only an
 * opaque id, display name, mime and optional size cross to Flutter/guest. No
 * cache copy, path, URI or persistable permission is produced by this plugin.
 */
class BunnyLocalFilesPlugin : FlutterPlugin, ActivityAware, MethodChannel.MethodCallHandler,
    PluginRegistry.ActivityResultListener {
    private data class Prepared(
        val afd: AssetFileDescriptor,
        val pfd: ParcelFileDescriptor,
        val startOffset: Long,
        val seekable: Boolean,
        val stream: InputStream?,
        val size: Long?,
        val declaredLength: Long?,
        val name: String,
        val mime: String,
    ) : Closeable {
        override fun close() {
            try { stream?.close() } catch (_: Exception) { }
            try { afd.close() } catch (_: Exception) { }
            try { pfd.close() } catch (_: Exception) { }
        }
    }

    private lateinit var context: Context
    private var channel: MethodChannel? = null
    private var binding: ActivityPluginBinding? = null
    private val main = Handler(Looper.getMainLooper())
    private val worker = ThreadPoolExecutor(
        4, 4, 30L, TimeUnit.SECONDS, ArrayBlockingQueue<Runnable>(8),
        ThreadFactory { task -> Thread(task, "mbot-bunny-local-files").apply { isDaemon = true } },
        ThreadPoolExecutor.AbortPolicy()
    ).apply { allowCoreThreadTimeOut(true) }
    private var picking = false
    private var pendingPick: MethodChannel.Result? = null
    private var pendingProbe: MethodChannel.Result? = null
    private var probeSignal: CancellationSignal? = null
    private var probeTimeout: Runnable? = null
    private var probeToken = 0L

    override fun onAttachedToEngine(flutterEngine: FlutterPlugin.FlutterPluginBinding) {
        context = flutterEngine.applicationContext
        channel = MethodChannel(flutterEngine.binaryMessenger, CHANNEL).also { it.setMethodCallHandler(this) }
    }

    override fun onDetachedFromEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        channel?.setMethodCallHandler(null)
        channel = null
        cancelPending()
        runCatching { BunnyLocalFileRegistry.releaseAll() }
        worker.shutdownNow()
    }

    override fun onAttachedToActivity(binding: ActivityPluginBinding) {
        this.binding = binding
        binding.addActivityResultListener(this)
    }

    override fun onDetachedFromActivityForConfigChanges() {
        binding?.removeActivityResultListener(this)
        binding = null
        cancelPending()
    }

    override fun onReattachedToActivityForConfigChanges(binding: ActivityPluginBinding) = onAttachedToActivity(binding)

    override fun onDetachedFromActivity() {
        onDetachedFromActivityForConfigChanges()
        picking = false
    }

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        when (call.method) {
            "pick" -> pick(call, result)
            "registerMedia" -> registerMedia(call, result)
            "reserveTask" -> {
                try {
                    BunnyLocalFileRegistry.reserveTask(call.argument<String>("fileId") ?: "",
                        call.argument<String>("scope") ?: "")
                    result.success(null)
                } catch (error: BunnyLocalFileException) {
                    result.error(error.code, "Local file is unavailable", null)
                }
            }
            "authorize" -> {
                val raw = call.argument<List<*>>("fileIds")
                if (raw == null || raw.any { it !is String }) {
                    result.error("invalid_args", "Invalid file ids", null); return
                }
                try {
                    @Suppress("UNCHECKED_CAST")
                    BunnyLocalFileRegistry.authorize(raw as List<String>)
                    result.success(null)
                } catch (error: BunnyLocalFileException) {
                    result.error(error.code, "Local file is unavailable", null)
                }
            }
            "revokeTurn" -> { BunnyLocalFileRegistry.revokeTurn(); result.success(null) }
            "endTurn" -> { BunnyLocalFileRegistry.endTurn(); result.success(null) }
            "release" -> {
                val id = call.argument<String>("fileId")
                if (id == null) result.error("invalid_args", "Invalid file id", null)
                else { BunnyLocalFileRegistry.release(id); result.success(null) }
            }
            "releaseAll" -> { BunnyLocalFileRegistry.releaseAll(); result.success(null) }
            else -> result.notImplemented()
        }
    }

    private fun pick(call: MethodCall, result: MethodChannel.Result) {
        val activity = binding?.activity
        if (activity == null || !MainActivity.inForeground || call.argument<Boolean>("userGesture") != true) {
            result.error("unavailable", "File selection needs a foreground tap", null); return
        }
        if (picking || pendingPick != null || pendingProbe != null) {
            result.error("busy", "A file selection is already active", null); return
        }
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        picking = true
        pendingPick = result
        try {
            activity.startActivityForResult(intent, REQUEST)
        } catch (_: ActivityNotFoundException) {
            picking = false; pendingPick = null
            result.error("unavailable", "No system file selector", null)
        } catch (_: Exception) {
            picking = false; pendingPick = null
            result.error("unavailable", "No system file selector", null)
        }
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?): Boolean {
        if (requestCode != REQUEST) return false
        picking = false
        val result = pendingPick ?: return true
        pendingPick = null
        if (resultCode != Activity.RESULT_OK || data == null) {
            result.success(null); return true
        }
        val clipCount = data.clipData?.itemCount ?: if (data.data != null) 1 else 0
        if (clipCount != 1) {
            result.error("invalid_selection", "Select one file", null); return true
        }
        val uri = data.clipData?.getItemAt(0)?.uri ?: data.data
        if (uri == null || uri.scheme != "content") {
            result.error("local_file_unavailable", "Unsupported file", null); return true
        }
        val token = ++probeToken
        val signal = CancellationSignal()
        probeSignal = signal
        pendingProbe = result
        val timeout = Runnable {
            if (probeToken != token) return@Runnable
            probeToken += 1
            probeSignal = null
            probeTimeout = null
            try { signal.cancel() } catch (_: Exception) { }
            val waiting = pendingProbe
            pendingProbe = null
            waiting?.error("local_file_unavailable", "File is not available", null)
        }
        probeTimeout = timeout
        main.postDelayed(timeout, 30_000L)
        try {
            worker.execute {
                var prepared: Prepared? = null
                var failure = "local_file_unavailable"
                try {
                    prepared = probe(uri, signal)
                } catch (error: BunnyLocalFileException) {
                    failure = error.code
                } catch (_: Throwable) {
                    failure = "local_file_unavailable"
                }
                val value = prepared
                main.post {
                    if (probeToken != token) { value?.close(); return@post }
                    main.removeCallbacks(timeout)
                    probeTimeout = null
                    probeSignal = null
                    val waiting = pendingProbe
                    pendingProbe = null
                    if (value == null) {
                        waiting?.error(failure, "File is not available", null)
                        return@post
                    }
                    try {
                        val id = BunnyLocalFileRegistry.add(value.afd, value.pfd, value.startOffset,
                            value.seekable, value.stream, value.size, value.declaredLength,
                            value.name, value.mime, "file")
                        waiting?.success(mapOf(
                            "fileId" to id,
                            "name" to value.name,
                            "mime" to value.mime,
                            "size" to value.size,
                            "seekable" to value.seekable,
                        ))
                    } catch (error: BunnyLocalFileException) {
                        value.close()
                        waiting?.error(error.code, "File is not available", null)
                    } catch (_: Throwable) {
                        value.close()
                        waiting?.error("local_file_unavailable", "File is not available", null)
                    }
                }
            }
        } catch (_: Exception) {
            probeToken += 1
            try { signal.cancel() } catch (_: Exception) { }
            main.removeCallbacks(timeout)
            probeTimeout = null
            probeSignal = null
            pendingProbe = null
            result.error("local_file_unavailable", "File is not available", null)
        }
        return true
    }

    private data class MediaFile(
        val pfd: ParcelFileDescriptor,
        val size: Long,
        val name: String,
        val mime: String,
    )

    /**
     * Registers an image file already materialized by the app's own picker in
     * an app cache directory. No path or bytes leave Main; callers receive only
     * an opaque id and bounded metadata. The model broker later re-checks the
     * turn grant, registered type and byte limit when reading it.
     */
    private fun registerMedia(call: MethodCall, result: MethodChannel.Result) {
        if (!MainActivity.inForeground) {
            result.error("unavailable", "Media registration needs the app in foreground", null); return
        }
        val path = call.argument<String>("path")
        val rawName = call.argument<String>("name")
        val mime = call.argument<String>("mime")
        if (path.isNullOrEmpty() || path.length > 1024 || path.contains('\u0000') ||
            rawName == null || mime == null) {
            result.error("invalid_args", "Invalid media registration", null); return
        }
        try {
            worker.execute {
                var owned: ParcelFileDescriptor? = null
                var failure = "local_file_unavailable"
                var response: Map<String, Any?>? = null
                try {
                    val media = openMedia(path, rawName, mime)
                    owned = media.pfd
                    val id = BunnyLocalFileRegistry.add(null, media.pfd, 0L, true, null, media.size,
                        null, media.name, media.mime, "image")
                    response = mapOf(
                        "fileId" to id,
                        "name" to media.name,
                        "mime" to media.mime,
                        "size" to media.size,
                        "seekable" to true,
                    )
                    owned = null
                } catch (error: BunnyLocalFileException) {
                    failure = error.code
                } catch (_: Throwable) {
                    failure = "local_file_unavailable"
                }
                val leftover = owned
                main.post {
                    val value = response
                    if (value != null) {
                        result.success(value)
                    } else {
                        try { leftover?.close() } catch (_: Exception) { }
                        val code = when (failure) {
                            "file_too_large", "invalid_image", "invalid_file",
                            "local_file_revoked", "insufficient_space", "local_file_unavailable" -> failure
                            else -> "local_file_unavailable"
                        }
                        result.error(code, "Media is not available", null)
                    }
                }
            }
        } catch (_: Exception) {
            result.error("local_file_unavailable", "Media is not available", null)
        }
    }

    private fun openMedia(path: String, rawName: String, mimeArg: String): MediaFile {
        val file = try { File(path).canonicalFile } catch (_: Exception) {
            throw BunnyLocalFileException("invalid_image")
        }
        val roots = listOfNotNull(context.cacheDir, context.externalCacheDir).mapNotNull {
            try { it.canonicalFile } catch (_: Exception) { null }
        }
        if (roots.none { root -> file.path == root.path || file.path.startsWith(root.path + File.separator) } ||
            !file.isFile || !file.canRead()) {
            throw BunnyLocalFileException("invalid_image")
        }
        val safeName = rawName.substringAfterLast('/').substringAfterLast('\\')
            .filter { it >= ' ' && it != '\u007f' && it != '"' }.take(255).ifEmpty { "image.jpg" }
        val ext = safeName.substringAfterLast('.', "").lowercase()
        val mime = when (ext) {
            "jpg", "jpeg" -> "image/jpeg"
            "png" -> "image/png"
            "gif" -> "image/gif"
            "webp" -> "image/webp"
            else -> throw BunnyLocalFileException("invalid_image")
        }
        if (mimeArg != mime) throw BunnyLocalFileException("invalid_image")
        val size = try { file.length() } catch (_: Exception) {
            throw BunnyLocalFileException("local_file_unavailable")
        }
        if (size <= 0) throw BunnyLocalFileException("invalid_image")
        if (size > MAX_MEDIA_IMAGE_BYTES) throw BunnyLocalFileException("file_too_large")
        val pfd = try {
            ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
        } catch (_: Exception) {
            throw BunnyLocalFileException("local_file_unavailable")
        }
        try {
            val fd = pfd.fileDescriptor
            val actual = try { Os.fstat(fd).st_size } catch (_: Exception) {
                throw BunnyLocalFileException("local_file_unavailable")
            }
            if (actual != size || actual <= 0) throw BunnyLocalFileException("local_file_unavailable")
            if (actual > MAX_MEDIA_IMAGE_BYTES) throw BunnyLocalFileException("file_too_large")
            val header = ByteArray(12)
            val count = try {
                Os.pread(fd, header, 0, minOf(header.size, actual.toInt()), 0L)
            } catch (_: Exception) {
                throw BunnyLocalFileException("local_file_unavailable")
            }
            if (!imageMagic(mime, header, count)) throw BunnyLocalFileException("invalid_image")
            return MediaFile(pfd, actual, safeName, mime)
        } catch (error: Exception) {
            try { pfd.close() } catch (_: Exception) { }
            throw if (error is BunnyLocalFileException) error else BunnyLocalFileException("local_file_unavailable")
        }
    }

    private fun imageMagic(mime: String, header: ByteArray, count: Int): Boolean {
        fun at(index: Int) = header[index].toInt() and 0xff
        fun ascii(offset: Int, text: String) = count >= offset + text.length &&
            text.indices.all { index -> at(offset + index) == text[index].code }
        return when (mime) {
            "image/jpeg" -> count >= 3 && at(0) == 0xff && at(1) == 0xd8 && at(2) == 0xff
            "image/png" -> count >= 8 && at(0) == 0x89 && at(1) == 0x50 && at(2) == 0x4e && at(3) == 0x47 &&
                at(4) == 0x0d && at(5) == 0x0a && at(6) == 0x1a && at(7) == 0x0a
            "image/gif" -> ascii(0, "GIF87a") || ascii(0, "GIF89a")
            "image/webp" -> count >= 12 && ascii(0, "RIFF") && ascii(8, "WEBP")
            else -> false
        }
    }

    private fun probe(uri: Uri, signal: CancellationSignal): Prepared {
        var name = "file"
        var reported: Long? = null
        try {
            context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
                null, null, null, signal)?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val ni = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    val si = cursor.getColumnIndex(OpenableColumns.SIZE)
                    if (ni >= 0 && !cursor.isNull(ni)) name = cursor.getString(ni).orEmpty()
                    if (si >= 0 && !cursor.isNull(si)) reported = cursor.getLong(si).takeIf { it >= 0 }
                }
            }
        } catch (_: SecurityException) {
            throw BunnyLocalFileException("local_file_revoked")
        } catch (_: Exception) {
            if (signal.isCanceled) throw BunnyLocalFileException("local_file_unavailable")
        }
        val safeName = name.substringAfterLast('/').substringAfterLast('\\')
            .filter { it >= ' ' && it != '\u007f' && it != '"' }.take(255).ifEmpty { "file" }
        val mime = try {
            context.contentResolver.getType(uri)?.takeIf { it.matches(MIME) }
        } catch (_: Exception) { null } ?: "application/octet-stream"
        val afd = try {
            context.contentResolver.openAssetFileDescriptor(uri, "r", signal)
        } catch (_: SecurityException) {
            throw BunnyLocalFileException("local_file_revoked")
        } catch (error: ErrnoException) {
            throw BunnyLocalFileException(if (error.errno == OsConstants.ENOSPC) "insufficient_space" else "local_file_unavailable")
        } catch (_: FileNotFoundException) {
            throw BunnyLocalFileException("local_file_unavailable")
        } catch (_: Exception) {
            throw BunnyLocalFileException("local_file_unavailable")
        } ?: throw BunnyLocalFileException("local_file_unavailable")
        try {
            val pfd = afd.parcelFileDescriptor ?: throw BunnyLocalFileException("local_file_unavailable")
            val startOffset = if (afd.startOffset >= 0L) afd.startOffset else 0L
            val declaredLength = try {
                BunnyLocalFileBounds.declaredLimit(afd.length)
            } catch (_: IllegalArgumentException) {
                throw BunnyLocalFileException("local_file_unavailable")
            }
            val fd = pfd.fileDescriptor ?: throw BunnyLocalFileException("local_file_unavailable")
            val seekable = try {
                Os.lseek(fd, 0, OsConstants.SEEK_CUR)
                true
            } catch (error: SecurityException) {
                throw BunnyLocalFileException("local_file_revoked")
            } catch (_: ErrnoException) {
                false
            }
            if (seekable) {
                val end = try {
                    Os.lseek(fd, 0, OsConstants.SEEK_END)
                } catch (_: SecurityException) {
                    throw BunnyLocalFileException("local_file_revoked")
                } catch (_: ErrnoException) {
                    null
                }
                if (end != null) {
                    try { Os.lseek(fd, startOffset, OsConstants.SEEK_SET) } catch (_: Exception) { }
                }
                val physical = if (end != null && end >= startOffset) {
                    try {
                        BunnyLocalFileBounds.physicalLength(end, startOffset)
                    } catch (_: IllegalArgumentException) {
                        throw BunnyLocalFileException("local_file_unavailable")
                    }
                } else {
                    null
                }
                val size = try {
                    if (declaredLength != null) {
                        BunnyLocalFileBounds.effectiveSize(declaredLength, physical, null)
                    } else {
                        physical
                    }
                } catch (_: IllegalArgumentException) {
                    throw BunnyLocalFileException("local_file_unavailable")
                }
                if (size == null) throw BunnyLocalFileException("local_file_unavailable")
                return Prepared(afd, pfd, startOffset, true, null, size, declaredLength, safeName, mime)
            }
            val size = try {
                BunnyLocalFileBounds.effectiveSize(declaredLength, null, reported)
            } catch (_: IllegalArgumentException) {
                throw BunnyLocalFileException("local_file_unavailable")
            }
            val stream = try {
                afd.createInputStream()
            } catch (_: SecurityException) {
                throw BunnyLocalFileException("local_file_revoked")
            } catch (_: Exception) {
                throw BunnyLocalFileException("local_file_unavailable")
            }
            return Prepared(afd, pfd, startOffset, false, stream, size, declaredLength, safeName, mime)
        } catch (error: Exception) {
            try { afd.close() } catch (_: Exception) { }
            throw if (error is BunnyLocalFileException) error else BunnyLocalFileException("local_file_unavailable")
        }
    }

    private fun cancelPending() {
        probeToken += 1
        probeTimeout?.let { main.removeCallbacks(it) }
        probeTimeout = null
        try { probeSignal?.cancel() } catch (_: Exception) { }
        probeSignal = null
        val pick = pendingPick
        pendingPick = null
        pick?.success(null)
        val probe = pendingProbe
        pendingProbe = null
        probe?.error("local_file_unavailable", "File selection was cancelled", null)
        picking = false
    }

    companion object {
        private const val CHANNEL = "minimax/bunny-local-files"
        private const val REQUEST = 0x6D4C
        private const val MAX_MEDIA_IMAGE_BYTES = 10 * 1024 * 1024
        private val MIME = Regex("^[A-Za-z0-9][A-Za-z0-9!#^_.+-]{0,63}/[A-Za-z0-9][A-Za-z0-9!#^_.+-]{0,63}$")
    }
}
