// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.File

/**
 * Independent V20 host-only checks using real product policy/gate/OCR classes
 * and synthetic data. Android services, UI windows and device I/O are replaced
 * by fakes; see docs/research/v20-policy/README.md for the evidence boundary.
 */
class V20PolicyChecksTest {
    private val root: File = System.getProperty("v20.repoRoot")?.let(::File) ?: File(".").absoluteFile
    private val synthetic: JSONObject by lazy {
        JSONObject(File(root, "dsh-go/tooling/bunny-reliability/v20-policy/fixtures/synthetic-cases.json").readText(Charsets.UTF_8))
    }
    private fun app(key: String) = synthetic.getJSONObject("apps").getString(key)
    private fun labels(key: String) = synthetic.getJSONObject("labels").getJSONArray(key).let { a -> List(a.length()) { a.getString(it) } }
    private fun source(rel: String) = File(root, rel).readText(Charsets.UTF_8)

    @Test
    fun noPreselectionAndLegacyPhoneBoundary() {
        val fresh = app("newlyInstalled")
        assertTrue("Skydive must allow a fresh ordinary app without a preselection list",
            PhoneScope.skydive(fresh, emptySet(), true))
        assertFalse(PhoneScope.skydive(app("blocked"), setOf(app("blocked")), true))
        assertFalse(PhoneScope.skydive(fresh, setOf(fresh), true))
        assertFalse(PhoneScope.skydive(fresh, emptySet(), false))
        assertFalse("Legacy non-overlay Phone Use still needs a permitted app",
            PhoneScope.matches(fresh, emptySet(), emptySet()))
        assertTrue(PhoneScope.matches(fresh, setOf(fresh), emptySet()))
        assertFalse(PhoneScope.matches(fresh, setOf(fresh), setOf(fresh)))
        assertFalse(PhoneScope.matches("", setOf(""), emptySet()))
    }

    @Test
    fun policyRotationWindowAndRevocation() {
        var stops = 0
        val policy = SkydivePolicy { stops++ }
        val a = app("allowedA")
        val b = app("allowedB")
        val newly = app("newlyInstalled")
        assertTrue(policy.switch(a, 10, true))
        val first = policy.current!!
        assertFalse(policy.switch(a, 10, true))
        assertTrue(policy.accepts(first, a, 10))

        // Same package, different window: page identity is renewed, target id stays
        // stable only for an uninterrupted same-app window change (By design).
        assertTrue(policy.switch(a, 11, true))
        val sameAppNewWindow = policy.current!!
        assertEquals(a, sameAppNewWindow.app)
        assertEquals(first.id, sameAppNewWindow.id)
        assertNotEquals(first.window, sameAppNewWindow.window)
        assertFalse(policy.accepts(first, a, 11))
        assertTrue(policy.accepts(sameAppNewWindow, a, 11))

        // A -> B -> A must mint a fresh target id and reject all old page proofs.
        repeat(60) {
            assertTrue(policy.switch(b, 20, true))
            val pageB = policy.current!!
            assertNotEquals(sameAppNewWindow.id, pageB.id)
            assertTrue(policy.switch(a, 10, true))
            val pageA = policy.current!!
            assertNotEquals(sameAppNewWindow.id, pageA.id)
            assertFalse(policy.accepts(sameAppNewWindow, a, 10))
            assertFalse(policy.accepts(pageB, b, 20))
        }
        assertTrue(policy.switch(newly, 30, true))
        val freshAppPage = policy.current!!
        assertEquals(newly, freshAppPage.app)

        // Runtime block/revocation invalidates the current page immediately.
        val beforeBlock = policy.current!!
        assertTrue(policy.switch(newly, 30, false))
        assertNull(policy.current)
        assertFalse(policy.accepts(beforeBlock, newly, 30))
        assertTrue(policy.switch(newly, 30, true))
        val afterUnblock = policy.current!!
        assertNotEquals(beforeBlock.id, afterUnblock.id)
        assertFalse(policy.accepts(beforeBlock, newly, 30))

        val stopsBeforeClose = stops
        policy.close()
        assertNull(policy.current)
        assertTrue(stops > stopsBeforeClose)
        assertFalse(policy.switch(a, 10, true))
        assertFalse(policy.switch(a, 10, false))
    }

    @Test
    fun phoneGateExpiryAndOldGrantRejection() {
        var now = 1_000L
        val gate = PhoneGate({ now }) { "synthetic-session" }
        val app = app("allowedA")
        val plan = JSONObject("""{"app":"$app","mode":"act","steps":[{"op":"tap","target":"Search"}]}""")
        val question = PhonePlan(plan).question
        var begins = 0
        var closes = 0
        var steps = 0
        val surface = object : PhoneSurface {
            override fun close() { closes++ }
            override fun beginForeground(app: String, check: () -> Unit): List<String> {
                check(); begins++; return listOf("Search")
            }
            override fun begin(app: String, check: () -> Unit): List<String> {
                check(); begins++; return listOf("Search")
            }
            override fun inspect(app: String, check: () -> Unit): List<String> {
                check(); return listOf("Search")
            }
            override fun step(app: String, step: PhoneStep, check: () -> Unit): List<String> {
                check(); steps++; return emptyList()
            }
        }
        fun start(id: String) = JSONObject().put("phone", "start").put("approval", id).put("plan", plan)
        fun step(session: String) = JSONObject().put("phone", "step").put("session", session).put("index", 1)

        gate.approve("perm_sky-expire-0001", question, app)
        now += 30_001
        val expiredGrant = gate.handle(start("perm_sky-expire-0001"), { app }, { surface }, { false })
        assertFalse(expiredGrant.getBoolean("ok"))
        assertEquals("approval_required", expiredGrant.optString("error"))
        assertEquals(0, begins)

        gate.approve("perm_sky-expire-0002", question, app)
        val started = gate.handle(start("perm_sky-expire-0002"), { app }, { surface }, { false })
        assertTrue(started.getBoolean("ok"))
        assertEquals(1, begins)
        val sid = started.getString("session")

        // Foreground changed away: same request must stop without executing a step.
        val stale = gate.handle(step(sid), { app("allowedB") }, { surface }, { false })
        assertFalse(stale.getBoolean("ok"))
        assertEquals("phone_stopped", stale.optString("error"))
        assertEquals(0, steps)
        assertEquals(1, closes)
        assertFalse(gate.busy())

        // Active-session 60 second deadline also stops before any action.
        gate.approve("perm_sky-expire-0003", question, app)
        val second = gate.handle(start("perm_sky-expire-0003"), { app }, { surface }, { false })
        assertTrue(second.getBoolean("ok"))
        now += 60_001
        val timedOut = gate.handle(step(second.getString("session")), { app }, { surface }, { false })
        assertFalse(timedOut.getBoolean("ok"))
        assertEquals("phone_stopped", timedOut.optString("error"))
        assertEquals(0, steps)
        assertEquals(2, begins)
        assertFalse(gate.busy())
    }

    @Test
    fun ababSwitchDuringCaptureWipesPixelsAndDropsOcrLabels() {
        val gate = PhoneGate({ 0L }) { "s" }
        val access = SkydivePolicy(gate::stop)
        val appA = app("allowedA")
        val appB = app("allowedB")
        access.switch(appA, 10, true)
        val pixels = byteArrayOf(1, 2, 3)
        var labelsDelivered = false
        var closes = 0
        val surface = object : PhoneSurface {
            override fun beginForeground(app: String, check: () -> Unit): List<String> {
                check(); return listOf("safe")
            }
            override fun begin(app: String, check: () -> Unit) = listOf("safe")
            override fun inspect(app: String, check: () -> Unit) = emptyList<String>()
            override fun step(app: String, step: PhoneStep, check: () -> Unit) = error("unexpected step")
            override fun close() { closes++ }
            override fun observeFrame(app: String, check: () -> Unit, labels: (List<String>) -> Unit): ByteArray {
                check()
                labels(listOf("synthetic-ocr-line"))
                access.switch(appB, 20, true)
                access.switch(appA, 10, true)
                return pixels
            }
        }
        val plan = JSONObject("""{"app":"$appA","mode":"observe","steps":[],"vision":"p / m"}""")
        gate.approve("perm_sky-capture-0001", PhonePlan(plan).question, appA)
        val started = gate.handle(
            JSONObject().put("phone", "start").put("approval", "perm_sky-capture-0001").put("plan", plan),
            { access.current?.app }, { surface }, { false }, "p / m"
        )
        assertTrue(started.toString(), started.getBoolean("ok"))
        val key = started.getString("frame")
        assertThrows(PhoneStop::class.java) {
            gate.capture(key, "p / m", { access.current?.app }, { false }) { labelsDelivered = true }
        }
        assertFalse(labelsDelivered)
        assertArrayEquals(ByteArray(3), pixels)
        assertEquals(1, closes)
        assertFalse(gate.busy())
    }

    @Test
    fun sensitiveOcrLinesRejectTheWholeFrame() {
        for (line in labels("sensitive")) {
            assertNull("Sensitive OCR line must reject frame: $line",
                PhoneOcrPolicy.filter(emptyList(), listOf("benign", line)))
        }
        assertTrue(PhoneOcrPolicy.needed(labels("sparse")))
        assertFalse(PhoneOcrPolicy.needed(labels("benign")))
    }

    @Test
    fun pauseWithoutSafeAckLeavesPresentationPending() {
        // Characterization of the real UI state classes. DuplexLink's gesture
        // callback currently ends the fence without calling window.paused(true).
        val fence = SkyFence("s")
        assertTrue(fence.render("s", "r", 1))
        assertTrue(fence.begin())
        assertFalse(fence.pause()) // busy -> pause returns "not yet safe"
        val ui = SkyPresentation()
        assertTrue(ui.foreground(1, SkyAccess.BLOCKED))
        ui.paused(false)
        fence.end()
        // Missing ack: the state machine remains pending.
        assertTrue(ui.pending)
        assertFalse(ui.canResume)
        assertEquals("应用已禁止 · 正在暂停", ui.title("正在操作"))
        assertTrue(ui.foreground(2, SkyAccess.AVAILABLE))
        assertFalse("Returning to an allowed app must not clear pending without an ack", ui.canResume)
        assertEquals("正在暂停动作", ui.title("正在操作"))
        // Only the explicit acknowledgement expected from SkydiveBridge.execute/switchApp
        // (but absent in DuplexLink gesture completion) clears it.
        ui.paused(true)
        assertTrue(ui.canResume)
    }

    @Test
    fun bridgeHasExplicitPauseAckOnLegacyExecuteAndSwitchPaths() {
        val src = source("dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/SkydiveBridge.kt")
        val execute = src.substringAfter("fun execute(").substringBefore("internal class Session")
        assertTrue(execute.contains("window.paused("))
        val switchApp = src.substringAfter("override fun switchApp(").substringBefore("internal fun duplexOwner")
        assertTrue(switchApp.contains("window.paused("))
    }
}
