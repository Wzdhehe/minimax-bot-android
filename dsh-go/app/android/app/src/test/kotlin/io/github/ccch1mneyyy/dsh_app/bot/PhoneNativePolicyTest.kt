// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PhoneNativePolicyTest {
    @Test fun timeoutThenLateCallbackCannotUnlockNextAction() {
        val fence = SkyFence("session")
        assertTrue(fence.render("session", "run", 1))
        var acknowledged = 0
        assertTrue(fence.begin())
        val first = PhoneCompletion(fence) { if (fence.pause()) acknowledged++ }
        assertFalse(fence.pause())
        assertFalse(fence.resume())
        assertTrue(first.finish())
        assertEquals(1, acknowledged)
        assertTrue(fence.resume())
        assertTrue(fence.begin())
        assertFalse(first.finish())
        assertEquals(1, acknowledged)
        assertFalse(fence.begin())
        fence.end()
    }

    @Test fun noTextRequiresSuccessfulRecognition() {
        val sparse = listOf("Canvas")
        for (failure in OcrRead.Failure.values())
            assertNull(PhoneOcrPolicy.filter(sparse, failure))
        assertEquals(emptyList<String>(), PhoneOcrPolicy.filter(sparse, OcrRead.Success(emptyList())))
        assertNull(PhoneOcrPolicy.filter(sparse, OcrRead.Success(listOf("password"))))
    }

    @Test fun cacheNeverGrantsAccess() {
        val cache = PackageClassification()
        var checks = 0
        val app = "org.test.foreground"
        repeat(10000) { assertTrue(cache.eligible(app,true,emptySet()) { checks++; true }) }
        assertEquals(1, checks)
        assertFalse(cache.eligible(app,true,setOf(app)) { error("blocked") })
        assertFalse(cache.eligible(app,false,emptySet()) { error("disabled") })
        cache.invalidate()
        assertFalse(cache.eligible(app,true,emptySet()) { checks++; false })
        assertEquals(2, checks)
    }

    @Test fun transientApprovalHintHasFixedDeadlineAndNoDefault() {
        var time = 0L
        val state = PhoneForeground { time }
        assertNull(state.app)
        assertTrue(state.update("a",false,true))
        assertFalse(state.update("self",true,false))
        time = 59999
        assertFalse(state.update("self",true,false))
        time++
        assertTrue(state.update("self",true,false))
        assertNull(state.app)
        state.update("b",false,true)
        assertTrue(state.update("c",false,false))
        assertNull(state.app)
        state.update("d",false,true)
        state.clear()
        assertNull(state.app)
    }

    @Test fun oldFrameCannotCommitOnReturnToSameWindow() {
        val policy = SkydivePolicy {}
        policy.switch("a", 1, true)
        val page = requireNotNull(policy.current)
        var sent = 0
        assertTrue(page.enqueue { sent++; true })
        policy.switch("b", 2, true)
        policy.switch("a", 1, true)
        assertFalse(page.enqueue { sent++; true })
        val fresh = requireNotNull(policy.current)
        policy.close()
        assertFalse(fresh.enqueue { sent++; true })
        assertEquals(1, sent)
    }

    @Test fun standaloneNeedsExactPlanAndDoesNotTransferToAnotherApp() {
        val state = PhoneForeground { 0L }
        val gate = PhoneGate({ 0L }) { "session" }
        val app = "demo.app"
        val id = "perm_12345678"
        val plan = JSONObject("""{"app":"demo.app","mode":"act","steps":[{"op":"tap","target":"Search"}]}""")
        val start = JSONObject().put("phone","start").put("approval",id).put("plan",plan)
        var begins = 0
        var closes = 0
        val surface = object : PhoneSurface {
            override fun begin(app: String,check: () -> Unit): List<String> {
                check()
                begins++
                return listOf("Search")
            }
            override fun inspect(app: String,check: () -> Unit) = error("unexpected")
            override fun step(app: String,step: PhoneStep,check: () -> Unit) = error("unexpected")
            override fun close() { closes++ }
        }
        fun send(msg: JSONObject) = gate.handle(msg,{ state.app },{ surface },{ false })
        state.update(app,false,true)
        assertEquals(app, send(JSONObject().put("phone","status")).getString("app"))
        assertFalse(send(start).getBoolean("ok"))
        assertEquals(0,begins)
        state.update("self",true,false)
        gate.approve(id,PhonePlan(plan).question,requireNotNull(state.app))
        assertTrue(send(start).getBoolean("ok"))
        if (state.update("other.app",false,true)) gate.stop()
        assertEquals(1,closes)
        state.update(app,false,true)
        assertFalse(send(start).getBoolean("ok"))
        assertEquals(1,begins)
    }

    @Test fun denialContainsNoPageAttributes() {
        for (state in SkyAccess.values()) {
            assertEquals(setOf("protected","blocked"),state.denial().keys)
            assertEquals(state != SkyAccess.AVAILABLE,state.denial().values.any { it })
        }
    }
}
