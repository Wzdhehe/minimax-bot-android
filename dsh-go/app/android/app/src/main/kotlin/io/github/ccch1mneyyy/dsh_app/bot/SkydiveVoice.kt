// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import android.Manifest
import android.app.Activity
import android.app.KeyguardManager
import android.content.*
import android.content.pm.PackageManager
import android.media.AudioManager
import android.os.*
import io.github.ccch1mneyyy.dsh_app.accounts.AccountBroker
import io.github.ccch1mneyyy.dsh_app.model.BunnyWeb
import java.util.concurrent.*

internal interface VoicePlatform {
    fun checkMain()
    fun permitted(): Boolean
    fun safe(): Boolean
    fun binding(): String
    fun source(): String?
    fun post(block: () -> Unit)
    fun watch(onLock: () -> Unit)
    fun idle()
    fun acquire(lost: () -> Unit, ready: () -> Unit)
    fun capture(t: VoiceTurn, current: () -> Boolean, started: () -> Unit, interrupted: () -> Unit): VoiceClip?
    fun wake()
    fun release()
    fun transcribe(t: VoiceTurn, clip: VoiceClip, source: String, current: () -> Boolean): String
}

private class AndroidVoice(context: Context) : VoicePlatform {
    private val app = context.applicationContext
    private val main = Handler(Looper.getMainLooper())
    private val audio = requireNotNull(app.getSystemService(AudioManager::class.java))
    private val power = requireNotNull(app.getSystemService(PowerManager::class.java))
    private val lock = requireNotNull(app.getSystemService(KeyguardManager::class.java))
    private val mic = SkydiveMic(audio, main)
    private var lease: SkydiveMicService.Lease? = null
    private var prepared = false
    private var watching = false
    private var onLock: (() -> Unit)? = null
    private val screen = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.action == Intent.ACTION_SCREEN_OFF) onLock?.invoke()
        }
    }

    override fun permitted() = app.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
    override fun safe() = permitted() && power.isInteractive && !lock.isKeyguardLocked &&
        !audio.isMicrophoneMute && audio.mode == AudioManager.MODE_NORMAL

    override fun watch(onLock: () -> Unit) {
        this.onLock = onLock
        if (watching) return
        app.registerReceiver(screen, IntentFilter(Intent.ACTION_SCREEN_OFF))
        watching = true
    }

    override fun idle() {
        if (lease == null && watching) {
            app.unregisterReceiver(screen)
            watching = false
            onLock = null
        }
    }

    /** Explicit visible retry only. No permission request, recorder, upload or replay. */
    fun prepareFromVisible(activity: Activity, lockEvent: () -> Unit, ready: (Boolean) -> Unit) {
        checkMain()
        if (lease != null || !activity.hasWindowFocus() || !safe()) return ready(false)
        watch(lockEvent)
        var answered = false
        val ticket = SkydiveMicService.Lease {
            lease = null
            prepared = false
            onLost?.invoke()
            idle()
            if (!answered) ready(false)
        }
        lease = ticket
        ticket.acquire(app) {
            prepared = true
            answered = true
            ticket.expireUnused()
            ready(true)
        }
    }


    private var onLost: (() -> Unit)? = null
    override fun checkMain() = check(Looper.myLooper() == Looper.getMainLooper())
    override fun binding() = AccountBroker.pluginBinding(app)
    override fun source() = BunnyMmx.selected(app)
    override fun post(block: () -> Unit) { main.post(block) }
    override fun acquire(lost: () -> Unit, ready: () -> Unit) {
        if (lease != null && !prepared) return lost()
        onLost = lost
        val ticket = lease ?: SkydiveMicService.Lease {
            lease = null
            lost()
        }
        lease = ticket
        prepared = false
        ticket.acquire(app, ready)
    }

    override fun capture(t: VoiceTurn, current: () -> Boolean, started: () -> Unit, interrupted: () -> Unit) =
        mic.capture(t, current, started, interrupted)

    override fun wake() = mic.wake()
    override fun release() {
        onLost = null
        lease?.close()
        lease = null
        prepared = false
    }

    override fun transcribe(t: VoiceTurn, clip: VoiceClip, source: String, current: () -> Boolean): String {
        val provider = BunnyMmx.voiceProvider(app, source)
        val wav = clip.wav()
        return try {
            BunnyWeb().use { t.recognize(wav, provider, it, current) }
        } finally { wav.fill(0) }
    }
}

/** Owned by one control window. Public methods and emissions are main-thread only. */
class SkydiveVoice internal constructor(private val host: VoicePlatform, private val emit: (Map<String, Any>) -> Unit) {
    constructor(context: Context, emit: (Map<String, Any>) -> Unit) : this(AndroidVoice(context), emit)

    private val capture = lane("skydive-mic")
    private val upload = lane("skydive-asr")
    private val pending = mutableMapOf<String, VoiceTurn>()
    private val seen = linkedSetOf<String>()
    private var held: VoiceTurn? = null
    private var disposed = false
    private fun lane(name: String) = ThreadPoolExecutor(0, 1, 2, TimeUnit.SECONDS,
        ArrayBlockingQueue<Runnable>(2), ThreadFactory { Thread(it, name) })

    fun prepareFromVisible(activity: Activity, ready: (Boolean) -> Unit) {
        host.checkMain()
        if (disposed || pending.isNotEmpty() || host !is AndroidVoice) return ready(false)
        host.prepareFromVisible(activity, ::invalidate, ready)
    }

    private fun idle() {
        if (pending.isEmpty()) host.idle()
    }

    fun start(sessionId: String, runId: String, revision: Long, pressId: String) {
        host.checkMain()
        if (disposed || pressId in pending || pressId.isBlank() || !seen.add(pressId)) return
        if (seen.size > 256) seen.remove(seen.first())
        val t = VoiceTurn(sessionId, runId, revision, pressId)
        fun reject(code: String) = emit(t.event("voiceError") + ("code" to code))
        if (sessionId.isBlank() || revision < 0) return reject("invalid_scope")
        if (!host.permitted()) return reject("permission_required")
        if (!host.safe()) return reject("audio_unavailable")
        if (held != null || pending.size >= 3) return reject("voice_busy")
        val binding = runCatching { host.binding() }.getOrNull() ?: return reject("account_changed")
        val source = runCatching { host.source() }.getOrNull() ?: return reject("asr_unconfigured")
        fun current() = t.live && host.safe() && binding == host.binding() && source == host.source()
        host.watch(::invalidate)
        pending[pressId] = t
        held = t
        host.acquire({ fail(t, "foreground_required") }) {
            if (!t.opening || disposed) return@acquire
            try {
                capture.execute {
                    var code = "audio_interrupted"
                    val clip = try {
                        host.capture(t, ::current, {
                            if (held !== t || !t.opening) return@capture
                            if (!runCatching(::current).getOrDefault(false)) {
                                cancel(t.id)
                            } else if (t.started()) {
                                emit(t.event("recordingStarted") + ("limitSeconds" to VoiceClip.LIMIT_SECONDS))
                            }
                        }, { if (held === t) fail(t, "audio_interrupted") })
                    } catch (_: VoiceLimit) {
                        code = "duration_limit"
                        null
                    } catch (_: Exception) { null }
                    host.post {
                        if (held !== t || !t.live) {
                            clip?.clear()
                            return@post
                        }
                        release(t)
                        when {
                            clip == null -> fail(t, code)
                            !clip.valid -> { clip.clear(); fail(t, "no_speech") }
                            !runCatching(::current).getOrDefault(false) -> { clip.clear(); cancel(t.id) }
                            else -> send(t, clip, source, ::current)
                        }
                    }
                }
            } catch (_: RejectedExecutionException) { fail(t, "voice_busy") }
        }
    }

    fun finish(pressId: String) {
        host.checkMain()
        val t = held?.takeIf { it.id == pressId } ?: return
        if (t.opening) return cancel(pressId)
        if (t.finish()) {
            host.wake()
            if (!host.safe()) cancel(pressId)
        }
    }

    private fun send(t: VoiceTurn, clip: VoiceClip, source: String, current: () -> Boolean) {
        if (!t.claim()) { clip.clear(); return }
        emit(t.event("recognizing"))
        try {
            upload.execute {
                val result = try {
                    check(current())
                    host.transcribe(t, clip, source, current)
                } catch (_: Exception) { null }
                finally { clip.clear() }
                host.post {
                    if (pending[t.id] !== t) return@post
                    if (!runCatching(current).getOrDefault(false)) return@post cancel(t.id)
                    if (result.isNullOrBlank()) return@post fail(t, if (result == null) "asr_failed" else "empty_transcript")
                    if (t.complete()) {
                        pending.remove(t.id)
                        idle()
                        emit(t.event("transcript") + ("text" to result))
                    }
                }
            }
        } catch (_: RejectedExecutionException) { clip.clear(); fail(t, "voice_busy") }
    }

    private fun release(t: VoiceTurn) {
        if (held !== t) return
        held = null
        host.wake()
        host.release()
    }

    private fun fail(t: VoiceTurn, code: String?) {
        if (pending[t.id] !== t) return
        pending.remove(t.id)
        t.cancel()
        release(t)
        idle()
        if (!disposed) emit(if (code == null) t.event("voiceCancelled") else t.event("voiceError") + ("code" to code))
    }

    fun cancel(pressId: String) {
        host.checkMain()
        pending[pressId]?.let { fail(it, null) }
    }

    private fun invalidate() {
        if (held == null) host.release()
        pending.keys.toList().forEach(::cancel)
        idle()
    }

    fun dispose() {
        host.checkMain()
        disposed = true
        invalidate()
        capture.shutdown()
        upload.shutdown()
    }

}
