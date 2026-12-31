// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot.duplex.engine

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import java.util.ArrayDeque
import java.util.concurrent.Executors

internal interface Sink : AutoCloseable {
    fun write(samples: FloatArray, offset: Int, rate: Int): Int
    fun playing(): Boolean
}

internal class AndroidSink : Sink {
    private var track: AudioTrack? = null
    private var frames = 0L

    override fun write(samples: FloatArray, offset: Int, rate: Int): Int {
        if (track?.sampleRate != rate) {
            close()
            val mono = AudioFormat.CHANNEL_OUT_MONO
            val format = AudioFormat.ENCODING_PCM_FLOAT
            val min = AudioTrack.getMinBufferSize(rate, mono, format)
            check(min > 0)
            track = AudioTrack.Builder().setAudioAttributes(AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                .setAudioFormat(AudioFormat.Builder().setSampleRate(rate)
                    .setChannelMask(mono).setEncoding(format).build())
                .setBufferSizeInBytes(maxOf(min, rate * 4 / 10)).build()
            track!!.play()
        }
        return track!!.write(samples, offset, samples.size - offset, AudioTrack.WRITE_NON_BLOCKING)
            .also { check(it >= 0); frames += it }
    }

    override fun playing() = track?.let { (it.playbackHeadPosition.toLong() and 0xffffffffL) < frames } == true

    override fun close() {
        val old = track ?: return
        track = null
        frames = 0
        try { old.pause(); old.flush() } finally { old.release() }
    }
}

internal class Playback(private val sink: Sink, private val failed: () -> Unit) : AutoCloseable {
    private class Chunk(val data: FloatArray, val rate: Int, var offset: Int = 0) {
        val ms get() = ((data.size - offset) * 1000 + rate - 1) / rate
    }
    private val queue = ArrayDeque<Chunk>()
    private val worker = Executors.newSingleThreadExecutor()
    private var draining = false
    private var muted = false
    private var closed = false
    private var drops = 0L
    private var queued = 0

    @Synchronized fun add(data: FloatArray, rate: Int) {
        if (closed || muted || data.isEmpty()) return
        val chunk = Chunk(data, rate)
        while (queue.isNotEmpty() && (queued + chunk.ms > 2000 || queue.size >= 64)) {
            queued -= queue.removeFirst().ms
            drops++
        }
        if (chunk.ms > 2000) { drops++; return }
        queue.addLast(chunk)
        queued += chunk.ms
        if (!draining) {
            draining = true
            worker.execute {
                try {
                    while (!Thread.interrupted()) {
                        val written = synchronized(this) {
                            val head = queue.peek()
                            if (head == null) { draining = false; return@execute }
                            val n = sink.write(head.data, head.offset, head.rate)
                            queued -= head.ms
                            head.offset += n
                            queued += head.ms
                            if (head.offset == head.data.size) queue.removeFirst()
                            n
                        }
                        if (written == 0) Thread.sleep(10)
                    }
                } catch (_: InterruptedException) {
                    Thread.currentThread().interrupt()
                } catch (_: Exception) { failed() }
            }
        }
    }

    @Synchronized fun report(s: Stats) = s.copy(playing = queued > 0 || sink.playing(),
        audioQueueMs = queued, audioDrops = drops)

    @Synchronized fun mute(value: Boolean) {
        muted = value
        if (value) {
            queue.clear()
            queued = 0
            sink.close()
        }
    }

    @Synchronized override fun close() {
        closed = true
        worker.shutdownNow()
        mute(true)
    }
}
