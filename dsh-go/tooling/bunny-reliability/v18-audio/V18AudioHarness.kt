// SPDX-License-Identifier: AGPL-3.0-only
// V18 independent audio acceptance harness. Real product modules + synthetic audio
// and local in-process transport/provider doubles. No Android OS, device mic or network.
package io.github.ccch1mneyyy.dsh_app.bot

import io.github.ccch1mneyyy.dsh_app.model.MmxTransport
import io.github.ccch1mneyyy.dsh_app.model.NativeProvider
import io.github.ccch1mneyyy.dsh_app.model.ProviderCall
import io.github.ccch1mneyyy.dsh_app.model.ProviderResponse
import okio.Buffer
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.locks.LockSupport

internal object Log {
    var failures = 0
    var defects = 0
    fun row(status: String, name: String, detail: String = "") {
        val clean = detail.replace("\t", " ").replace("\n", " ").take(900)
        println("$status\t$name\t$clean")
    }
    fun pass(name: String, detail: String = "") = row("PASS", name, detail)
    fun defect(name: String, detail: String = "") { defects++; row("DEFECT", name, detail) }
    fun check(name: String, ok: Boolean, detail: String = "") {
        if (ok) pass(name, detail) else { failures++; row("FAIL", name, detail) }
    }
    fun observe(name: String, detail: String) = row("INFO", name, detail)
}

private fun ByteArray.containsAscii(text: String): Boolean {
    val needle = text.toByteArray(Charsets.US_ASCII)
    if (needle.isEmpty() || size < needle.size) return false
    outer@ for (i in 0..size - needle.size) {
        for (j in needle.indices) if (this[i + j] != needle[j]) continue@outer
        return true
    }
    return false
}

internal class Rig(
    private val sound: Boolean = true,
    private val framesTarget: Int = 750,
    private val silentRange: IntRange = IntRange.EMPTY,
    private val acquireMode: String = "ready",
    private val holdNetwork: Boolean = false,
    private val startedTwice: Boolean = false,
    private val autoInterruptAt: Int = -1,
    private val tailSamples: Int = 0,
    private val acquireScript: List<String>? = null,
    private val soundPattern: ((Int) -> Boolean)? = null,
) : VoicePlatform, AutoCloseable {
    val mainThread = Thread.currentThread()
    val queue = LinkedBlockingQueue<() -> Unit>()
    val events = CopyOnWriteArrayList<Map<String, Any>>()
    @Volatile var relay: ((Map<String, Any>) -> Unit)? = null
    val voice = SkydiveVoice(this) { data ->
        queue.add {
            events.add(data)
            relay?.invoke(data)
        }
    }

    val acquireCalls = AtomicInteger()
    val releaseCalls = AtomicInteger()
    val wakeCalls = AtomicInteger()
    val captureCalls = AtomicInteger()
    val captureStarts = AtomicInteger()
    val captureExits = AtomicInteger()
    val captureNormal = AtomicInteger()
    val captureFrames = AtomicInteger()
    val requests = AtomicInteger()
    val cancellations = AtomicInteger()
    val executes = AtomicInteger()
    val requestBytes = AtomicInteger(-1)
    val wavBytes = AtomicInteger(-1)
    val multipartRiffSize = AtomicInteger(-1)
    val requestOneShot = AtomicBoolean(false)
    val releasedBeforeRequest = AtomicBoolean(false)
    val multipartHasModel = AtomicBoolean(false)
    val multipartHasFormat = AtomicBoolean(false)
    val multipartHasFilename = AtomicBoolean(false)
    val multipartHasWavHeader = AtomicBoolean(true)
    val watchCalls = AtomicInteger()
    val idleCalls = AtomicInteger()
    val observedAt10sRequests = AtomicInteger(-1)
    @Volatile var framesReady = CountDownLatch(1)
    val requested = CountDownLatch(1)
    val networkGate = CountDownLatch(if (holdNetwork) 1 else 0)

    @Volatile var permission = true
    @Volatile var safeFlag = true
    @Volatile var bindingValue: String? = "acct|1"
    @Volatile var sourceValue: String? = "fixture"
    @Volatile var lock: (() -> Unit)? = null
    @Volatile var watchActive = false
    @Volatile var haveLease = false
    @Volatile var deferredReady: (() -> Unit)? = null
    @Volatile var deferredLost: (() -> Unit)? = null
    @Volatile var captureThread: Thread? = null
    private var acquireIndex = 0

    var status = 200
    var contentType: String? = "application/json"
    var answerText: Any = "synthetic"
    var rawOverride: ByteArray? = null
    var throwOnExecute: IOException? = null

    class JsonValue(val raw: Any)

    private fun buildAnswer(): ByteArray = rawOverride ?: run {
        val value = answerText
        val obj = JSONObject()
        if (value is JsonValue) obj.put("text", value.raw) else obj.put("text", value)
        obj.toString().toByteArray(Charsets.UTF_8)
    }

    private fun sampleAt(index: Int): Short {
        val on = soundPattern?.invoke(index) ?: (sound && index !in silentRange)
        return if (on) 3100 else 0
    }

    val transport = MmxTransport { req ->
        check(req.url.encodedPath == "/v1/speech_to_text")
        val body = req.body ?: error("missing body")
        requestOneShot.set(body.isOneShot())
        val buf = Buffer()
        body.writeTo(buf)
        val bytes = buf.readByteArray()
        requestBytes.set(bytes.size)
        multipartHasModel.set(bytes.containsAscii("asr-1.0"))
        multipartHasFormat.set(bytes.containsAscii("response_format"))
        multipartHasFilename.set(bytes.containsAscii("speech.wav"))
        multipartHasWavHeader.set(bytes.containsAscii("RIFF") && bytes.containsAscii("WAVE"))
        val riff = run {
            val n = "RIFF".toByteArray(Charsets.US_ASCII)
            var idx = -1
            outer@ for (i in 0..bytes.size - 4) {
                for (j in 0..3) if (bytes[i + j] != n[j]) continue@outer
                idx = i; break
            }
            if (idx >= 0 && idx + 8 <= bytes.size) {
                (bytes[idx + 4].toInt() and 255) or ((bytes[idx + 5].toInt() and 255) shl 8) or
                    ((bytes[idx + 6].toInt() and 255) shl 16) or ((bytes[idx + 7].toInt() and 255) shl 24)
            } else -1
        }
        multipartRiffSize.set(riff)
        object : ProviderCall {
            private val cancelled = AtomicBoolean(false)
            override fun execute(): ProviderResponse {
                if (cancelled.get()) throw IOException("Canceled")
                executes.incrementAndGet()
                throwOnExecute?.let { throw it }
                requests.incrementAndGet()
                releasedBeforeRequest.set(releaseCalls.get() > 0)
                requested.countDown()
                if (!networkGate.await(5, TimeUnit.SECONDS)) throw IOException("fixture timeout")
                if (cancelled.get()) throw IOException("Canceled")
                return ProviderResponse(status, contentType, ByteArrayInputStream(buildAnswer()))
            }
            override fun cancel() {
                cancellations.incrementAndGet()
                cancelled.set(true)
                networkGate.countDown()
            }
            override fun close() {}
        }
    }

    override fun checkMain() {
        check(Thread.currentThread() === mainThread) { "called off main: " + Thread.currentThread().name }
    }
    override fun permitted() = permission
    override fun safe() = permission && safeFlag
    override fun binding(): String = bindingValue ?: throw IllegalStateException("no account")
    override fun source(): String? = sourceValue
    override fun post(block: () -> Unit) { queue.add(block) }
    override fun watch(onLock: () -> Unit) { watchCalls.incrementAndGet(); lock = onLock; watchActive = true }

    override fun idle() {
        idleCalls.incrementAndGet()
        if (!haveLease && watchActive) {
            lock = null
            watchActive = false
        }
    }

    override fun acquire(lost: () -> Unit, ready: () -> Unit) {
        acquireCalls.incrementAndGet()
        val mode = acquireScript?.getOrNull(acquireIndex++) ?: acquireMode
        when (mode) {
            "fail_sync" -> lost()
            "fail_async" -> queue.add { lost() }
            "defer" -> { deferredReady = ready; deferredLost = lost }
            else -> { haveLease = true; ready() }
        }
    }

    override fun capture(t: VoiceTurn, current: () -> Boolean, started: () -> Unit, interrupted: () -> Unit): VoiceClip? {
        captureCalls.incrementAndGet()
        captureThread = Thread.currentThread()
        var sent = 0
        try {
            if (!t.opening || !current()) return null
            val clip = VoiceClip()
            post(started)
            if (startedTwice) post(started)
            captureStarts.incrementAndGet()
            while (t.capturing) {
                if (!current()) throw IllegalStateException("unsafe")
                if (sent < framesTarget) {
                    val frame = ShortArray(VoiceClip.FRAME) { sampleAt(sent) }
                    clip.append(frame)
                    sent++
                    captureFrames.set(sent)
                    if (sent == 500) observedAt10sRequests.set(requests.get())
                    if (clip.full) throw VoiceLimit()
                    if (sent == framesTarget) framesReady.countDown()
                    if (sent == autoInterruptAt) queue.add { interrupted() }
                } else {
                    framesReady.countDown()
                    LockSupport.parkNanos(1_000_000)
                    if (!current()) throw IllegalStateException("unsafe")
                }
            }
            if (!t.live) return null
            if (!current()) throw IllegalStateException("unsafe")
            if (tailSamples > 0) clip.tail(ShortArray(VoiceClip.FRAME), tailSamples)
            captureNormal.incrementAndGet()
            return clip
        } finally {
            captureExits.incrementAndGet()
        }
    }

    override fun wake() { wakeCalls.incrementAndGet() }
    override fun release() {
        releaseCalls.incrementAndGet()
        haveLease = false
        deferredReady = null
    }

    override fun transcribe(t: VoiceTurn, clip: VoiceClip, source: String, current: () -> Boolean): String {
        val wav = clip.wav()
        wavBytes.set(wav.size)
        val provider = NativeProvider("", "https://api.minimax.cn", "test-only")
        return try {
            t.recognize(wav, provider, transport, current)
        } finally {
            wav.fill(0)
        }
    }

    fun pumpUntil(desc: String, timeoutMs: Long = 6000, cond: () -> Boolean) {
        val deadline = System.nanoTime() + timeoutMs * 1_000_000
        while (!cond()) {
            val remain = (deadline - System.nanoTime()) / 1_000_000
            if (remain <= 0) throw AssertionError("timeout waiting for " + desc + "; events=" + events.map { it["type"] })
            val task = queue.poll(minOf(remain, 25), TimeUnit.MILLISECONDS)
            if (task != null) task.invoke()
        }
    }

    fun pumpQuiet(ms: Long = 80) {
        val deadline = System.nanoTime() + ms * 1_000_000
        while (true) {
            val remain = (deadline - System.nanoTime()) / 1_000_000
            if (remain <= 0) return
            val task = queue.poll(remain, TimeUnit.MILLISECONDS) ?: return
            task.invoke()
        }
    }

    fun types(): List<String> = events.map { it["type"] as String }

    fun waitEvent(type: String, timeoutMs: Long = 6000): Map<String, Any> {
        pumpUntil("event " + type, timeoutMs) { events.any { it["type"] == type } }
        return events.first { it["type"] == type }
    }

    fun waitEventCount(type: String, count: Int, timeoutMs: Long = 6000) {
        pumpUntil("event " + type + " x" + count, timeoutMs) { events.count { it["type"] == type } >= count }
    }

    fun startVoice(pressId: String = "press-a", session: String = "window", run: String = "run", revision: Long = 9) {
        voice.start(session, run, revision, pressId)
    }

    fun failDeferredAcquire() { deferredLost?.invoke() }

    fun completeDeferredAcquire() {
        val ready = deferredReady
        deferredReady = null
        ready?.invoke()
    }

    override fun close() {
        networkGate.countDown()
        runCatching { voice.dispose() }
        runCatching { pumpUntil("watch cleared", 2000) { !watchActive } }
        runCatching { pumpQuiet(40) }
    }

    companion object {
        fun voiceThreads(): List<String> = Thread.getAllStackTraces().keys
            .filter { it.isAlive && (it.name.startsWith("skydive-mic") || it.name.startsWith("skydive-asr")) }
            .map { it.name }

        fun waitNoVoiceThreads(timeoutMs: Long = 5000): List<String> {
            val deadline = System.nanoTime() + timeoutMs * 1_000_000
            while (System.nanoTime() < deadline) {
                val live = voiceThreads()
                if (live.isEmpty()) return emptyList()
                Thread.sleep(25)
            }
            return voiceThreads()
        }
    }
}

/** Mirrors SkydiveBridge.voiceFactory mapping (SkydiveBridge.kt:41-53) and SkyWindow.voiceEvent
 *  gate (SkyWindow.kt:507-556) over real SkyInput + real SkydiveVoice. Android View/Service are not executed. */
internal class Chain(rig: Rig) {
    val rig = rig
    val ownerEvents = CopyOnWriteArrayList<Triple<String, SkyStamp, String>>()
    val skyVoice = object : SkyVoice {
        override fun start(id: SkyStamp) =
            rig.voice.start(id.session, id.run, id.revision, id.press)
        override fun finish(id: String) = rig.voice.finish(id)
        override fun cancel(id: String) = rig.voice.cancel(id)
        override fun dispose() = rig.voice.dispose()
    }
    val input = SkyInput(skyVoice) { type, id, value -> ownerEvents.add(Triple(type, id, value)) }

    init {
        rig.relay = { a ->
            val id = input.active
            if (id != null) {
                val match = a["sessionId"] == id.session && a["runId"] == id.run &&
                    a["pressId"] == id.press && (a["revision"] as? Number)?.toLong() == id.revision
                if (match) {
                    if (!rig.permission) {
                        input.abort()
                    } else {
                        val type = a["type"] as? String
                        if (type != null) {
                            val value = when (type) {
                                "transcript" -> (a["text"] as? String).orEmpty()
                                "voiceError" -> (a["code"] as? String).orEmpty()
                                else -> ""
                            }
                            if (type == "transcript" && value.isBlank() && !input.held) {
                                input.abort()
                            } else {
                                input.receive(id, type, value)
                            }
                        }
                    }
                }
            }
        }
    }

    fun types(): List<String> = ownerEvents.map { it.first }
}

internal fun expectTypes(name: String, actual: List<String>, expected: List<String>) {
    Log.check(name + "_sequence", actual == expected, "actual=" + actual + " expected=" + expected)
}

internal fun a(actual: Any?, expected: Any?, name: String) {
    Log.check(name, actual == expected, "actual=" + actual + " expected=" + expected)
}

fun main() {
    Log.observe("harness", "host JVM Kotlin; synthetic PCM16 frames; local in-process MmxTransport; no Android runtime, no device, no network")
    skyInputAndSlide()
    voicePipeline()
    chainEndToEnd()
    android14PrepareSimulation()
    resourceLifecycle()
    if (Log.failures > 0) {
        Log.row("SUMMARY", "kotlin-harness", "failures=" + Log.failures + " defects=" + Log.defects)
        kotlin.system.exitProcess(1)
    }
    Log.row("SUMMARY", "kotlin-harness", "failures=0 defects=" + Log.defects)
}

internal fun skyInputAndSlide() {
    try {
        val calls = mutableListOf<String>()
        val events = mutableListOf<String>()
        lateinit var input: SkyInput
        val voice = object : SkyVoice {
            override fun start(id: SkyStamp) { calls.add("start:" + id.press) }
            override fun finish(id: String) { calls.add("finish:" + id) }
            override fun cancel(id: String) { calls.add("cancel:" + id) }
            override fun dispose() { calls.add("dispose") }
        }
        input = SkyInput(voice) { type, _, _ -> events.add(type) }
        repeat(100) { input.toggle() }
        a(input.voiceMode, false, "sky_standby_toggle_100x_ends_keyboard_mode")
        a(calls.size, 0, "sky_standby_toggle_100x_no_voice_calls")
        a(input.begin(SkyStamp("s", "r", 1, "p0"), false), false, "sky_begin_not_allowed_false")
        input.up(false); input.up(true)
        input.toggle()
        a(input.voiceMode, true, "sky_toggle_enters_voice_mode")
        a(calls.size, 0, "sky_idle_no_recorder_start")
        a(events.size, 0, "sky_idle_no_events")

        val slide = SkySlide(64, 8)
        slide.down(11, 124f)
        a(slide.move(11, 61f), false, "sky_slide_63dp_not_cancelled")
        a(slide.move(11, 60f), true, "sky_slide_64dp_cancelled_exact")
        a(slide.move(11, 65f), true, "sky_slide_hysteresis_59dp_stays_cancelled")
        a(slide.move(11, 68f), true, "sky_slide_hysteresis_56dp_edge_stays_cancelled")
        a(slide.move(11, 69f), false, "sky_slide_55dp_slides_back")
        a(slide.move(7, 300f), null, "sky_slide_wrong_pointer_null")
        slide.down(3, 300f)
        a(slide.move(3, 236f), true, "sky_slide_64dp_cancelled_exact_again")
        val s2 = SkySlide(54, 12)
        s2.down(1, 100f)
        a(s2.move(1, 47f), false, "sky_slide_custom_threshold_53_not_cancelled")
        a(s2.move(1, 46f), true, "sky_slide_custom_threshold_54_cancelled")

        val callLog = mutableListOf<String>()
        val evLog = mutableListOf<Pair<String, String>>()
        val v2 = object : SkyVoice {
            override fun start(id: SkyStamp) { callLog.add("start:" + id.press) }
            override fun finish(id: String) { callLog.add("finish:" + id) }
            override fun cancel(id: String) { callLog.add("cancel:" + id) }
            override fun dispose() { callLog.add("dispose") }
        }
        val in2 = SkyInput(v2) { type, _, value -> evLog.add(type to value) }
        in2.toggle()
        val st = SkyStamp("s", "r", 1, "p1")
        a(in2.begin(st, true), true, "sky_press_begin_true")
        a(in2.begin(st, true), false, "sky_press_second_begin_rejected")
        in2.toggle()
        a(in2.voiceMode, true, "sky_mode_toggle_blocked_while_held")
        a(in2.receive(st, "recordingStarted", ""), true, "sky_receive_recordingStarted")
        a(in2.receive(st, "recordingStarted", ""), false, "sky_duplicate_recordingStarted_rejected")
        a(in2.receive(st, "recognizing", ""), false, "sky_recognizing_before_release_rejected")
        in2.up(false)
        a(in2.receive(st, "recognizing", ""), true, "sky_receive_recognizing_after_release")
        a(in2.receive(st, "transcript", "final text"), true, "sky_receive_transcript")
        a(in2.receive(st, "transcript", "final text"), false, "sky_duplicate_transcript_rejected")
        in2.up(false)
        a(in2.receive(st, "voiceCancelled", ""), false, "sky_event_after_idle_rejected")
        a(in2.receive(st.copy(run = "old"), "transcript", "late"), false, "sky_old_run_rejected")
        expectTypes("sky_lifecycle_events", evLog.map { it.first },
            listOf("pressStarted", "recordingStarted", "pressReleased", "recognizing", "transcript"))
        a(evLog.last().second, "final text", "sky_transcript_value_preserved")
        a(callLog, listOf("start:p1", "finish:p1"), "sky_lifecycle_voice_calls_once")

        val callLog3 = mutableListOf<String>()
        val evLog3 = mutableListOf<String>()
        val v3 = object : SkyVoice {
            override fun start(id: SkyStamp) { callLog3.add("start") }
            override fun finish(id: String) { callLog3.add("finish") }
            override fun cancel(id: String) { callLog3.add("cancel") }
            override fun dispose() { callLog3.add("dispose") }
        }
        val in3 = SkyInput(v3) { type, _, _ -> evLog3.add(type) }
        in3.toggle()
        val c1 = SkyStamp("s", "r", 1, "cancel-starting")
        a(in3.begin(c1, true), true, "sky_begin_cancel_starting")
        in3.up(false)
        in3.up(true)
        a(evLog3.count { it == "voiceCancelled" }, 1, "sky_cancel_starting_single_voiceCancelled")
        a(callLog3.count { it == "cancel" }, 1, "sky_cancel_starting_voice_cancel_once")
        val c2 = SkyStamp("s", "r", 1, "cancel-recording")
        a(in3.begin(c2, true), true, "sky_begin_cancel_recording")
        a(in3.receive(c2, "recordingStarted", ""), true, "sky_cancel_recording_started")
        in3.up(true)
        in3.abort(); in3.up(true)
        a(evLog3.count { it == "voiceCancelled" }, 2, "sky_cancel_recording_single_voiceCancelled")
        a(callLog3.count { it == "finish" }, 0, "sky_cancel_never_finish")
        a(callLog3.count { it == "cancel" }, 2, "sky_cancel_voice_cancel_each_time")
        val c3 = SkyStamp("s", "r", 1, "dispose-active")
        a(in3.begin(c3, true), true, "sky_begin_before_dispose")
        in3.dispose()
        a(evLog3.count { it == "voiceCancelled" }, 3, "sky_dispose_active_emits_voiceCancelled")
        a(callLog3.takeLast(2), listOf("cancel", "dispose"), "sky_dispose_order")
        a(in3.begin(c3, true), false, "sky_begin_after_dispose_false")

        val calls5 = mutableListOf<String>()
        val events5 = mutableListOf<Triple<String, String, String>>()
        val v5 = object : SkyVoice {
            override fun start(id: SkyStamp) { calls5.add("start:" + id.press) }
            override fun finish(id: String) { calls5.add("finish:" + id) }
            override fun cancel(id: String) { calls5.add("cancel:" + id) }
            override fun dispose() { calls5.add("dispose") }
        }
        val in5 = SkyInput(v5) { type, id, value -> events5.add(Triple(type, id.press, value)) }
        in5.toggle()
        val pA = SkyStamp("s", "r", 1, "A")
        val pB = SkyStamp("s", "r", 1, "B")
        a(in5.begin(pA, true), true, "sky_interleave_A_begin")
        a(in5.receive(pA, "recordingStarted", ""), true, "sky_interleave_A_started")
        in5.up(false)
        a(in5.receive(pA, "recognizing", ""), true, "sky_interleave_A_recognizing")
        a(in5.begin(pB, true), false, "sky_interleave_B_begin_rejected_while_recognizing")
        val modeBefore = in5.voiceMode
        in5.toggle()
        val toggleChanged = in5.voiceMode != modeBefore
        if (toggleChanged) {
            Log.defect("sky_toggle_allowed_while_recognizing",
                "SkyInput.toggle checks only held (SkyState.kt:108-110); RECOGNIZING is !held; " +
                "voiceMode changed " + modeBefore + "->" + in5.voiceMode + "; SkyWindow.switch only blocks holding/dragging " +
                "(SkyWindow.kt:300-308) and submit only blocks voiceMode (SkyWindow.kt:282); typed submit + late transcript can both dispatch")
            in5.toggle()
        } else {
            Log.pass("sky_toggle_blocked_while_recognizing")
        }
        a(in5.receive(pA, "transcript", "voiceA"), true, "sky_interleave_A_transcript_after_toggle")
        a(in5.begin(pB, true), true, "sky_interleave_B_begin_after_idle")
        a(in5.receive(pB, "recordingStarted", ""), true, "sky_interleave_B_started")
        in5.up(false)
        a(in5.receive(pB, "recognizing", ""), true, "sky_interleave_B_recognizing")
        a(in5.receive(pB, "transcript", "voiceB"), true, "sky_interleave_B_transcript")
        Log.pass("sky_input_scenarios", "done")
    } catch (t: Throwable) {
        Log.row("FAIL", "sky_input_scenarios", t.javaClass.simpleName + ": " + t.message)
        Log.failures++
    }
}

internal fun runOneHold(rig: Rig, pressId: String = "press-a", release: (() -> Unit)? = null): List<String> {
    rig.startVoice(pressId)
    rig.pumpUntil("recordingStarted or terminal", 6000) {
        rig.events.any { it["type"] == "recordingStarted" || it["type"] == "voiceError" || it["type"] == "voiceCancelled" }
    }
    if (rig.events.any { it["type"] == "recordingStarted" }) {
        rig.framesReady.await(4, TimeUnit.SECONDS)
        if (release != null) release() else rig.voice.finish(pressId)
        rig.pumpUntil("terminal after release", 6000) {
            rig.events.any { it["type"] == "transcript" || it["type"] == "voiceError" || it["type"] == "voiceCancelled" }
        }
        rig.pumpQuiet(80)
    }
    return rig.types()
}

internal fun voicePipeline() {
    try {
        Rig(sound = true, framesTarget = 750, silentRange = 200..500).use { r ->
            val types = runOneHold(r)
            expectTypes("voice_15s_single_upload_events", types, listOf("recordingStarted", "recognizing", "transcript"))
            a(r.requests.get(), 1, "voice_15s_requests_exactly_one")
            a(r.wavBytes.get(), 480044, "voice_15s_wav_bytes_full_15s")
            a(r.multipartRiffSize.get(), 480036, "voice_15s_multipart_riff_size_full_15s")
            a(r.requestOneShot.get(), true, "voice_15s_request_body_one_shot")
            a(r.multipartHasModel.get(), true, "voice_15s_multipart_model_asr_1_0")
            a(r.multipartHasFormat.get(), true, "voice_15s_multipart_response_format")
            a(r.multipartHasFilename.get(), true, "voice_15s_multipart_filename_speech_wav")
            a(r.multipartHasWavHeader.get(), true, "voice_15s_multipart_riff_header")
            a(r.captureFrames.get(), 750, "voice_15s_frames_captured_750")
            a(r.observedAt10sRequests.get(), 0, "voice_15s_no_upload_at_10s_boundary")
            a(r.releasedBeforeRequest.get(), true, "voice_15s_recorder_released_before_request")
            a(r.watchActive, false, "voice_15s_watch_unregistered_after")
            a(r.releaseCalls.get() >= 1, true, "voice_15s_platform_release_called")
            a(r.events.last()["text"], "synthetic", "voice_15s_transcript_value")
            a(r.events.last()["pressId"], "press-a", "voice_15s_transcript_pressId")
            val before = r.requests.get()
            r.pumpQuiet(120)
            a(r.requests.get(), before, "voice_15s_no_extra_requests_after_transcript")
            a(r.types().count { it == "transcript" }, 1, "voice_15s_single_transcript")
        }

        run {
            val clip = VoiceClip()
            repeat(14) { clip.append(ShortArray(320) { 3100 }) }
            a(clip.valid, false, "clip_14_frames_280ms_invalid")
            clip.append(ShortArray(320) { 3100 })
            a(clip.valid, true, "clip_15_frames_300ms_valid")
            a(clip.wav().size, 44 + 4800 * 2, "clip_15_frames_wav_9644")
        }
        run {
            val clip = VoiceClip()
            repeat(15) { clip.append(ShortArray(320) { 0 }) }
            a(clip.valid, false, "clip_15_frames_silent_invalid_no_speech")
        }
        run {
            val clip = VoiceClip()
            repeat(20) { clip.append(ShortArray(320) { 3100 }) }
            clip.tail(ShortArray(320) { 3100 }, 107)
            a(clip.wav().size, 44 + (6400 + 107) * 2, "clip_partial_tail_retained")
        }
        run {
            val clip = VoiceClip()
            repeat(2999) { clip.append(ShortArray(320) { 3100 }) }
            a(clip.full, false, "clip_2999_frames_not_full")
            a(clip.valid, true, "clip_2999_frames_valid")
            a(clip.wav().size, 44 + 959680 * 2, "clip_2999_frames_wav_size")
            clip.append(ShortArray(320) { 3100 })
            a(clip.full, true, "clip_3000_frames_full")
            a(clip.valid, false, "clip_3000_frames_invalid")
            a(runCatching { clip.wav() }.isFailure, true, "clip_full_wav_refuses")
            a(runCatching { clip.append(ShortArray(320) { 0 }) }.isFailure, true, "clip_append_after_full_rejects")
        }

        for ((label, frames) in listOf("silent_750" to 750, "short_160ms" to 8, "short_280ms" to 14)) {
            val sound = label != "silent_750"
            Rig(sound = sound, framesTarget = frames).use { r ->
                val types = runOneHold(r)
                expectTypes("voice_" + label + "_events", types, listOf("recordingStarted", "voiceError"))
                a(r.events.last()["code"], "no_speech", "voice_" + label + "_code_no_speech")
                a(r.requests.get(), 0, "voice_" + label + "_zero_upload")
                a(r.watchActive, false, "voice_" + label + "_watch_cleared")
                a(r.releaseCalls.get() >= 1, true, "voice_" + label + "_release_called")
            }
        }
        Rig(sound = true, framesTarget = 15).use { r ->
            val types = runOneHold(r)
            expectTypes("voice_300ms_boundary_events", types, listOf("recordingStarted", "recognizing", "transcript"))
            a(r.wavBytes.get(), 9644, "voice_300ms_boundary_wav_9644")
            a(r.multipartRiffSize.get(), 9636, "voice_300ms_boundary_riff_size_9636")
            a(r.requests.get(), 1, "voice_300ms_boundary_one_upload")
        }

        Rig(sound = true, framesTarget = 3000).use { r ->
            r.startVoice("limit")
            r.pumpUntil("duration_limit", 6000) { r.events.any { it["type"] == "voiceError" } }
            val e = r.events.first { it["type"] == "voiceError" }
            a(e["code"], "duration_limit", "voice_60s_duration_limit_code")
            a(r.requests.get(), 0, "voice_60s_zero_upload")
            a(r.captureFrames.get(), 3000, "voice_60s_frames_3000")
            a(r.watchActive, false, "voice_60s_watch_cleared")
            a(r.releaseCalls.get() >= 1, true, "voice_60s_release_called")
        }

        Rig(sound = true, framesTarget = 750).use { r ->
            r.startVoice("cancel")
            r.waitEvent("recordingStarted")
            r.framesReady.await(4, TimeUnit.SECONDS)
            r.voice.cancel("cancel")
            r.waitEvent("voiceCancelled")
            r.pumpQuiet(120)
            a(r.requests.get(), 0, "voice_cancel_recording_zero_upload")
            a(r.types().count { it == "voiceCancelled" }, 1, "voice_cancel_recording_single_cancel")
            a(r.types().none { it == "transcript" }, true, "voice_cancel_recording_no_transcript")
            a(r.watchActive, false, "voice_cancel_recording_watch_cleared")
            a(r.releaseCalls.get() >= 1, true, "voice_cancel_recording_release_called")
        }

        Rig(acquireMode = "defer").use { r ->
            r.startVoice("early")
            r.pumpUntil("acquire attempted", 3000) { r.acquireCalls.get() == 1 }
            r.voice.finish("early")
            r.waitEvent("voiceCancelled")
            a(r.captureCalls.get(), 0, "voice_early_release_no_capture")
            r.completeDeferredAcquire()
            r.pumpQuiet(120)
            a(r.captureCalls.get(), 0, "voice_early_release_late_ready_no_capture")
            a(r.requests.get(), 0, "voice_early_release_zero_upload")
            a(r.types().count { it == "recordingStarted" }, 0, "voice_early_release_no_recordingStarted")
            a(r.watchActive, false, "voice_early_release_watch_cleared")
        }

        Rig().use { r ->
            r.permission = false
            r.startVoice("p-perm")
            r.waitEvent("voiceError")
            a(r.events.last()["code"], "permission_required", "voice_reject_permission_required")
            r.pumpQuiet(60)
            r.permission = true; r.safeFlag = false
            r.startVoice("p-safe")
            r.waitEventCount("voiceError", 2)
            a(r.events.last()["code"], "audio_unavailable", "voice_reject_audio_unavailable_mute_call")
            r.safeFlag = true
            r.startVoice("p-scope", session = " ")
            r.waitEventCount("voiceError", 3)
            a(r.events.last()["code"], "invalid_scope", "voice_reject_invalid_scope_blank_session")
            r.startVoice("p-rev", revision = -1)
            r.waitEventCount("voiceError", 4)
            a(r.events.last()["code"], "invalid_scope", "voice_reject_invalid_scope_negative_revision")
            r.bindingValue = null
            r.startVoice("p-binding")
            r.waitEventCount("voiceError", 5)
            a(r.events.last()["code"], "account_changed", "voice_reject_account_changed")
            r.bindingValue = "acct|1"; r.sourceValue = null
            r.startVoice("p-source")
            r.waitEventCount("voiceError", 6)
            a(r.events.last()["code"], "asr_unconfigured", "voice_reject_asr_unconfigured")
            r.pumpQuiet(80)
            a(r.acquireCalls.get(), 0, "voice_rejections_zero_acquire")
            a(r.watchCalls.get(), 0, "voice_rejections_zero_watch")
            a(r.captureCalls.get(), 0, "voice_rejections_zero_capture")
            a(r.requests.get(), 0, "voice_rejections_zero_upload")
        }

        Rig(sound = true, framesTarget = 750).use { r ->
            r.startVoice("call")
            r.waitEvent("recordingStarted")
            r.framesReady.await(4, TimeUnit.SECONDS)
            r.safeFlag = false
            r.waitEvent("voiceError")
            a(r.events.last()["code"], "audio_interrupted", "voice_midcapture_unsafe_audio_interrupted")
            a(r.requests.get(), 0, "voice_midcapture_unsafe_zero_upload")
            a(r.watchActive, false, "voice_midcapture_unsafe_watch_cleared")
            a(r.releaseCalls.get() >= 1, true, "voice_midcapture_unsafe_release_called")
            r.pumpQuiet(80)
            a(r.types().none { it == "transcript" }, true, "voice_midcapture_unsafe_no_transcript")
        }

        Rig(sound = true, framesTarget = 750, autoInterruptAt = 20).use { r ->
            r.startVoice("silenced")
            r.waitEvent("recordingStarted")
            r.waitEvent("voiceError")
            a(r.events.last()["code"], "audio_interrupted", "voice_client_silenced_callback_audio_interrupted")
            a(r.requests.get(), 0, "voice_client_silenced_callback_zero_upload")
            a(r.watchActive, false, "voice_client_silenced_callback_watch_cleared")
        }

        Rig(sound = true, framesTarget = 750).use { r ->
            r.startVoice("lock-rec")
            r.waitEvent("recordingStarted")
            r.framesReady.await(4, TimeUnit.SECONDS)
            r.lock!!.invoke()
            r.waitEvent("voiceCancelled")
            r.pumpQuiet(100)
            a(r.requests.get(), 0, "voice_lock_recording_zero_upload")
            a(r.watchActive, false, "voice_lock_recording_watch_cleared")
            a(r.releaseCalls.get() >= 1, true, "voice_lock_recording_release_called")
        }
        Rig(sound = true, framesTarget = 20, holdNetwork = true).use { r ->
            r.startVoice("lock-up")
            r.waitEvent("recordingStarted")
            r.framesReady.await(4, TimeUnit.SECONDS)
            r.voice.finish("lock-up")
            r.pumpUntil("request started", 6000) { r.requests.get() == 1 }
            r.lock!!.invoke()
            r.waitEvent("voiceCancelled")
            r.networkGate.countDown()
            r.pumpQuiet(150)
            a(r.cancellations.get(), 1, "voice_lock_upload_cancel_called")
            a(r.types().none { it == "transcript" }, true, "voice_lock_upload_no_transcript")
            a(r.watchActive, false, "voice_lock_upload_watch_cleared")
        }

        for (mode in listOf("fail_sync", "fail_async")) {
            Rig(acquireMode = mode).use { r ->
                r.startVoice("fg-" + mode)
                r.waitEvent("voiceError")
                a(r.events.last()["code"], "foreground_required", "voice_background_restricted_" + mode + "_code")
                a(r.captureCalls.get(), 0, "voice_background_restricted_" + mode + "_zero_capture")
                a(r.requests.get(), 0, "voice_background_restricted_" + mode + "_zero_upload")
                a(r.watchActive, false, "voice_background_restricted_" + mode + "_watch_cleared")
                a(r.releaseCalls.get() >= 1, true, "voice_background_restricted_" + mode + "_release_called")
            }
        }
        Rig(acquireMode = "defer").use { r ->
            r.startVoice("fg-timeout")
            r.pumpUntil("acquire deferred", 3000) { r.acquireCalls.get() == 1 }
            r.failDeferredAcquire()
            r.waitEvent("voiceError")
            a(r.events.last()["code"], "foreground_required", "voice_acquire_timeout_lost_foreground_required")
            a(r.captureCalls.get(), 0, "voice_acquire_timeout_lost_zero_capture")
            a(r.watchActive, false, "voice_acquire_timeout_lost_watch_cleared")
        }

        data class Case(val label: String, val code: String, val setup: (Rig) -> Unit)
        val cases = listOf(
            Case("http_503", "asr_failed") { it.status = 503 },
            Case("content_type_html", "asr_failed") { it.contentType = "text/html" },
            Case("invalid_json", "asr_failed") { it.rawOverride = "{not-json".toByteArray() },
            Case("text_null", "asr_failed") { it.answerText = Rig.JsonValue(JSONObject.NULL) },
            Case("text_object", "asr_failed") { it.answerText = Rig.JsonValue(JSONObject().put("x", 1)) },
            Case("text_number", "asr_failed") { it.answerText = Rig.JsonValue(42) },
            Case("text_blank", "empty_transcript") { it.answerText = "   " },
            Case("text_too_long_12001", "asr_failed") { it.answerText = "x".repeat(12001) },
            Case("transport_io_exception", "asr_failed") { it.throwOnExecute = IOException("fixture network down") },
        )
        for (c in cases) {
            Rig(sound = true, framesTarget = 20).use { r ->
                c.setup(r)
                val types = runOneHold(r, "asr-" + c.label)
                a(types.last(), "voiceError", "voice_asr_" + c.label + "_terminal_voiceError")
                a(r.events.last()["code"], c.code, "voice_asr_" + c.label + "_code_" + c.code)
                a(r.requests.get() + r.executes.get() >= 1, true, "voice_asr_" + c.label + "_attempted_once")
                a(r.requests.get(), if (c.label == "transport_io_exception") 0 else 1, "voice_asr_" + c.label + "_single_request_no_retry")
                a(r.types().none { it == "transcript" }, true, "voice_asr_" + c.label + "_no_transcript")
                a(r.watchActive, false, "voice_asr_" + c.label + "_watch_cleared")
            }
        }
        Rig(sound = true, framesTarget = 20).use { r ->
            r.status = 503
            runOneHold(r, "asr-retry-1")
            a(r.types().last(), "voiceError", "voice_asr_failure_then_error")
            r.status = 200; r.answerText = "recovered"
            r.framesReady = CountDownLatch(1)
            r.startVoice("asr-retry-2")
            r.waitEventCount("recordingStarted", 2)
            r.framesReady.await(4, TimeUnit.SECONDS)
            r.voice.finish("asr-retry-2")
            r.pumpUntil("recovered transcript", 6000) { r.events.any { it["type"] == "transcript" } }
            a(r.events.last()["text"], "recovered", "voice_asr_recovery_transcript")
            a(r.requests.get(), 2, "voice_asr_recovery_two_total_requests")
            a(r.types().count { it == "transcript" }, 1, "voice_asr_recovery_single_transcript")
        }

        for (len in listOf(4096, 4097, 5000, 12000)) {
            Rig(sound = true, framesTarget = 20).use { r ->
                r.answerText = "a".repeat(len)
                val types = runOneHold(r, "len-" + len)
                a(types.last(), "transcript", "voice_native_text_len_" + len + "_accepted")
                a((r.events.last()["text"] as String).length, len, "voice_native_text_len_" + len + "_preserved")
            }
        }

        Rig(sound = true, framesTarget = 20, startedTwice = true).use { r ->
            val types = runOneHold(r, "dup-started")
            expectTypes("voice_duplicate_started_callback", types, listOf("recordingStarted", "recognizing", "transcript"))
            a(r.requests.get(), 1, "voice_duplicate_started_callback_one_upload")
        }

        Rig(sound = true, framesTarget = 20).use { r ->
            r.startVoice("dup-finish")
            r.waitEvent("recordingStarted")
            r.framesReady.await(4, TimeUnit.SECONDS)
            r.voice.finish("dup-finish")
            r.voice.finish("dup-finish")
            r.voice.finish("unknown")
            r.pumpUntil("transcript", 6000) { r.events.any { it["type"] == "transcript" } }
            r.pumpQuiet(120)
            a(r.requests.get(), 1, "voice_duplicate_finish_one_upload")
            a(r.types().count { it == "transcript" }, 1, "voice_duplicate_finish_single_transcript")
        }

        Rig(sound = true, framesTarget = 20, holdNetwork = true).use { r ->
            r.startVoice("dup-id")
            r.waitEvent("recordingStarted")
            r.framesReady.await(4, TimeUnit.SECONDS)
            r.voice.finish("dup-id")
            r.pumpUntil("A request", 6000) { r.requests.get() == 1 }
            val eventsBefore = r.events.size
            r.voice.start("window", "run", 9, "dup-id")
            r.pumpQuiet(100)
            a(r.events.size, eventsBefore, "voice_duplicate_pressId_ignored_no_event")
            a(r.captureCalls.get(), 1, "voice_duplicate_pressId_no_second_capture")
            r.voice.start("window", "run", 9, "   ")
            r.pumpQuiet(80)
            a(r.captureCalls.get(), 1, "voice_blank_pressId_no_capture")
            r.framesReady = CountDownLatch(1)
            r.startVoice("B")
            r.waitEventCount("recordingStarted", 2)
            r.framesReady.await(4, TimeUnit.SECONDS)
            r.voice.finish("B")
            r.pumpQuiet(80)
            r.framesReady = CountDownLatch(1)
            r.startVoice("C")
            r.waitEventCount("recordingStarted", 3)
            r.framesReady.await(4, TimeUnit.SECONDS)
            r.voice.finish("C")
            r.pumpQuiet(80)
            r.startVoice("D")
            r.waitEvent("voiceError")
            a(r.events.last()["code"], "voice_busy", "voice_fourth_pending_rejected_voice_busy")
            a(r.events.last()["pressId"], "D", "voice_busy_pressId_D")
            r.networkGate.countDown()
            r.pumpUntil("3 transcripts", 8000) { r.events.count { it["type"] == "transcript" } == 3 }
            val ids = r.events.filter { it["type"] == "transcript" }.map { it["pressId"] }
            a(ids, listOf("dup-id", "B", "C"), "voice_three_pending_fifo_transcripts")
            a(r.requests.get(), 3, "voice_three_pending_three_requests")
            a(r.watchActive, false, "voice_three_pending_watch_cleared_at_end")
        }

        Rig(sound = true, framesTarget = 20, holdNetwork = true).use { r ->
            r.startVoice("late")
            r.waitEvent("recordingStarted")
            r.framesReady.await(4, TimeUnit.SECONDS)
            r.voice.finish("late")
            r.pumpUntil("late request", 6000) { r.requests.get() == 1 }
            r.voice.cancel("late")
            r.waitEvent("voiceCancelled")
            r.networkGate.countDown()
            r.pumpQuiet(150)
            a(r.types().none { it == "transcript" }, true, "voice_late_transcript_dropped_after_cancel")
            a(r.cancellations.get(), 1, "voice_late_transcript_cancel_call")
            a(r.events.count { it["type"] == "voiceCancelled" }, 1, "voice_late_transcript_single_cancelled")
        }

        Log.pass("voice_pipeline_scenarios", "done")
    } catch (t: Throwable) {
        Log.row("FAIL", "voice_pipeline_scenarios", t.javaClass.simpleName + ": " + t.message)
        Log.failures++
    }
}

internal fun chainEndToEnd() {
    try {
        Rig().use { r ->
            val c = Chain(r)
            r.pumpQuiet(80)
            a(r.captureCalls.get(), 0, "chain_standby_no_capture")
            a(r.acquireCalls.get(), 0, "chain_standby_no_acquire")
            a(r.watchCalls.get(), 0, "chain_standby_no_watch")
            a(r.requests.get(), 0, "chain_standby_no_upload")
            a(c.ownerEvents.size, 0, "chain_standby_no_events")
            repeat(10) { c.input.toggle() }
            r.pumpQuiet(50)
            a(r.captureCalls.get(), 0, "chain_mode_switch_no_capture")
            a(r.requests.get(), 0, "chain_mode_switch_no_upload")
            c.input.toggle()
        }

        Rig(sound = true, framesTarget = 750, silentRange = 200..500).use { r ->
            val c = Chain(r)
            c.input.toggle()
            val stamp = SkyStamp("window", "run", 9, "press-15s")
            a(c.input.begin(stamp, true), true, "chain_15s_begin")
            r.waitEvent("recordingStarted")
            r.pumpUntil("owner recordingStarted", 3000) { c.types().contains("recordingStarted") }
            a(c.types(), listOf("pressStarted", "recordingStarted"), "chain_15s_started_sequence")
            r.framesReady.await(4, TimeUnit.SECONDS)
            r.pumpQuiet(80)
            a(r.captureFrames.get(), 750, "chain_15s_frames_750")
            a(r.requests.get(), 0, "chain_15s_zero_upload_while_held")
            a(c.types().none { it == "recognizing" }, true, "chain_15s_no_recognizing_while_held")
            c.input.up(false)
            r.pumpUntil("owner transcript", 6000) { c.types().contains("transcript") }
            r.pumpQuiet(100)
            expectTypes("chain_15s_owner_events", c.types(),
                listOf("pressStarted", "recordingStarted", "pressReleased", "recognizing", "transcript"))
            a(c.ownerEvents.last().third, "synthetic", "chain_15s_transcript_text")
            a(c.ownerEvents.last().second.press, "press-15s", "chain_15s_transcript_pressId")
            a(r.requests.get(), 1, "chain_15s_one_request")
            a(r.wavBytes.get(), 480044, "chain_15s_wav_480044")
            a(r.multipartRiffSize.get(), 480036, "chain_15s_riff_480036")
            a(r.captureFrames.get(), 750, "chain_15s_release_after_full_15s")
            a(c.input.active, null, "chain_15s_input_idle_after")
            a(c.input.recording, false, "chain_15s_input_not_recording")
            a(r.watchActive, false, "chain_15s_watch_cleared")
        }

        Rig(sound = false, framesTarget = 750).use { r ->
            val c = Chain(r)
            c.input.toggle()
            val stamp = SkyStamp("window", "run", 9, "silent")
            c.input.begin(stamp, true)
            r.waitEvent("recordingStarted")
            r.framesReady.await(4, TimeUnit.SECONDS)
            c.input.up(false)
            r.pumpUntil("owner voiceError", 6000) { c.types().contains("voiceError") }
            r.pumpQuiet(100)
            expectTypes("chain_silent_owner_events", c.types(),
                listOf("pressStarted", "recordingStarted", "pressReleased", "voiceError"))
            a(c.ownerEvents.last().third, "no_speech", "chain_silent_error_code_no_speech")
            a(r.requests.get(), 0, "chain_silent_zero_upload")
            a(c.input.active, null, "chain_silent_input_idle")
            a(r.watchActive, false, "chain_silent_watch_cleared")
        }

        Rig(sound = true, framesTarget = 750).use { r ->
            val c = Chain(r)
            c.input.toggle()
            val stamp = SkyStamp("window", "run", 9, "swipe-cancel")
            c.input.begin(stamp, true)
            r.waitEvent("recordingStarted")
            r.pumpUntil("owner recordingStarted", 3000) { c.types().contains("recordingStarted") }
            r.framesReady.await(4, TimeUnit.SECONDS)
            c.input.up(true)
            r.pumpUntil("owner voiceCancelled", 3000) { c.types().contains("voiceCancelled") }
            r.pumpQuiet(150)
            expectTypes("chain_swipe_cancel_owner_events", c.types(),
                listOf("pressStarted", "recordingStarted", "voiceCancelled"))
            a(r.requests.get(), 0, "chain_swipe_cancel_zero_upload")
            a(r.events.count { it["type"] == "voiceCancelled" }, 1, "chain_swipe_cancel_single_native_cancel")
            a(r.watchActive, false, "chain_swipe_cancel_watch_cleared")
        }
        Rig(acquireMode = "defer").use { r ->
            val c = Chain(r)
            c.input.toggle()
            val stamp = SkyStamp("window", "run", 9, "cancel-starting")
            c.input.begin(stamp, true)
            r.pumpUntil("acquire", 2000) { r.acquireCalls.get() == 1 }
            c.input.up(false)
            r.pumpQuiet(120)
            expectTypes("chain_cancel_starting_owner_events", c.types(), listOf("pressStarted", "voiceCancelled"))
            a(r.captureCalls.get(), 0, "chain_cancel_starting_zero_capture")
            a(r.requests.get(), 0, "chain_cancel_starting_zero_upload")
            r.completeDeferredAcquire()
            r.pumpQuiet(100)
            a(r.captureCalls.get(), 0, "chain_cancel_starting_late_ready_zero_capture")
        }

        Rig(sound = true, framesTarget = 20, holdNetwork = true).use { r ->
            val c = Chain(r)
            c.input.toggle()
            val stamp = SkyStamp("window", "run", 9, "appswitch")
            c.input.begin(stamp, true)
            r.waitEvent("recordingStarted")
            r.framesReady.await(4, TimeUnit.SECONDS)
            c.input.up(false)
            r.pumpUntil("request in flight", 6000) { r.requests.get() == 1 }
            r.pumpUntil("owner recognizing", 3000) { c.types().contains("recognizing") }
            c.input.abort()
            r.pumpUntil("owner cancelled", 3000) { c.types().contains("voiceCancelled") }
            r.networkGate.countDown()
            r.pumpQuiet(150)
            a(r.cancellations.get(), 1, "chain_appswitch_inflight_asr_cancelled")
            a(c.types().count { it == "transcript" }, 0, "chain_appswitch_no_late_transcript")
            a(c.types().count { it == "voiceCancelled" }, 1, "chain_appswitch_single_voiceCancelled")
            a(c.input.active, null, "chain_appswitch_input_idle")
            a(r.watchActive, false, "chain_appswitch_watch_cleared")
            r.relay?.invoke(mapOf("type" to "transcript", "sessionId" to "window", "runId" to "run",
                "revision" to 9L, "pressId" to "appswitch", "text" to "late"))
            a(c.types().count { it == "transcript" }, 0, "chain_old_press_relay_rejected")
        }
        Rig(sound = true, framesTarget = 20, holdNetwork = true).use { r ->
            val c = Chain(r)
            c.input.toggle()
            val first = SkyStamp("window", "run", 9, "A")
            c.input.begin(first, true)
            r.waitEvent("recordingStarted")
            r.framesReady.await(4, TimeUnit.SECONDS)
            c.input.up(false)
            r.pumpUntil("recognizing", 6000) { c.types().contains("recognizing") && r.requests.get() == 1 }
            val second = SkyStamp("window", "run", 9, "B")
            a(c.input.begin(second, true), false, "chain_second_press_rejected_while_recognizing")
            r.networkGate.countDown()
            r.pumpUntil("A transcript", 6000) { c.types().contains("transcript") }
            r.pumpQuiet(80)
            expectTypes("chain_press_interleave_A_events", c.types(),
                listOf("pressStarted", "recordingStarted", "pressReleased", "recognizing", "transcript"))
            a(r.requests.get(), 1, "chain_press_interleave_only_one_request")
            r.framesReady = CountDownLatch(1)
            val b = SkyStamp("window", "run", 9, "B")
            a(c.input.begin(b, true), true, "chain_next_press_after_transcript_begin")
            r.waitEventCount("recordingStarted", 2)
            r.framesReady.await(4, TimeUnit.SECONDS)
            c.input.up(false)
            r.pumpUntil("B transcript", 6000) { c.types().count { it == "transcript" } == 2 }
            a(r.events.filter { it["type"] == "transcript" }.map { it["pressId"] }, listOf("A", "B"),
                "chain_next_press_after_transcript_fifo")
            a(r.requests.get(), 2, "chain_next_press_after_transcript_two_requests")
        }

        Rig(sound = true, framesTarget = 750).use { r ->
            val c = Chain(r)
            c.input.toggle()
            val stamp = SkyStamp("window", "run", 9, "revoked")
            c.input.begin(stamp, true)
            r.waitEvent("recordingStarted")
            r.framesReady.await(4, TimeUnit.SECONDS)
            r.permission = false
            r.safeFlag = false
            c.input.abort()
            r.pumpUntil("owner cancelled", 3000) { c.types().contains("voiceCancelled") }
            r.pumpQuiet(120)
            a(r.requests.get(), 0, "chain_revoked_zero_upload")
            a(r.watchActive, false, "chain_revoked_watch_cleared")
            a(r.releaseCalls.get() >= 1, true, "chain_revoked_release_called")
            a(c.input.active, null, "chain_revoked_input_idle")
        }

        Rig(sound = true, framesTarget = 750).use { r ->
            val c = Chain(r)
            c.input.toggle()
            val stamp = SkyStamp("window", "run", 9, "close-rec")
            c.input.begin(stamp, true)
            r.waitEvent("recordingStarted")
            r.framesReady.await(4, TimeUnit.SECONDS)
            c.input.dispose()
            r.pumpQuiet(150)
            a(r.requests.get(), 0, "chain_close_recording_zero_upload")
            a(c.types().count { it == "voiceCancelled" }, 1, "chain_close_recording_voiceCancelled_once")
            a(r.watchActive, false, "chain_close_recording_watch_cleared")
        }
        Rig(sound = true, framesTarget = 20, holdNetwork = true).use { r ->
            val c = Chain(r)
            c.input.toggle()
            val stamp = SkyStamp("window", "run", 9, "close-up")
            c.input.begin(stamp, true)
            r.waitEvent("recordingStarted")
            r.framesReady.await(4, TimeUnit.SECONDS)
            c.input.up(false)
            r.pumpUntil("in flight", 6000) { r.requests.get() == 1 }
            c.input.dispose()
            r.networkGate.countDown()
            r.pumpQuiet(160)
            a(r.cancellations.get(), 1, "chain_close_upload_cancelled")
            a(c.types().count { it == "transcript" }, 0, "chain_close_upload_no_transcript")
            a(c.types().count { it == "voiceCancelled" }, 1, "chain_close_upload_voiceCancelled_once")
        }

        Rig(sound = true, framesTarget = 20).use { r ->
            r.status = 500
            val c = Chain(r)
            c.input.toggle()
            val stamp = SkyStamp("window", "run", 9, "fail")
            c.input.begin(stamp, true)
            r.waitEvent("recordingStarted")
            r.framesReady.await(4, TimeUnit.SECONDS)
            c.input.up(false)
            r.pumpUntil("owner voiceError", 6000) { c.types().contains("voiceError") }
            r.pumpQuiet(100)
            expectTypes("chain_asr_fail_owner_events", c.types(),
                listOf("pressStarted", "recordingStarted", "pressReleased", "recognizing", "voiceError"))
            a(c.ownerEvents.last().third, "asr_failed", "chain_asr_fail_code_asr_failed")
            a(r.requests.get(), 1, "chain_asr_fail_single_request")
            a(c.input.active, null, "chain_asr_fail_input_idle")
            r.status = 200
            r.framesReady = CountDownLatch(1)
            val next = SkyStamp("window", "run", 9, "after-fail")
            a(c.input.begin(next, true), true, "chain_after_fail_begin")
            r.waitEventCount("recordingStarted", 2)
            r.framesReady.await(4, TimeUnit.SECONDS)
            c.input.up(false)
            r.pumpUntil("recovered owner transcript", 6000) { c.types().contains("transcript") }
            a(c.ownerEvents.last().third, "synthetic", "chain_after_fail_transcript")
            a(r.requests.get(), 2, "chain_after_fail_two_requests")
        }
        Log.pass("chain_end_to_end_scenarios", "done")
    } catch (t: Throwable) {
        Log.row("FAIL", "chain_end_to_end_scenarios", t.javaClass.simpleName + ": " + t.message)
        Log.failures++
    }
}

internal fun android14PrepareSimulation() {
    try {
        // Simulation only: the real AndroidVoice.prepareFromVisible / SkydiveMicService.Lease
        // and Android 14+ foreground-service policy are NOT executed. This models a prepared
        // lease by letting the first acquire succeed, then rejecting the second acquire.
        Rig(sound = true, framesTarget = 750, acquireScript = listOf("ready", "fail_sync")).use { r ->
            val c = Chain(r)
            c.input.toggle()
            a(r.captureCalls.get(), 0, "android14_sim_before_press_no_capture")
            a(r.requests.get(), 0, "android14_sim_before_press_no_upload")
            a(r.acquireCalls.get(), 0, "android14_sim_before_press_no_acquire")
            val first = SkyStamp("window", "run", 9, "a14-first")
            a(c.input.begin(first, true), true, "android14_sim_first_begin")
            r.waitEvent("recordingStarted")
            r.framesReady.await(4, TimeUnit.SECONDS)
            c.input.up(false)
            r.pumpUntil("android14 first transcript", 6000) { c.types().contains("transcript") }
            expectTypes("android14_sim_first_owner_events", c.types(),
                listOf("pressStarted", "recordingStarted", "pressReleased", "recognizing", "transcript"))
            a(r.requests.get(), 1, "android14_sim_first_single_upload")
            a(r.wavBytes.get(), 480044, "android14_sim_first_wav_480044")
            a(r.multipartRiffSize.get(), 480036, "android14_sim_first_riff_480036")
            a(r.captureFrames.get(), 750, "android14_sim_first_frames_750")
            a(c.input.active, null, "android14_sim_first_input_idle")
            a(r.watchActive, false, "android14_sim_first_watch_cleared")

            val second = SkyStamp("window", "run", 9, "a14-second")
            a(c.input.begin(second, true), true, "android14_sim_second_begin")
            r.pumpUntil("android14 second voiceError", 6000) { c.types().count { it == "voiceError" } == 1 }
            r.pumpQuiet(80)
            a(c.ownerEvents.last().first, "voiceError", "android14_sim_second_terminal_voiceError")
            a(c.ownerEvents.last().third, "foreground_required", "android14_sim_second_code_foreground_required")
            a(c.types().count { it == "pressStarted" }, 2, "android14_sim_second_pressStarted_emitted")
            a(r.acquireCalls.get(), 2, "android14_sim_second_acquire_attempted")
            a(r.captureCalls.get(), 1, "android14_sim_second_zero_capture")
            a(r.requests.get(), 1, "android14_sim_second_zero_upload")
            a(r.releaseCalls.get() >= 2, true, "android14_sim_second_release_called")
            a(r.watchActive, false, "android14_sim_second_watch_cleared")
            a(c.input.active, null, "android14_sim_second_input_idle")
        }

        // Prepare expired before use / no prepared lease: background acquire is rejected.
        Rig(sound = true, framesTarget = 20, acquireMode = "fail_sync").use { r ->
            val c = Chain(r)
            c.input.toggle()
            val stamp = SkyStamp("window", "run", 9, "a14-expired")
            a(c.input.begin(stamp, true), true, "android14_sim_expired_begin")
            r.pumpUntil("android14 expired voiceError", 6000) { c.types().contains("voiceError") }
            expectTypes("android14_sim_expired_owner_events", c.types(), listOf("pressStarted", "voiceError"))
            a(c.ownerEvents.last().third, "foreground_required", "android14_sim_expired_code_foreground_required")
            a(r.captureCalls.get(), 0, "android14_sim_expired_zero_capture")
            a(r.requests.get(), 0, "android14_sim_expired_zero_upload")
            a(r.watchActive, false, "android14_sim_expired_watch_cleared")
            a(c.input.active, null, "android14_sim_expired_input_idle")
        }
        Log.observe("android14_prepare_simulation",
            "simulated only: real SkydiveVoice/SkyInput + fake platform; AndroidVoice.prepareFromVisible/Lease/FGS not executed")
    } catch (t: Throwable) {
        Log.row("FAIL", "android14_prepare_simulation", t.javaClass.simpleName + ": " + t.message)
        Log.failures++
    }
}

internal fun resourceLifecycle() {
    try {
        var totalRequests = 0
        repeat(100) { i ->
            val kind = i % 4
            val r = Rig(sound = kind != 1, framesTarget = if (kind == 1 || kind == 3) 20 else 750)
            val c = Chain(r)
            c.input.toggle()
            val stamp = SkyStamp("window", "run", i.toLong(), "cycle-" + i)
            c.input.begin(stamp, true)
            r.waitEvent("recordingStarted")
            r.framesReady.await(4, TimeUnit.SECONDS)
            when (kind) {
                0 -> { c.input.up(false); r.pumpUntil("cycle transcript", 6000) { c.types().contains("transcript") } }
                1 -> { c.input.up(false); r.pumpUntil("cycle no_speech", 6000) { c.types().contains("voiceError") } }
                2 -> { c.input.up(true); r.pumpUntil("cycle cancel", 6000) { c.types().contains("voiceCancelled") } }
                else -> { c.input.up(false); r.pumpUntil("cycle transcript", 6000) { c.types().contains("transcript") } }
            }
            if (r.watchActive) {
                Log.row("FAIL", "resource_cycle_watch_" + i, "watchActive=true")
                Log.failures++
            }
            totalRequests += r.requests.get()
            r.close()
        }
        val leftover = Rig.waitNoVoiceThreads(5000)
        a(leftover, emptyList<String>(), "resource_100_cycles_no_voice_threads_left")
        a(totalRequests, 50, "resource_100_cycles_expected_50_uploads")
        Rig().use { r ->
            val c = Chain(r)
            c.input.toggle()
            c.input.dispose()
            r.pumpQuiet(80)
            a(r.captureCalls.get(), 0, "resource_dispose_no_capture")
            a(r.acquireCalls.get(), 0, "resource_dispose_no_acquire")
            a(r.requests.get(), 0, "resource_dispose_no_upload")
            a(c.input.begin(SkyStamp("window", "run", 9, "after-dispose"), true), false, "resource_dispose_begin_false")
        }
        Log.pass("resource_lifecycle_scenarios", "done")
    } catch (t: Throwable) {
        Log.row("FAIL", "resource_lifecycle_scenarios", t.javaClass.simpleName + ": " + t.message)
        Log.failures++
    }
}
