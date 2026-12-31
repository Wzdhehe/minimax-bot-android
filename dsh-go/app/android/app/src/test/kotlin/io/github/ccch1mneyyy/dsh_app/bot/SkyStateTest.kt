// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import org.junit.Assert.*
import org.junit.Test

class SkyStateTest {
    @Test fun scopedHandoffGrantsOnceAndAllowsSameRunContinuation() {
        val gate = SkyFence("session")
        assertTrue(gate.render("session", "", 1))
        assertEquals("stopped", gate.handoff("session", "", 1, "next", "id"))
        assertFalse(gate.begin())
        assertFalse(gate.activate("wrong"))
        assertTrue(gate.activate("id"))
        assertFalse(gate.activate("id"))
        assertTrue(gate.begin())
        gate.end()
        assertTrue(gate.render("session", "next", 2))
        assertEquals("stopped", gate.handoff("session", "next", 2, "next", "second"))
        assertTrue(gate.activate("second"))
        assertTrue(gate.render("session", "next", 3))
        assertFalse(gate.render("session", "", 4))
    }

    @Test
    fun safeEdgesAndCaptions() {
        for (density in 1..4) for (offset in listOf(0, 48, 72)) for (height in
            listOf(192, 360, 780)) for (y in listOf(-999, 60, 9999)) for (x in
            listOf(-500, 9999)) for (caption in listOf(0, 52, 112)) {
            val b = SkyBounds(8, 44, 720 * density, 44 + height * density)
            val p =
                b.place(
                    x,
                    y,
                    288 * density,
                    112 * density,
                    offset * density,
                    64 * density,
                    16 * density,
                    caption * density,
                    6 * density,
                )
            assertTrue(p.canRecord)
            assertTrue(p.y + offset * density - 64 * density >= 44 + 16 * density)
            assertTrue(p.y + 112 * density <= b.bottom)
            assertEquals(if (x < 0) b.left else b.right - 288 * density, p.x)
            p.captionY?.let {
                assertTrue(it >= b.top && it + caption * density <= b.bottom)
                assertTrue(it >= p.y + 118 * density || it + caption * density <= p.y - 6 * density)
            }
        }
        val tiny = SkyBounds(0, 20, 220, 145).place(0, -1, 210, 110, 42, 64, 16, 40, 6)
        assertFalse(tiny.canRecord)
        assertTrue(tiny.y >= 20 && tiny.y + 110 <= 145)
    }

    @Test
    fun pressLifecycle() {
        val calls = mutableListOf<String>()
        val events = mutableListOf<String>()
        var asr = 0
        var time = 0
        lateinit var input: SkyInput
        val voice =
            object : SkyVoice {
                override fun start(id: SkyStamp) {
                    calls.add("start")
                }

                override fun cancel(id: String) {
                    calls.add("cancel")
                }

                override fun finish(id: String) {
                    calls.add("finish")
                    asr++
                }

                override fun dispose() {
                    calls.add("dispose")
                }
            }
        input = SkyInput(voice, { type, _, _ -> events.add(type) })
        val s = SkyStamp("session", "task", 2, "id")
        repeat(100) {
            input.toggle()
            input.toggle()
        }
        assertFalse(input.voiceMode)
        assertTrue(calls.isEmpty())
        input.toggle()
        assertFalse(input.begin(s, false))
        assertTrue(input.begin(s, true))
        input.toggle()
        assertTrue(input.voiceMode)
        input.up(false)
        assertEquals(listOf("start", "cancel"), calls)
        assertFalse(input.receive(s, "recordingStarted", ""))
        val g = SkySlide(64, 8)
        g.down(11, 124f)
        assertFalse(g.move(11, 61f)!!)
        assertTrue(g.move(11, 60f)!!)
        assertTrue(g.move(11, 63f)!!)
        assertFalse(g.move(11, 74f)!!)
        assertNull(g.move(7, 0f))
        val c = s.copy(press = "cancel")
        input.begin(c, true)
        input.receive(c, "recordingStarted", "")
        input.up(g.move(11, 50f)!!)
        assertEquals(0, asr)
        val live = s.copy(press = "live")
        input.begin(live, true)
        input.receive(live, "recordingStarted", "")
        repeat(15) {
            time += 1000
            assertEquals(0, asr)
        }
        assertEquals(15000, time)
        input.up(g.move(11, 110f)!!)
        input.up(false)
        assertEquals(1, asr)
        assertFalse(input.receive(live.copy(run = "old"), "transcript", "synthetic"))
        assertTrue(input.receive(live, "recognizing", ""))
        repeat(2) { input.receive(live, "transcript", "synthetic") }
        assertEquals(1, events.count { it == "transcript" })
        assertEquals(1, events.count { it == "pressReleased" })
        input.begin(s.copy(press = "lost"), true)
        input.dispose()
        assertFalse(input.receive(s, "transcript", "synthetic"))
        assertEquals(listOf("cancel", "dispose"), calls.takeLast(2))
    }

    @Test
    fun handoffCannotReplay() {
        val gate = SkyFence("s")
        assertTrue(gate.render("s", "a", 1))
        assertFalse(gate.render("other", "a", 2))
        assertTrue(gate.begin())
        assertEquals("unknown", gate.handoff("s", "a", 1, "b", "switch"))
        assertFalse(gate.begin())
        gate.end()
        assertEquals("unknown", gate.handoff("s", "a", 1, "b", "switch"))
        assertEquals("stale", gate.handoff("s", "a", 1, "b", "late"))
        assertFalse(gate.render("s", "a", 1))
        val idle = SkyFence("s")
        idle.render("s", "a", 1)
        assertEquals("stopped", idle.handoff("s", "a", 1, "b", "switch"))
        assertEquals("stopped", idle.handoff("s", "a", 1, "b", "switch"))
        assertFalse(idle.render("s", "a", 2))
        assertTrue(idle.render("s", "b", 2))
        idle.pause()
        assertEquals("stale", idle.handoff("s", "b", 2, "c", "paused"))
        assertFalse(idle.begin())
    }

    @Test
    fun captionRetirement() {
        val c = SkyCaptions()
        assertTrue(c.accept("a", 1, false))
        assertFalse(c.accept("a", 1, false))
        assertTrue(c.accept("a", 3, true))
        assertFalse(c.accept("a", 4, false))
        assertTrue(c.accept("b", 1, false))
        assertFalse(c.accept("a", 8, true))
        c.clear()
        assertFalse(c.accept("b", 2, true))
    }
}

class SkyParallelTest {
    @Test
    fun dialogueAndRecordingDoNotOwnExecution() {
        repeat(100) { cycle ->
            var time = 0
            var uploads = 0
            var submits = 0
            var microphone = false
            var audible = false
            val actions = SkyFence("s")
            actions.render("s", "a", 10)
            val input =
                SkyInput(
                    object : SkyVoice {
                        override fun start(id: SkyStamp) {
                            assertFalse(microphone)
                            microphone = true
                        }

                        override fun cancel(id: String) {
                            microphone = false
                        }

                        override fun finish(id: String) {
                            microphone = false
                            if (audible) uploads++
                        }

                        override fun dispose() {
                            assertFalse(microphone)
                        }
                    }
                ) { type, _, _ ->
                    if (type == "transcript") submits++
                }
            val id = SkyStamp("s", "a", 10, "p$cycle")
            input.toggle()
            fun press(s: SkyStamp) {
                assertTrue(input.begin(s, true))
                assertFalse(input.begin(s, true))
                assertTrue(input.receive(s, "recordingStarted", ""))
                assertFalse(input.receive(s, "recordingStarted", ""))
                assertFalse(input.receive(s, "transcript", "synthetic"))
            }
            val cancelled = id.copy(press = "abort")
            press(cancelled)
            input.up(true)
            assertFalse(microphone)
            assertEquals(0, uploads)
            val quiet = id.copy(press = "silent")
            press(quiet)
            input.up(false)
            assertTrue(input.receive(quiet, "voiceCancelled", ""))
            assertEquals(0, uploads)
            press(id)
            repeat(15) { second ->
                if (second !in 5..9) audible = true
                time += 1000
                assertTrue(actions.begin())
                actions.end()
                assertEquals(0, uploads)
            }
            assertEquals(15000, time)
            input.up(false)
            assertFalse(microphone)
            assertEquals(1, uploads)
            val release = time
            input.toggle()
            assertTrue(input.voiceMode)
            // Both local calls above are synchronous in this fake. Advance only the simulated peers.
            assertTrue(input.receive(id, "recognizing", ""))
            input.toggle()
            assertTrue(input.voiceMode)
            time += 240
            assertFalse(input.receive(id.copy(session = "old"), "transcript", "synthetic"))
            assertTrue(input.receive(id, "transcript", "synthetic"))
            assertFalse(input.receive(id, "transcript", "synthetic"))
            assertEquals(1, submits)
            assertEquals(240, time - release)
            assertTrue(SkyCaptions().accept("reply", 0, true))
            repeat(5) {
                time += 100
                assertTrue(actions.begin())
                actions.end()
            }
            assertEquals(740, time - release)
            assertEquals("stopped", actions.handoff("s", "a", 10, "b", "switch"))
            assertFalse(actions.begin())
            assertTrue(actions.render("s", "b", 11))
            assertFalse(actions.render("s", "a", 12))
            assertEquals("stale",actions.handoff("s","b",11,"a","reuse"))
            assertTrue(actions.begin())
            assertFalse(actions.begin())
            actions.end()
            input.dispose()
            assertFalse(input.begin(id, true))
        }
    }
}
