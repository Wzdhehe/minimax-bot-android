// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot.duplex.engine

import android.Manifest
import android.annotation.SuppressLint
import android.app.KeyguardManager
import android.content.*
import android.content.pm.PackageManager
import android.media.*
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.AudioEffect
import android.media.audiofx.NoiseSuppressor
import android.os.*
import java.util.concurrent.Executors

/** Supplied by the native authorization owner. valid() must be fast and revocation sticky. */
internal interface WindowGrant {
    fun valid(): Boolean
    fun capture(profile: Profile): Frame?
}

internal class NativeMedia(private val context: Context, private val grant: WindowGrant) : Media {
    private val manager = context.getSystemService(AudioManager::class.java)!!
    private val power = context.getSystemService(PowerManager::class.java)!!
    private val lock = context.getSystemService(KeyguardManager::class.java)!!
    private val worker = Executors.newSingleThreadExecutor()
    @Volatile private var mic: AudioRecord? = null
    @Volatile private var enabled = true
    @Volatile private var generation = 0L
    @Synchronized fun microphone(on: Boolean) {
        if (enabled == on || closed) return
        enabled = on
        generation++
        if (!on) runCatching { mic?.stop() }
    }
    private val effects = mutableListOf<AudioEffect>()
    @Volatile private var closed = false
    @Volatile private var end: ((String) -> Unit)? = null
    private val playback = Playback(AndroidSink()) { end?.invoke("playback_failed") }
    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
        .setOnAudioFocusChangeListener { if (it < 0) end?.invoke("focus_lost") }.build()
    private val screen = object : BroadcastReceiver() {
        override fun onReceive(c: Context, intent: Intent) {
            if (intent.action == Intent.ACTION_SCREEN_OFF) end?.invoke("screen_off")
        }
    }

    override fun valid() = !closed && power.isInteractive && !lock.isKeyguardLocked &&
        context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED &&
        manager.mode !in listOf(AudioManager.MODE_IN_CALL, AudioManager.MODE_RINGTONE,
            AudioManager.MODE_IN_COMMUNICATION) && grant.valid()

    @SuppressLint("MissingPermission")
    override fun start(unit: (ShortArray) -> Unit, stop: (String) -> Unit) {
        check(valid())
        val record = allocate(stop)
        check(valid())
        read(record, unit, stop)
    }

    @SuppressLint("MissingPermission")
    @Synchronized private fun allocate(stop: (String) -> Unit): AudioRecord {
        check(!closed && end == null)
        end = stop
        context.registerReceiver(screen, IntentFilter(Intent.ACTION_SCREEN_OFF))
        check(manager.requestAudioFocus(focus) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED)
        val mono = AudioFormat.CHANNEL_IN_MONO
        val encoding = AudioFormat.ENCODING_PCM_16BIT
        val min = AudioRecord.getMinBufferSize(16000, mono, encoding)
        check(min > 0)
        val record = AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION,
            16000, mono, encoding, maxOf(min * 2, 16000))
        mic = record
        check(record.state == AudioRecord.STATE_INITIALIZED)
        fun enable(make: () -> AudioEffect?) {
            runCatching { make()?.let { effects.add(it); it.enabled = true } }
        }
        if (AcousticEchoCanceler.isAvailable()) enable { AcousticEchoCanceler.create(record.audioSessionId) }
        if (NoiseSuppressor.isAvailable()) enable { NoiseSuppressor.create(record.audioSessionId) }
        return record
    }

    private fun read(record: AudioRecord, unit: (ShortArray) -> Unit, stop: (String) -> Unit) {
        worker.execute {
            try {
                var seen = -1L
                while (!closed) {
                    val data = ShortArray(16000)
                    val ticket = generation
                    var count = 0
                    if (enabled && seen != ticket) {
                        synchronized(this) {
                            if (!closed && enabled && ticket == generation) {
                                record.startRecording()
                                check(record.recordingState == AudioRecord.RECORDSTATE_RECORDING)
                                seen = ticket
                            }
                        }
                    }
                    while (!closed && count < data.size) {
                        if (!valid()) { stop("input_revoked"); return@execute }
                        if (!enabled || generation != ticket || seen != ticket) {
                            data.fill(0)
                            Thread.sleep((data.size-count)/16L)
                            break
                        }
                        if (record.activeRecordingConfiguration?.isClientSilenced == true) {
                            stop("input_revoked"); return@execute
                        }
                        val n = record.read(data, count, minOf(data.size - count,1600), AudioRecord.READ_BLOCKING)
                        if (generation != ticket) continue
                        check(n > 0)
                        count += n
                    }
                    if (ticket != generation || !enabled) data.fill(0)
                    if (!closed) unit(data)
                }
            } catch (_: Exception) { if (!closed) stop("microphone_failed") }
        }
    }

    override fun capture(profile: Profile) = if (valid()) grant.capture(profile) else null
    override fun play(samples: FloatArray, rate: Int) = playback.add(samples, rate)
    override fun mute(value: Boolean) = playback.mute(value)
    override fun report(stats: Stats) = playback.report(stats.copy(recording = enabled && mic != null && !closed))

    @Synchronized override fun close() {
        if (closed) return
        closed = true
        end = null
        runCatching { mic?.stop() }
        worker.shutdownNow()
        effects.forEach { runCatching { it.release() } }
        effects.clear()
        runCatching { mic?.release() }
        mic = null
        runCatching { playback.close() }
        runCatching { manager.abandonAudioFocusRequest(focus) }
        runCatching { context.unregisterReceiver(screen) }
    }
}
