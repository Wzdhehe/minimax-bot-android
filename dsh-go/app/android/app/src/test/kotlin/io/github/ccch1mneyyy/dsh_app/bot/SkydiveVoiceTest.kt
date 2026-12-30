// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.*
import java.util.concurrent.atomic.AtomicInteger
import java.io.ByteArrayInputStream
import io.github.ccch1mneyyy.dsh_app.model.*

class SkydiveVoiceTest {
    private fun turn() = VoiceTurn("window", "run", 3, "press")
    private fun frame(sound: Boolean) = ShortArray(320) { if (sound) 3100 else 0 }

    @Test fun pauseIsNotRelease() {
        val turn = turn()
        assertTrue(turn.started())
        val clip = VoiceClip()
        var uploads = 0
        var plans = 0
        repeat(750) {
            clip.append(frame(it !in 200..500))
            if (turn.claim()) uploads++
        }
        assertEquals(0, uploads)
        assertTrue(turn.finish())
        assertFalse(turn.finish())
        repeat(2) {
            if (turn.claim()) {
                uploads++
                assertEquals(480044, clip.wav().size)
                repeat(2) { if (turn.complete()) plans++ }
            }
        }
        assertEquals(1, uploads)
        assertEquals(1, plans)
    }

    @Test fun releaseDuringStartupAndCancellation() {
        repeat(100) {
            val early = turn()
            assertFalse(early.finish())
            assertFalse(early.started())
            assertFalse(early.claim())
            val held = turn()
            assertTrue(held.started())
            held.cancel()
            assertFalse(held.finish())
            assertFalse(held.claim())
        }
    }

    @Test fun silentAndShortCannotUpload() {
        for (sound in listOf(true, false)) {
            val clip = VoiceClip()
            repeat(if (sound) 8 else 750) { clip.append(frame(sound)) }
            assertFalse(clip.valid)
        }
    }

    private inner class Rig : VoicePlatform, AutoCloseable {
        val queue = LinkedBlockingQueue<() -> Unit>()
        val events = mutableListOf<Map<String, Any>>()
        val voice = SkydiveVoice(this) { events.add(it) }
        val requests = AtomicInteger()
        val cancellations = AtomicInteger()
        var permission = true
        @Volatile var owner = "local|1"
        var sound = true
        var delayStart = false
        var ready: (() -> Unit)? = null
        var lock: (() -> Unit)? = null
        var answer: Any = "synthetic"
        var status = 200
        var network = CountDownLatch(0)
        val requested = CountDownLatch(1)
        val drained = CountDownLatch(1)
        val released = CountDownLatch(1)
        @Volatile var stopped = 0L
        @Volatile var sent = 0L
        @Volatile var received = 0L
        private val main = Thread.currentThread()
        private val gate = Semaphore(0)
        override fun checkMain() { check(Thread.currentThread() == main) }
        override fun safe() = permission
        override fun permitted() = permission
        override fun binding() = owner
        override fun source() = "fixture"
        override fun post(block: () -> Unit) { queue.add(block) }
        override fun watch(onLock: () -> Unit) { lock = onLock }
        override fun idle() { lock = null }
        override fun acquire(lost: () -> Unit, ready: () -> Unit) {
            if (delayStart) this.ready = ready else ready()
        }
        override fun wake() { gate.release() }
        override fun release() = Unit

        override fun capture(t: VoiceTurn, current: () -> Boolean, started: () -> Unit, interrupted: () -> Unit): VoiceClip {
            val clip = VoiceClip()
            post(started)
            repeat(750) { clip.append(frame(sound && it !in 150..400)) }
            drained.countDown()
            while (t.capturing) check(gate.tryAcquire(4, TimeUnit.SECONDS))
            stopped = System.nanoTime()
            released.countDown()
            return clip
        }

        override fun transcribe(t: VoiceTurn, clip: VoiceClip, source: String, current: () -> Boolean): String {
            val wav = clip.wav()
            val provider = NativeProvider("", "https://api.minimax.cn", "test-only")
            val transport = MmxTransport { req ->
                check(req.url.encodedPath == "/v1/speech_to_text")
                val body = checkNotNull(req.body)
                check(body.isOneShot())
                val bytes = okio.Buffer().also { body.writeTo(it) }
                check(bytes.indexOf(okio.ByteString.of(*"asr-1.0".toByteArray())) >= 0)
                check(bytes.indexOf(okio.ByteString.of(*wav.copyOfRange(0, 44))) >= 0)
                check(bytes.size in 480044..482000)
                object : ProviderCall {
                    override fun execute(): ProviderResponse {
                        check(released.count == 0L)
                        requests.incrementAndGet()
                        sent = System.nanoTime()
                        requested.countDown()
                        check(network.await(4, TimeUnit.SECONDS))
                        val raw = org.json.JSONObject().put("text", answer).toString()
                        return ProviderResponse(status, "application/json", ByteArrayInputStream(raw.toByteArray()))
                    }
                    override fun cancel() { cancellations.incrementAndGet(); network.countDown() }
                    override fun close() = Unit
                }
            }
            return t.recognize(wav, provider, transport, current).also { received = System.nanoTime() }
        }

        fun pump() = checkNotNull(queue.poll(5, TimeUnit.SECONDS)).invoke()
        fun begin() {
            voice.start("window", "run", 9, "a")
            pump()
            check(drained.await(4, TimeUnit.SECONDS))
            assertEquals("recordingStarted", events.single()["type"])
            assertEquals(0, requests.get())
        }

        fun finish() {
            voice.finish("a")
            voice.finish("a")
            pump()
        }

        override fun close() {
            network.countDown()
            voice.dispose()
            assertNull(lock)
        }
    }

    @Test fun actualControllerAndMultipartWhileOtherWorkerBlocked() = profile(true)
    @Test fun actualControllerAndMultipartIdle() = profile(false)

    private fun profile(loaded: Boolean) {
        val load = Executors.newSingleThreadExecutor()
        val busy = CountDownLatch(1)
        val done = CountDownLatch(1)
        val work = load.submit {
            // Simulate a saturated single-worker image lane. No screen, OCR SDK or network.
            val pixels = ByteArray(640 * 480) { (it % 255).toByte() }
            val crc = java.util.zip.CRC32()
            do {
                crc.update(pixels)
                busy.countDown()
                if (!loaded) done.await(30, TimeUnit.SECONDS)
            } while (done.count != 0L && !Thread.currentThread().isInterrupted)
        }
        val planner = Executors.newSingleThreadScheduledExecutor()
        try {
            check(busy.await(2, TimeUnit.SECONDS))
            repeat(6) { index ->
                Rig().use { r ->
                    r.begin()
                    r.voice.start("window", "run", 9, "a")
                    val start = System.nanoTime()
                    r.finish()
                    r.pump()
                    val end = System.nanoTime()
                    assertEquals(listOf("recordingStarted", "recognizing", "transcript"), r.events.map { it["type"] })
                    assertTrue(r.events.all { it["pressId"] == "a" && it["revision"] == 9L &&
                        it["sessionId"] == "window" && it["runId"] == "run" && !it.containsKey("bytes") })
                    assertEquals(1, r.requests.get())
                    // Synthetic A receives only the final event. No model, network or execution.
                    val action = planner.schedule(Callable { System.nanoTime() }, 30, TimeUnit.MILLISECONDS)
                    val arrival = action.get(4, TimeUnit.SECONDS)
                    if (index > 0) println("voice-us loaded=$loaded " + listOf(r.stopped-start, r.sent-r.stopped,
                        r.received-r.sent, end-r.received, arrival-end).map { it / 1000 })
                }
            }
        } finally {
            planner.shutdownNow()
            done.countDown()
            work.get(4, TimeUnit.SECONDS)
            load.shutdownNow()
        }
    }

    @Test fun noAutoStartOrLateStart() {
        repeat(100) {
            Rig().use { r ->
                r.permission = false
                r.voice.start("window", "", 1, "permission")
                assertEquals("permission_required", r.events.single()["code"])
                r.permission = true
                r.delayStart = true
                r.voice.start("window", "", 2, "next")
                r.voice.finish("next")
                r.ready!!.invoke()
                assertEquals(listOf("voiceError", "voiceCancelled"), r.events.map { it["type"] })
                assertEquals(0, r.requests.get())
                assertNull(r.lock)
            }
        }
    }

    @Test fun discardWhileHeld() {
        for (reason in listOf("cancel", "silent", "lock", "switch", "revoked", "dispose")) {
            Rig().use { r ->
                r.sound = reason != "silent"
                r.begin()
                when (reason) {
                    "lock" -> r.lock!!.invoke()
                    "cancel" -> r.voice.cancel("a")
                    "switch" -> r.owner = "local|2"
                    "revoked" -> r.permission = false
                    "dispose" -> r.voice.dispose()
                }
                r.finish()
                if (reason == "switch" && r.events.last()["type"] == "recognizing") r.pump()
                assertEquals(0, r.requests.get())
                assertTrue(r.events.none { it["type"] == "transcript" })
                assertNull(r.lock)
            }
        }
    }

    @Test fun cancelInFlightOrDropOldResult() {
        for (reason in listOf("cancel", "switch", "close", "empty", "invalid", "failure")) {
            Rig().use { r ->
                r.network = CountDownLatch(1)
                if (reason == "empty") r.answer = " "
                if (reason == "invalid") r.answer = org.json.JSONObject.NULL
                if (reason == "failure") r.status = 503
                r.begin()
                r.finish()
                check(r.requested.await(4, TimeUnit.SECONDS))
                when (reason) {
                    "cancel" -> r.voice.cancel("a")
                    "switch" -> r.owner = "local|2"
                    "close" -> r.voice.dispose()
                }
                r.network.countDown()
                r.pump()
                if (reason in listOf("close", "cancel")) assertEquals(1, r.cancellations.get())
                if (reason in listOf("empty", "invalid", "failure")) assertEquals("voiceError", r.events.last()["type"])
                assertEquals(1, r.requests.get())
                assertTrue(r.events.none { it["type"] == "transcript" })
            }
        }
    }

    @Test fun partialFrameRetained() {
        val clip = VoiceClip()
        repeat(20) { clip.append(frame(true)) }
        clip.tail(frame(true), 107)
        assertEquals(44 + (6400 + 107) * 2, clip.wav().size)
    }

    @Test fun neverSendAtLimit() {
        val clip = VoiceClip()
        repeat(VoiceClip.LIMIT_SECONDS * 50) { clip.append(frame(true)) }
        assertTrue(clip.full)
        assertFalse(clip.valid)
        assertTrue(runCatching { clip.wav() }.isFailure)
    }

    @Test fun nextHoldCanRecordWhileFirstRequestWaits() {
        Rig().use { r ->
            r.network = CountDownLatch(1)
            r.begin()
            r.finish()
            check(r.requested.await(4, TimeUnit.SECONDS))
            r.voice.start("window", "run", 10, "b")
            r.pump()
            r.voice.finish("a")
            r.voice.cancel("unknown")
            assertEquals("recordingStarted", r.events.last()["type"])
            r.voice.finish("b")
            r.pump()
            assertEquals(1, r.requests.get())
            r.network.countDown()
            r.pump()
            r.pump()
            assertEquals(listOf("a", "b"), r.events.filter { it["type"] == "transcript" }.map { it["pressId"] })
            assertEquals(2, r.requests.get())
        }
    }

    @Test fun closeAfterNetworkBeforeDelivery() {
        Rig().use { r ->
            r.begin()
            r.finish()
            val late = checkNotNull(r.queue.poll(4, TimeUnit.SECONDS))
            r.voice.dispose()
            late()
            late()
            assertEquals(1, r.requests.get())
            assertTrue(r.events.none { it["type"] == "transcript" })
        }
    }

    @Test fun oldActionLaneIsIndependentUntilMockPlannerCommits() {
        var oldSteps = 0
        var commits = 0
        var owner = "old"
        fun tick() { if (owner == "old") oldSteps++ }
        val decisions = mutableListOf<() -> Unit>()
        repeat(3) { index ->
            Rig().use { r ->
                r.begin()
                tick()
                if (index == 0) r.voice.cancel("a")
                r.finish()
                tick()
                if (index > 0) r.pump()
                for (event in r.events.filter { it["type"] == "transcript" }) {
                    // A and C substitutes only. Neither sees audio or receives a pause signal.
                    assertEquals(setOf("type", "sessionId", "runId", "revision", "pressId", "text"), event.keys)
                    decisions.add { if (index == 2 && owner == "old") { owner = "next"; commits++ } }
                }
                tick()
                assertEquals("old", owner)
                assertTrue(r.events.none { it["type"] == "pause" || it["type"] == "cancel" })
            }
        }
        assertEquals(9, oldSteps)
        assertEquals(2, decisions.size)
        decisions.first()()
        assertEquals("old", owner)
        repeat(2) { decisions.last()() }
        tick()
        assertEquals(1, commits)
        assertEquals(9, oldSteps)
    }
}
