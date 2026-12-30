// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import android.annotation.SuppressLint
import android.media.*
import android.os.Build
import android.os.Handler
import android.os.SystemClock
import java.util.concurrent.locks.LockSupport

/** Single producer. Stop unparks this thread, never waits for the network or a blocking read. */
internal class SkydiveMic(private val audio: AudioManager, private val main: Handler) {
    @Volatile private var worker: Thread? = null
    fun wake() = LockSupport.unpark(worker)

    @SuppressLint("MissingPermission") // Checked by SkydiveVoice before dispatch and immediately before start.
    fun capture(turn: VoiceTurn, current: () -> Boolean, started: () -> Unit, interrupted: () -> Unit): VoiceClip? {
        if (!turn.opening || !current()) return null
        val min = AudioRecord.getMinBufferSize(16000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        check(min > 0)
        val clip = VoiceClip()
        val frame = ShortArray(VoiceClip.FRAME)
        val record = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, 16000,
            AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min, 6400))
        var success = false
        var registered = false
        val session = record.audioSessionId
        val callback = object : AudioManager.AudioRecordingCallback() {
            override fun onRecordingConfigChanged(configs: MutableList<AudioRecordingConfiguration>) {
                if (Build.VERSION.SDK_INT >= 29 && configs.any {
                        it.clientAudioSessionId == session && it.isClientSilenced
                    }) interrupted()
            }
        }
        try {
            worker = Thread.currentThread()
            check(record.state == AudioRecord.STATE_INITIALIZED)
            audio.registerAudioRecordingCallback(callback, main)
            registered = true
            if (!current() || !turn.opening) return null
            record.startRecording()
            check(record.recordingState == AudioRecord.RECORDSTATE_RECORDING)
            if (!turn.opening) return null
            val start = SystemClock.elapsedRealtime()
            main.post(started)
            var offset = 0
            var lastRead = start
            var nextCheck = start
            while (turn.capturing) {
                val now = SystemClock.elapsedRealtime()
                if (now >= nextCheck) {
                    check(current() && record.recordingState == AudioRecord.RECORDSTATE_RECORDING)
                    if (Build.VERSION.SDK_INT >= 29) check(record.activeRecordingConfiguration?.isClientSilenced != true)
                    nextCheck = now + 100
                }
                check(now - lastRead < 1000)
                if (now - start >= VoiceClip.LIMIT_SECONDS * 1000L) throw VoiceLimit()
                val count = record.read(frame, offset, frame.size - offset, AudioRecord.READ_NON_BLOCKING)
                check(count >= 0)
                if (count == 0) {
                    LockSupport.parkNanos(8_000_000)
                    continue
                }
                lastRead = now
                offset += count
                if (offset == frame.size) {
                    clip.append(frame)
                    if (clip.full) throw VoiceLimit()
                    offset = 0
                }
            }
            if (!turn.live) return null
            if (SystemClock.elapsedRealtime() - start >= VoiceClip.LIMIT_SECONDS * 1000L) throw VoiceLimit()
            if (Build.VERSION.SDK_INT >= 29) check(record.activeRecordingConfiguration?.isClientSilenced != true)
            check(record.recordingState == AudioRecord.RECORDSTATE_RECORDING)
            clip.tail(frame, offset)
            success = true
            return clip
        } finally {
            worker = null
            runCatching { record.stop() }
            if (registered) runCatching { audio.unregisterAudioRecordingCallback(callback) }
            record.release()
            frame.fill(0)
            if (!success) clip.clear()
        }
    }
}
internal class VoiceLimit : Exception()
