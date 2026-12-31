// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot.duplex.engine

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Base64

/** 100 ms lookahead, 200 ms hangover. Preserve the entire second if any
 * 20 ms block is active. No overlapping PCM or speech-triggered scheduling. */
internal class AudioUnits {
    private val tail = ShortArray(1600)
    private val pcm = ByteBuffer.allocate(64000).order(ByteOrder.LITTLE_ENDIAN)
    private var hang = 0
    private var noise = 32.0
    var silent = false
        private set

    fun encode(input: ShortArray): String {
        require(input.size == 16000)
        var active = hang > 0
        for (offset in input.indices step 320) {
            var sum = 0L
            for (i in offset until offset + 320) sum += input[i] * input[i]
            val rms = kotlin.math.sqrt(sum / 320.0)
            if (rms > maxOf(72.0, noise * 2.2)) {
                active = true
                hang = 15
            } else {
                noise += (rms - noise) * 0.025
                if (hang > 0) hang--
            }
        }
        silent = !active
        if (active) {
            pcm.clear()
            for (v in tail) pcm.putFloat(v / 32768f)
            for (i in 0 until input.size - tail.size) pcm.putFloat(input[i] / 32768f)
        }
        input.copyInto(tail, 0, input.size - tail.size)
        return if (active) Base64.getEncoder().encodeToString(pcm.array()) else ZERO
    }

    fun clear() {
        tail.fill(0)
        pcm.array().fill(0)
    }

    private companion object {
        val ZERO = Base64.getEncoder().encodeToString(ByteArray(64000))
    }
}
