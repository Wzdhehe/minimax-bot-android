// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import org.junit.Assert.*
import org.junit.Test
import org.json.JSONObject

class SkydivePolicyTest {
    @Test fun skydiveNeedsNoPreselectionButLegacyPhoneStillDoes() {
        for (app in listOf("demo.a", "demo.new")) {
            assertTrue(PhoneScope.skydive(app, emptySet(), true))
            assertFalse(PhoneScope.matches(app, emptySet(), emptySet()))
            assertFalse(PhoneScope.skydive(app, setOf(app), true))
            assertFalse(PhoneScope.skydive(app, emptySet(), false))
        }
    }

    @Test fun consecutiveSwitchesInvalidateAbaAndWindowReuse() {
        var stops = 0
        val policy = SkydivePolicy { stops++ }
        assertTrue(policy.switch("demo.a", 10, true))
        val first = policy.current!!
        assertFalse(policy.switch("demo.a", 10, true))
        assertTrue(policy.accepts(first, "demo.a", 10))
        repeat(500) {
            policy.switch("demo.b", 11, true)
            policy.switch("demo.a", 10, true)
            assertFalse(policy.accepts(first, "demo.a", 10))
        }
        assertNotEquals(first.id, policy.current!!.id)
        val before = policy.current!!
        policy.switch("demo.a", 12, true)
        assertFalse(policy.accepts(before, "demo.a", 12))
        assertEquals(1001, stops)
        policy.close()
        policy.close()
        assertNull(policy.current)
        assertFalse(policy.switch("demo.a", 12, true))
        assertEquals(1002, stops)
    }

    @Test fun liveBlockUnlockAndRevocationCannotRestoreOldProof() {
        val policy = SkydivePolicy {}
        val app = "demo.a"
        fun change(blocked: Set<String>, unlocked: Boolean = true, connected: Boolean = true) {
            policy.switch(app, 1, unlocked && connected && PhoneScope.skydive(app, blocked, true))
        }
        change(emptySet())
        val original = policy.current!!
        change(setOf(app))
        assertNull(policy.current)
        change(emptySet())
        assertFalse(policy.accepts(original, app, 1))
        change(emptySet(), unlocked = false)
        assertNull(policy.current)
        change(emptySet())
        assertFalse(policy.accepts(original, app, 1))
        change(emptySet(), connected = false)
        assertNull(policy.current)
        assertFalse(policy.switch(null, -1, false))
    }

    @Test fun duplexRequestFollowsPageButNotOldCoordinates() {
        val policy = SkydivePolicy {}
        policy.switch("demo.a", 2, true)
        val request = DuplexRequest("s",policy,{ error("no credentials") },{ true },{ null },
            { false },{}, { _,_,_,_ -> },{ false })
        val id = request.targetId
        assertEquals("demo.a", request.target)
        policy.switch("demo.b", 3, true)
        assertEquals("demo.b", request.target)
        assertNotEquals(id, request.targetId)
        policy.switch("demo.b", 3, false)
        assertThrows(IllegalArgumentException::class.java) { request.target }
        policy.close()
    }

    @Test fun pageChangeCancelsPendingHandoffAndPreservesPauseAndExecutingFence() {
        val fence = SkyFence("s")
        assertTrue(fence.render("s","r",1))
        assertEquals("stopped",fence.handoff("s","r",1,"next","cmd"))
        fence.invalidatePage()
        assertFalse(fence.activate("cmd"))
        assertEquals("stale",fence.handoff("s","r",1,"next","cmd"))
        assertTrue(fence.render("s","r",1))
        assertTrue(fence.begin())
        fence.invalidatePage()
        assertFalse(fence.begin())
        assertFalse(fence.pause())
        fence.end()
        fence.invalidatePage()
        assertFalse(fence.begin())
        assertTrue(fence.resume())
        assertTrue(fence.begin())
        fence.end()
    }

    @Test fun oldGateGrantAndDelayedStepAreRejectedAndSurfaceReleasedOnce() {
        val gate = PhoneGate({ 100L }) { "session" }
        val policy = SkydivePolicy(gate::stop)
        val plan = JSONObject("""{"app":"demo.a","mode":"act","steps":[{"op":"tap","target":"Search"}]}""")
        val question = PhonePlan(plan).question
        var closed = 0
        var actions = 0
        val screen = object : PhoneSurface {
            override fun close() { closed++ }
            override fun beginForeground(app: String,check: () -> Unit): List<String> {
                check()
                return listOf("Search")
            }
            override fun begin(app: String,check: () -> Unit): List<String> = error("no launch")
            override fun inspect(app: String,check: () -> Unit) = listOf("Search")
            override fun step(app: String,step: PhoneStep,check: () -> Unit): List<String> {
                check()
                actions++
                return emptyList()
            }
        }
        fun send(msg: JSONObject) = gate.handle(msg,{ policy.current?.app },{ screen },{ false })
        fun start(id: String) = send(JSONObject().put("phone","start").put("approval",id).put("plan",plan))
        policy.switch("demo.a",1,true)
        gate.approve("perm_sky-12345678",question,"demo.a")
        policy.switch("demo.b",2,true)
        policy.switch("demo.a",1,true)
        assertFalse(start("perm_sky-12345678").getBoolean("ok"))
        gate.approve("perm_sky-12345679",question,"demo.a")
        assertTrue(start("perm_sky-12345679").getBoolean("ok"))
        policy.switch("demo.a",1,false)
        policy.switch("demo.a",1,true)
        assertFalse(send(JSONObject("""{"phone":"step","session":"session","index":1}""")).getBoolean("ok"))
        policy.close()
        assertEquals(0,actions)
        assertEquals(1,closed)
        assertFalse(gate.busy())
    }

    @Test fun switchingDuringCaptureDiscardsPixelsAndOcr() {
        val gate = PhoneGate({ 0L }) { "s" }
        val access = SkydivePolicy(gate::stop)
        access.switch("demo.a",1,true)
        val pixels = byteArrayOf(1,2,3)
        var delivered = false
        var closes = 0
        val surface = object : PhoneSurface {
            override fun begin(app: String,check: () -> Unit) = listOf("safe")
            override fun inspect(app: String,check: () -> Unit) = emptyList<String>()
            override fun step(app: String,step: PhoneStep,check: () -> Unit) = error("unexpected step")
            override fun close() { closes++ }
            override fun observeFrame(app: String, check: () -> Unit, labels: (List<String>) -> Unit): ByteArray {
                check()
                labels(listOf("synthetic"))
                access.switch("demo.b",2,true)
                access.switch("demo.a",1,true)
                return pixels
            }
        }
        val plan = JSONObject("""{"app":"demo.a","mode":"observe","steps":[],"vision":"p / m"}""")
        gate.approve("perm_12345678",PhonePlan(plan).question,"demo.a")
        val start = JSONObject().put("phone","start").put("approval","perm_12345678").put("plan",plan)
        val key = gate.handle(start,{ access.current?.app },{ surface },{ false },"p / m").getString("frame")
        assertThrows(PhoneStop::class.java) {
            gate.capture(key,"p / m",{ access.current?.app },{ false }) { delivered = true }
        }
        assertFalse(delivered)
        assertArrayEquals(ByteArray(3),pixels)
        assertEquals(1,closes)
        assertFalse(gate.busy())
    }
}
