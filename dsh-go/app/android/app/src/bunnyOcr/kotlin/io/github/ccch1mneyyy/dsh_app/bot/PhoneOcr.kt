// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import android.graphics.BitmapFactory
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

internal object PhoneOcr {
    private val busy = AtomicBoolean()
    private val worker = Executors.newSingleThreadExecutor { Thread(it, "Bunny-OCR").apply { isDaemon = true } }

    // The worker owns its copy even if the caller consumes or wipes the frame on timeout.
    fun read(jpeg: ByteArray): OcrRead {
        if (!busy.compareAndSet(false, true)) return OcrRead.Failure.BUSY
        val copy = jpeg.copyOf()
        val result = worker.submit<List<String>> {
            try {
                val bitmap = BitmapFactory.decodeByteArray(copy, 0, copy.size) ?: error("decode_failed")
                try {
                    val client = TextRecognition.getClient(ChineseTextRecognizerOptions.Builder().build())
                    try {
                        val task = client.process(InputImage.fromBitmap(bitmap, 0))
                        com.google.android.gms.tasks.Tasks.await(task).textBlocks.flatMap { block ->
                            block.lines.map { it.text }
                        }
                    } finally { client.close() }
                } finally { bitmap.recycle() }
            } finally {
                copy.fill(0)
                busy.set(false)
            }
        }
        return try {
            OcrRead.Success(result.get(300, TimeUnit.MILLISECONDS))
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            OcrRead.Failure.INTERRUPTED
        } catch (_: java.util.concurrent.TimeoutException) {
            OcrRead.Failure.TIMEOUT
        } catch (_: java.util.concurrent.ExecutionException) {
            OcrRead.Failure.FAILED
        }
    }
}
