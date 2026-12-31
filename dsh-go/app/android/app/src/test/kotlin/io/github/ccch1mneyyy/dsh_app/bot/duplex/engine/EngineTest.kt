// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot.duplex.engine

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.awt.image.BufferedImage
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import javax.imageio.ImageIO

private val image by lazy {
    ByteArrayOutputStream().also { out ->
        val frame = BufferedImage(360, 640, BufferedImage.TYPE_INT_RGB)
        for (y in 0 until frame.height) for (x in 0 until frame.width)
            frame.setRGB(x, y, if (y % 48 < 12 && x in 16..300) 0x224466 else 0xeeeeee)
        check(ImageIO.write(frame, "jpeg", out))
    }.toByteArray()
}

internal class FakeMedia : Media {
    lateinit var feed: (ShortArray) -> Unit
    lateinit var interrupt: (String) -> Unit
    var starts = 0
    var releases = 0
    var width = 360
    var current = true
    var active = true
    var onVerify: () -> Unit = {}
    var stamp: (() -> Boolean)? = null
    var beforeFrame: () -> Unit = {}
    val played = CopyOnWriteArrayList<Pair<Int,Float>>()
    override fun start(unit: (ShortArray) -> Unit, stop: (String) -> Unit) {
        starts++
        feed = unit
        interrupt = stop
    }
    override fun valid() = active
    override fun capture(profile: Profile): Frame {
        beforeFrame()
        val frame = Frame(image.clone(), width, 640) { onVerify(); current }
        return stamp?.let { frame.scoped(it) } ?: frame
    }
    override fun play(samples: FloatArray, rate: Int) { played.add(rate to samples.first()) }
    override fun mute(value: Boolean) { if (value) played.clear() }
    override fun close() { releases++; active = false }
}

internal class Fixture(audio: Boolean = true, deflate: Boolean = true, ready: Boolean = true) : Events, AutoCloseable {
    val media = FakeMedia()
    val peer = Loopback()
    val engine = OmniEngine(Setup(JSONArray("""[{"kind":"text","text":"test"}]"""),
        JSONArray("""[{"type":"function","function":{"name":"clock","parameters":{"type":"object"}}}]"""),
        audio), "synthetic", media, this, peer.url)
    val tools = CopyOnWriteArrayList<String>()
    val captions = CopyOnWriteArrayList<String>()
    val endings = CopyOnWriteArrayList<Pair<String,String?>>()
    val states = CopyOnWriteArrayList<Phase>()
    override fun state(value: Stats) { states.add(value.phase) }
    override fun tool(id: String, name: String, arguments: JSONObject) { tools.add(id + name) }
    override fun subtitle(delta: String) { captions.add(delta) }
    override fun spokenEnd(reason: String, replacement: String?) { endings.add(reason to replacement) }

    init {
        engine.connect()
        peer.accept(deflate)
        val init = peer.read()
        assertEquals("session.init", init.getString("type"))
        val p = init.getJSONObject("payload")
        assertTrue(p.getBoolean("fc_duplex"))
        assertEquals(audio, p.getBoolean("generate_audio"))
        assertEquals(2, p.getInt("max_slice_nums"))
        assertEquals(1, p.getJSONObject("system").getJSONArray("tools").length())
        assertEquals(1, p.getJSONObject("system").getJSONArray("segments").length())
        assertEquals(deflate, engine.stats().deflate && engine.stats().serverReset && engine.stats().clientReset)
        if (ready) ready()
    }

    fun ready() {
        peer.event("""{"type":"session.created"}""")
        waitFor { engine.stats().phase == Phase.LIVE }
    }

    fun unit(): Int {
        media.feed(ShortArray(16000))
        val message = peer.read()
        assertEquals("input.append", message.getString("type"))
        val body = message.getJSONObject("input")
        assertFalse(body.has("sample_rate"))
        assertArrayEquals(ByteArray(64000), Base64.getDecoder().decode(body.getString("audio_base64")))
        val frames = body.getJSONArray("video_frames")
        assertEquals(1, frames.length())
        assertArrayEquals(image, Base64.getDecoder().decode(frames.getString(0)))
        // An accelerated source can outrun the writer even after the peer
        // receives the frame. Synchronize on local drain, never a server ack.
        waitFor { engine.stats().queuedBytes == 0L }
        assertEquals(Phase.LIVE, engine.stats().phase)
        return peer.bytes
    }

    override fun close() { engine.close(); peer.close() }
}

private fun waitFor(condition: () -> Boolean) {
    repeat(500) { if (condition()) return; Thread.sleep(5) }
    fail("deadline exceeded")
}

class EngineTest {
    @Test fun duplicateReadyTypedFailureAndTimerRelease() {
        val codes = listOf("invalid_api_key", "insufficient_balance", "model_access_denied")
        repeat(4) {
            for (code in codes) Fixture().use { f ->
                val timer = OmniEngine::class.java.getDeclaredField("timer").apply { isAccessible = true }
                    .get(f.engine) as java.util.concurrent.ScheduledThreadPoolExecutor
                assertEquals(1, timer.queue.size)
                repeat(8) { f.peer.event("""{"type":"session.created"}""") }
                f.peer.event("""{"type":"error","error":{"code":"$code"}}""")
                waitFor { f.engine.stats().phase == Phase.CLOSED }
                assertEquals(code, f.engine.stats().terminal)
                assertEquals(1, f.media.starts)
                assertEquals(1, f.media.releases)
                assertTrue(timer.isShutdown)
                assertTrue(timer.queue.isEmpty())
            }
        }
    }

    @Test fun forcedSwitchBetweenProofAndEnqueue() {
        val reasons = listOf("switch", "return", "sameApp", "lock", "block", "revoke")
        repeat(6) {
            for (reason in reasons) Fixture().use { f ->
                val policy = io.github.ccch1mneyyy.dsh_app.bot.SkydivePolicy {}
                policy.switch("a", 1, true)
                val original = policy.current
                val entered = CountDownLatch(1)
                val release = CountDownLatch(1)
                var unlocked = true
                var granted = true
                f.media.stamp = { policy.current === original && unlocked && granted }
                f.media.onVerify = { entered.countDown(); check(release.await(2, TimeUnit.SECONDS)) }
                f.media.feed(ShortArray(16000))
                assertTrue(entered.await(2, TimeUnit.SECONDS))
                when (reason) {
                    "switch" -> policy.switch("b", 2, true)
                    "return" -> { policy.switch("b", 2, true); policy.switch("a", 1, true) }
                    "sameApp" -> policy.switch("a", 2, true)
                    "lock" -> unlocked = false
                    "block" -> policy.switch("a", 1, false)
                    "revoke" -> granted = false
                }
                release.countDown()
                waitFor { f.engine.stats().phase == Phase.CLOSED }
                assertEquals(reason, "scope_lost", f.engine.stats().terminal)
                assertEquals(0L, f.engine.stats().units)
                repeat(4) { f.engine.close(); f.media.feed(ShortArray(16000)) }
                assertEquals(1, f.media.releases)
                assertEquals(0L, f.engine.stats().queuedBytes)
            }
        }
    }

    @Test fun aFrameHasOnlyOneCommit() {
        repeat(1000) {
            val raw = Frame(byteArrayOf(1),1,1) { true }
            val scoped = raw.scoped { true }
            assertTrue(scoped.claim())
            assertFalse(raw.claim())
            assertFalse(scoped.claim())
        }
    }

    @Test fun realMaskedFramesAndIndependentCompression() {
        val sizes = listOf(false,true).map { compressed ->
            Fixture(deflate = compressed).use { f ->
                val n = f.unit()
                assertEquals(compressed, f.peer.compressed)
                repeat(5) { f.unit(); assertEquals(compressed, f.peer.compressed) }
                assertEquals(6L, f.engine.stats().units)
                assertEquals(6L, f.engine.stats().silentUnits)
                f.engine.close()
                assertEquals("session.close", f.peer.read().getString("type"))
                assertEquals(1, f.media.releases)
                n
            }
        }
        println("JPEG=" + image.size + " wire raw/PMD=" + sizes)
        assertTrue(sizes[1] < sizes[0] / 2)
    }

    @Test fun doneOnlyNoReplayOrThoughts() {
        Fixture(ready = false).use { f ->
            val p = f.peer
            val e = f.engine
            val done = """{"type":"response.tool_call.done","tool_call_id":"ok","call":{"name":"clock","arguments":{}}}"""
            p.event("""{"type":"session.queue_done"}""")
            p.event(done.replace("ok","early"))
            assertFalse(e.external("a","b"))
            f.ready()
            p.event("""{"type":"session.created"}""")
            f.unit()
            p.event(done.replace("done","begin").replace("ok","partial"))
            p.event(done.replace("done","delta").replace("ok","partial"))
            p.event(done.replace("ok","bad").dropLast(1) + ""","error":"parse"}""")
            p.event(done.replace("ok","bad"))
            p.event(done.replace("ok","broken").replace("{}","[]"))
            repeat(2) { p.event(done.replace("clock","absent").replace("ok","other")) }
            repeat(2) { p.event(done) }
            p.event("""{"type":"response.think.delta","steps":[{"kind":"text","text":"hidden"}]}""")
            p.event("""{"type":"response.spoken.delta","steps":[{"kind":"pending","text":"x"},{"kind":"text","text":"hello"}]}""")
            for (reason in listOf("slot_end","listen","slot_eos","turn_eos"))
                p.event(JSONObject().put("type","response.spoken.end").put("reason",reason).put("full_text","hello").toString())
            for (i in listOf(3,1)) p.event("""{"type":"response.unit.committed","unit_index":""" + i + "}")
            p.event("""{"type":"response.metrics","kv_cache_length":88}""")
            waitFor { e.stats().kv == 88L }
            assertEquals(3L, e.stats().committedIndex)
            assertNotNull(e.stats().firstResponseMs)
            assertEquals(1,f.media.starts)
            assertEquals(3,e.stats().rejectedCalls)
            assertEquals(listOf("okclock"), f.tools)
            assertEquals(listOf("hello"),f.captions)
            assertEquals(listOf(null,null,null,"hello"), f.endings.map { it.second })
            assertFalse(e.result("bad","x"))
            assertFalse(e.result("early","x"))
            val rejected = p.read()
            assertEquals("input.tool_result", rejected.getString("type"))
            assertEquals("other", rejected.getString("tool_call_id"))
            assertEquals("Tool unavailable", rejected.getString("content"))
            assertFalse(e.result("other","x"))
            assertTrue(e.result("ok","x"))
            assertFalse(e.result("ok","x"))
            val result = p.read()
            assertEquals("input.tool_result", result.getString("type"))
            assertEquals("ok", result.getString("tool_call_id"))
            assertTrue(e.external("sample","event"))
            assertEquals("input.standalone_event", p.read().getString("type"))
        }
    }

    @Test fun playbackMuteLeavesCaptionAndInputLive() {
        for (enabled in listOf(true,false)) Fixture(audio = enabled).use { f ->
            val delta = """{"type":"response.spoken.delta","steps":[{"kind":"text","text":"a"}],"audio":"AAAAPw=="}"""
            f.peer.event(delta)
            f.peer.event(delta.dropLast(1) + ""","sample_rate":16000}""")
            waitFor { f.captions.size == 2 }
            f.engine.stats()
            if (enabled) assertEquals(listOf(24000 to .5f,16000 to .5f), f.media.played)
            else assertTrue(f.media.played.isEmpty())
            f.engine.mute(true)
            f.peer.event(delta)
            f.unit()
            waitFor { f.captions.size == 3 }
            assertTrue(f.media.played.isEmpty())
            assertTrue(f.engine.stats().muted)
            assertEquals(0,f.media.releases)
        }
    }

    @Test fun boundedPlaybackAndImmediateFlush() {
        var flushes = 0
        val playback = Playback(object : Sink {
            override fun write(samples: FloatArray, offset: Int, rate: Int) = 0
            override fun playing() = false
            override fun close() { flushes++ }
        }) { fail() }
        playback.use {
            repeat(100) { playback.add(FloatArray(2400),24000) }
            assertEquals(80L,playback.report(Stats()).audioDrops)
            playback.mute(true)
            assertEquals(1,flushes)
            assertEquals(0,playback.report(Stats()).audioQueueMs)
            assertFalse(playback.report(Stats()).playing)
        }
    }

    @Test fun scopeChangeDuringCaptureAndRotation() {
        for (reason in listOf("scope_lost","resolution_changed")) Fixture().use { f ->
            f.unit()
            if (reason == "scope_lost") f.media.current = false else f.media.width++
            f.media.feed(ShortArray(16000))
            waitFor { f.engine.stats().terminal == reason }
            assertEquals(1L,f.engine.stats().units)
        }
    }

    @Test fun noCatchUpOnBlockedEncoder() {
        Fixture().use { f ->
            val start = CountDownLatch(1)
            val resume = CountDownLatch(1)
            f.media.beforeFrame = { start.countDown(); resume.await(2,TimeUnit.SECONDS) }
            f.media.feed(ShortArray(16000))
            assertTrue(start.await(2,TimeUnit.SECONDS))
            f.media.feed(ShortArray(16000))
            resume.countDown()
            assertEquals("backpressure", f.engine.stats().terminal)
            assertEquals(0L,f.engine.stats().units)
            assertEquals(1L,f.engine.stats().droppedFrames)
        }
    }

    @Test fun disconnectFailureAndRevocationAreFinal() {
        for (mode in listOf("disconnected","focus_lost","server_error","timeout","protocol_error")) Fixture().use { f ->
            when (mode) {
                "disconnected" -> f.peer.close()
                "focus_lost" -> f.media.interrupt(mode)
                "server_error" -> f.peer.event("""{"type":"error"}""")
                "timeout" -> f.peer.event("""{"type":"session.closed","reason":"timeout"}""")
                else -> f.peer.event("{")
            }
            waitFor { f.engine.stats().terminal == mode }
            f.engine.close()
            f.engine.connect()
            f.media.feed(ShortArray(16000))
            assertFalse(f.engine.external("late","x"))
            assertEquals(1,f.media.releases)
            assertEquals(1, f.states.count { it == Phase.CLOSED })
        }
    }

    @Test fun endCannotWaitBehindWindowTraversal() {
        Fixture().use { f ->
            val traversal = CountDownLatch(1)
            val resume = CountDownLatch(1)
            val closed = CountDownLatch(1)
            f.media.onVerify = { traversal.countDown(); resume.await(3, TimeUnit.SECONDS) }
            f.media.feed(ShortArray(16000))
            assertTrue(traversal.await(2, TimeUnit.SECONDS))
            val closer = Thread { f.engine.close(); closed.countDown() }
            closer.start()
            try {
                assertTrue("close blocked by window recheck", closed.await(500, TimeUnit.MILLISECONDS))
                assertEquals(1, f.media.releases)
                assertEquals(0L, f.engine.stats().units)
            } finally {
                resume.countDown()
                closer.join()
            }
        }
    }

    @Test fun noAcknowledgementNeededAcrossRealSeconds() {
        Fixture().use { f ->
            val begin = System.nanoTime()
            repeat(4) { i ->
                val deadline = begin + (i + 1) * 1_000_000_000L
                TimeUnit.NANOSECONDS.sleep(maxOf(0L, deadline - System.nanoTime()))
                f.unit()
            }
            assertEquals(4L, f.engine.stats().units)
            assertEquals(-1L, f.engine.stats().committedIndex)
        }
    }

    @Test fun acceleratedOmniSession() {
        Fixture().use { f ->
            val begin = System.nanoTime()
            val count = Integer.getInteger("duplex.units", 120).coerceIn(120,3600)
            var wire = 0L
            repeat(count) { wire += f.unit() }
            val stats = f.engine.stats()
            assertEquals(count.toLong(), stats.units)
            assertEquals(0L, stats.droppedFrames)
            assertTrue(stats.queuedBytes <= 1048576L)
            println("units=" + count + " wire=" + wire + " elapsedMs=" + (System.nanoTime() - begin) / 1000000)
        }
    }

    @Test fun simulatedHourAndBoundaryPreroll() {
        val vad = AudioUnits()
        val noise = ShortArray(16000) { 11 }
        repeat(3600) { vad.encode(noise); assertTrue(vad.silent) }
        val onset = ShortArray(16000) { if (it < 320) 16384 else 0 }
        val data = ByteBuffer.wrap(Base64.getDecoder().decode(vad.encode(onset))).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals(64000,data.capacity())
        assertEquals(11 / 32768f, data.getFloat(0), 0f)
        assertEquals(.5f,data.getFloat(1600 * 4),0f)
        vad.clear()
    }
}
