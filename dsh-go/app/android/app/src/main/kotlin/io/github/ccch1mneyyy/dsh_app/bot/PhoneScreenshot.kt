// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import android.accessibilityservice.AccessibilityService
import android.annotation.TargetApi
import android.graphics.Bitmap
import android.graphics.Color
import java.io.ByteArrayOutputStream
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import kotlin.math.roundToInt

/** Window-only on API 34+. Never fall back to a whole-display capture.
 * Called on the broker worker. Late callbacks dispose their own hardware buffers. */
@TargetApi(34)
internal object PhoneScreenshot {
    fun take(service: AccessibilityService, window: Int, check: () -> Unit, size: (Int,Int) -> Unit): ByteArray? {
        return take(service, window, 1280, 78, check, size, true)
    }

    fun take(service: AccessibilityService, window: Int, edge: Int, quality: Int, check: () -> Unit,
             size: (Int,Int) -> Unit, original: Boolean = false): ByteArray? {
        val result = CompletableFuture<AccessibilityService.ScreenshotResult?>()
        val callback = object : AccessibilityService.TakeScreenshotCallback {
            override fun onSuccess(shot: AccessibilityService.ScreenshotResult) {
                if (!result.complete(shot)) shot.hardwareBuffer.close()
            }
            override fun onFailure(code: Int) {
                result.complete(null)
            }
        }
        check()
        try {
            service.takeScreenshotOfWindow(window,service.mainExecutor,callback)
        } catch (_: SecurityException) {
            return null
        }
        val received = try {
            result.get(1500,TimeUnit.MILLISECONDS)
        } catch (_: TimeoutException) {
            if (!result.complete(null)) result.getNow(null)?.hardwareBuffer?.close()
            null
        } catch (e: InterruptedException) {
            if (!result.complete(null)) result.getNow(null)?.hardwareBuffer?.close()
            Thread.currentThread().interrupt()
            throw PhoneStop("phone_stopped")
        } ?: return null
        received.hardwareBuffer.use { buffer ->
            check()
            if (buffer.width.toLong()*buffer.height > 12_000_000L) return null
            val gpu = Bitmap.wrapHardwareBuffer(buffer,received.colorSpace) ?: return null
            val pixels = try { gpu.copy(Bitmap.Config.ARGB_8888,false) } finally { gpu.recycle() }
            if (pixels == null) return null
            try {
                check()
                return encode(pixels, edge, quality, size, original)
            } finally { pixels.recycle() }
        }
    }

    private fun encode(pixels: Bitmap, edge: Int, quality: Int, size: (Int,Int) -> Unit, original: Boolean): ByteArray? {
        val scale = minOf(1f, edge.toFloat() / maxOf(pixels.width,pixels.height))
        val out = Bitmap.createScaledBitmap(pixels,(pixels.width*scale).roundToInt().coerceAtLeast(1),
            (pixels.height*scale).roundToInt().coerceAtLeast(1),true)
        try {
            // A protected surface may come back as a blank image.
            var visible = false
            for (x in 0 until out.width step 16) for (y in 0 until out.height step 16) {
                val color = out.getPixel(x,y)
                if (Color.alpha(color)>0 && (color and 0xffffff) != 0) visible = true
            }
            if (!visible) return null
            val bytes = ByteArrayOutputStream()
            if (!out.compress(Bitmap.CompressFormat.JPEG,quality,bytes) || bytes.size() !in 1..524288) return null
            // Existing PhoneFlow uses original bounds for coordinate mapping.
            if (original) size(pixels.width,pixels.height)
            else size(out.width,out.height)
            return bytes.toByteArray()
        } finally { if (out !== pixels) out.recycle() }
    }
}
