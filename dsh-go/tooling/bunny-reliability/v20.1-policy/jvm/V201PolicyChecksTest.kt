// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * Independent V20.1 host-only checks using real product policy/gate/OCR/state
 * classes and synthetic data. Android services, UI windows and device I/O are
 * replaced by fakes/reflection-allocated shells; see docs/research/v20.1-policy/.
 */
class V201PolicyChecksTest {
    private val root: File = System.getProperty("v201.repoRoot")?.let(::File) ?: File(".").absoluteFile
    private val synthetic: JSONObject by lazy {
        JSONObject(File(root, "dsh-go/tooling/bunny-reliability/v20.1-policy/fixtures/synthetic-cases.json")
            .readText(Charsets.UTF_8))
    }
    private fun app(key: String) = synthetic.getJSONObject("apps").getString(key)
    private fun labels(key: String): List<String> {
        val a = synthetic.getJSONObject("labels").getJSONArray(key)
        return List(a.length()) { a.getString(it) }
    }
    private fun source(rel: String) = File(root, rel).readText(Charsets.UTF_8)
    private val bot = "dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot"

    private val unsafe: sun.misc.Unsafe by lazy {
        val f = sun.misc.Unsafe::class.java.getDeclaredField("theUnsafe")
        f.isAccessible = true
        f.get(null) as sun.misc.Unsafe
    }
    private fun offset(c: Class<*>, name: String): Long =
        unsafe.objectFieldOffset(c.getDeclaredField(name))
    private fun allocateSession(
        id: String,
        dead: Boolean = false,
        access: SkydivePolicy? = null,
        service: BunnyPhoneService? = null,
    ): SkydiveBridge.Session {
        val c = SkydiveBridge.Session::class.java
        val s = unsafe.allocateInstance(c) as SkydiveBridge.Session
        unsafe.putObject(s, offset(c, "id"), id)
        unsafe.putBoolean(s, offset(c, "dead"), dead)
        if (access != null) unsafe.putObject(s, offset(c, "access"), access)
        if (service != null) unsafe.putObject(s, offset(c, "service"), service)
        return s
    }
    private fun allocateService(): BunnyPhoneService =
        unsafe.allocateInstance(BunnyPhoneService::class.java) as BunnyPhoneService

    private class FakePolicy(
        private val session: SkydiveBridge.Session,
        private val apps: Set<String>,
    ) : SkyAppPolicy {
        override fun session(id: String) = session.takeIf { it.id == id }
        override fun allowed(id: String, app: String) = id == session.id && app in apps
        override fun switchApp(
            id: String, sourceId: String, destination: String, deadline: Long,
            current: () -> Boolean, complete: (Boolean) -> Unit,
        ) = complete(false)
    }

    @Test
    fun blacklistAllowsFreshOrdinaryAppWithoutWhitelist() {
        val fresh = app("newlyInstalled")
        val blocked = app("blocked")
        assertTrue("fresh ordinary app needs no preselection",
            PhoneScope.skydive(fresh, emptySet(), true))
        assertFalse(PhoneScope.skydive(blocked, setOf(blocked), true))
        assertFalse(PhoneScope.skydive(fresh, setOf(fresh), true))
        assertFalse(PhoneScope.skydive(fresh, emptySet(), false))
        assertFalse(PhoneScope.skydive("  ", emptySet(), true))
        // Legacy non-overlay whitelist helper is only retained for old contract tests.
        assertFalse(PhoneScope.matches(fresh, emptySet(), emptySet()))
        assertTrue(PhoneScope.matches(fresh, setOf(fresh), emptySet()))
        assertFalse(PhoneScope.matches(fresh, setOf(fresh), setOf(fresh)))

        val cache = PackageClassification()
        var checks = 0
        repeat(10_000) {
            assertTrue(cache.eligible(fresh, true, emptySet()) { checks++; true })
        }
        assertEquals("classification cache may only cache package classification", 1, checks)
        assertFalse(cache.eligible(fresh, true, setOf(fresh)) { error("blacklist must precede cache") })
        assertFalse(cache.eligible(fresh, false, emptySet()) { error("disabled must precede cache") })
        assertFalse(cache.eligible("", true, emptySet()) { error("blank must precede cache") })
        assertTrue(cache.eligible(app("allowedA"), true, emptySet()) { checks++; true })
        assertEquals(2, checks)
        cache.invalidate()
        assertFalse(cache.eligible(fresh, true, emptySet()) { checks++; false })
        assertEquals(3, checks)

        val host = source("$bot/BunnyPhoneHost.kt")
        assertFalse("host must not read or write persisted whitelist",
            host.contains("getStringSet(\"permitted\"") || host.contains("putStringSet(\"permitted\""))
        assertEquals("only legacy cleanup may mention the removed whitelist key",
            1, Regex("\\.remove\\(\"permitted\"\\)").findAll(host).count())
        assertFalse("legacy phoneAllow entry must be gone", host.contains("phoneAllow"))
        assertFalse("legacy phoneSelect entry must be gone", host.contains("phoneSelect"))
        assertFalse("legacy app preference must be gone", host.contains("getString(\"app\""))
        assertTrue(host.contains("SkydiveBridge.page()?.app"))
        assertTrue(host.contains("standalone.app"))
        assertTrue(host.contains("app !in blocked(c)"))
        val settingsBody = host.substringAfter("fun settings(").substringBefore("return mapOf(\"skyOptions\"")
        assertFalse("settings must not expose allowlist operations",
            settingsBody.contains("\"phoneSelect\"") || settingsBody.contains("\"phoneAllow\""))
    }

    @Test
    fun foregroundCandidateIsShortAndNeverPersisted() {
        var now = 0L
        val hint = PhoneForeground { now }
        assertNull(hint.app)
        assertTrue(hint.update(app("allowedA"), false, true))
        assertEquals(app("allowedA"), hint.app)
        assertFalse("repeated Bunny foreground events must not extend the same hint",
            hint.update(app("own"), true, false))
        now = 59_999L
        assertFalse(hint.update(app("own"), true, false))
        assertEquals(app("allowedA"), hint.app)
        now = 60_000L
        assertTrue(hint.update(app("own"), true, false))
        assertNull("candidate must expire at 60s", hint.app)
        assertFalse(hint.update(app("own"), true, false))
        assertNull(hint.app)
        hint.update(app("allowedB"), false, true)
        assertTrue(hint.update(app("protectedPackage"), false, false))
        assertNull("leaving to an ineligible app clears candidate", hint.app)
        hint.update(app("allowedB"), false, true)
        hint.clear()
        assertNull(hint.app)
    }

    @Test
    fun pageIdentityRetireAndEnqueueAreFailClosed() {
        var stops = 0
        val policy = SkydivePolicy { stops++ }
        val a = app("allowedA")
        val b = app("allowedB")
        val fresh = app("newlyInstalled")
        assertTrue(policy.switch(a, 10, true))
        val pageA = policy.current!!
        assertTrue(policy.accepts(pageA, a, 10))
        assertFalse(policy.switch(a, 10, true))

        assertTrue(policy.switch(a, 11, true))
        val sameAppNewWindow = policy.current!!
        assertEquals("same-app window change preserves targetId", pageA.id, sameAppNewWindow.id)
        assertNotEquals(pageA.window, sameAppNewWindow.window)
        assertFalse("old window proof is retired", policy.accepts(pageA, a, 11))
        assertTrue(policy.accepts(sameAppNewWindow, a, 11))
        var sent = 0
        assertFalse("retired page cannot enqueue", pageA.enqueue { sent++; true })
        assertEquals(0, sent)
        assertTrue(sameAppNewWindow.enqueue { sent++; true })
        assertEquals(1, sent)

        repeat(60) {
            assertTrue(policy.switch(b, 20, true))
            val pageB = policy.current!!
            assertNotEquals(sameAppNewWindow.id, pageB.id)
            assertTrue(policy.switch(a, 10, true))
            val pageA2 = policy.current!!
            assertNotEquals(sameAppNewWindow.id, pageA2.id)
            assertFalse(policy.accepts(sameAppNewWindow, a, 10))
            assertFalse(policy.accepts(pageB, b, 20))
            assertFalse(pageB.enqueue { sent++; true })
            assertEquals(1, sent)
        }
        assertTrue(policy.switch(fresh, 30, true))
        val freshPage = policy.current!!
        assertTrue(freshPage.enqueue { sent++; true })
        assertEquals(2, sent)

        val beforeBlock = policy.current!!
        assertTrue(policy.switch(fresh, 30, false))
        assertNull(policy.current)
        assertFalse(policy.accepts(beforeBlock, fresh, 30))
        assertFalse(beforeBlock.enqueue { sent++; true })
        assertEquals(2, sent)
        assertTrue(policy.switch(fresh, 30, true))
        val afterUnblock = policy.current!!
        assertNotEquals(beforeBlock.id, afterUnblock.id)

        val stopsBeforeClose = stops
        policy.close()
        assertNull(policy.current)
        assertTrue(stops > stopsBeforeClose)
        assertFalse(policy.switch(a, 10, true))
        assertFalse(afterUnblock.enqueue { sent++; true })
        assertEquals(2, sent)
        policy.close()
    }

    @Test
    fun pageEnqueueCompletionSerializesWithRetire() {
        val policy = SkydivePolicy {}
        assertTrue(policy.switch(app("allowedA"), 10, true))
        val page = policy.current!!
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        val finished = CountDownLatch(1)
        val sent = AtomicInteger(0)
        val enqueue = Thread {
            assertTrue(page.enqueue {
                entered.countDown()
                assertTrue(release.await(2, TimeUnit.SECONDS))
                sent.incrementAndGet()
                true
            })
            finished.countDown()
        }
        val retire = Thread {
            assertTrue(entered.await(2, TimeUnit.SECONDS))
            page.retire()
            finished.countDown()
        }
        enqueue.start()
        assertTrue(entered.await(2, TimeUnit.SECONDS))
        retire.start()
        assertFalse("retire must wait for an in-flight enqueue callback",
            finished.await(150, TimeUnit.MILLISECONDS))
        release.countDown()
        assertTrue(finished.await(2, TimeUnit.SECONDS))
        enqueue.join(2000)
        retire.join(2000)
        assertEquals(1, sent.get())
        assertFalse(page.enqueue { sent.incrementAndGet(); true })
        assertEquals(1, sent.get())
    }

    @Test
    fun phoneGateExpiryHiddenChecksAndRevokeBeforeCapture() {
        var now = 1_000L
        val gate = PhoneGate({ now }) { "synthetic-session" }
        val appA = app("allowedA")
        val appB = app("allowedB")
        val vision = "provider / model"
        val observePlan = JSONObject("""{"app":"$appA","mode":"observe","steps":[],"vision":"$vision"}""")
        val question = PhonePlan(observePlan).question
        var begins = 0
        var observes = 0
        var closes = 0
        var steps = 0
        var labelsDelivered = false
        val pixels = byteArrayOf(1, 2, 3)
        val surface = object : PhoneSurface {
            override fun begin(app: String, check: () -> Unit): List<String> {
                check(); begins++; return listOf("Search")
            }
            override fun beginForeground(app: String, check: () -> Unit): List<String> {
                check(); begins++; return listOf("Search")
            }
            override fun inspect(app: String, check: () -> Unit): List<String> = emptyList()
            override fun step(app: String, step: PhoneStep, check: () -> Unit): List<String> {
                check(); steps++; return emptyList()
            }
            override fun observeFrame(app: String, check: () -> Unit, labels: (List<String>) -> Unit): ByteArray {
                check(); observes++; labels(listOf("synthetic-ocr")); return pixels
            }
            override fun close() { closes++ }
        }
        fun start(id: String) = JSONObject().put("phone", "start").put("approval", id).put("plan", observePlan)

        // Exact pending approval checks and revoke only for matching pending grant.
        gate.approve("perm_sky-check-0001", question, appA)
        assertThrows(PhoneStop::class.java) { gate.approve("perm_sky-check-0001", question, appA) }
        assertFalse(gate.revoke("perm_sky-check-0001", question + "x"))
        assertTrue(gate.revoke("perm_sky-check-0001", question))
        assertFalse(gate.revoke("perm_sky-check-0001", question))
        val revoked = gate.handle(start("perm_sky-check-0001"), { appA }, { surface }, { false }, vision)
        assertFalse(revoked.getBoolean("ok"))
        assertEquals("approval_required", revoked.optString("error"))
        assertEquals(0, begins)

        // 30 second approval expiry never reaches the surface.
        gate.approve("perm_sky-check-0002", question, appA)
        now += 30_001L
        val expired = gate.handle(start("perm_sky-check-0002"), { appA }, { surface }, { false }, vision)
        assertFalse(expired.getBoolean("ok"))
        assertEquals("approval_required", expired.optString("error"))
        assertEquals(0, begins)

        // Start then revoke before capture: frame token is single-use and dead.
        gate.approve("perm_sky-check-0003", question, appA)
        val started = gate.handle(start("perm_sky-check-0003"), { appA }, { surface }, { false }, vision)
        assertTrue(started.toString(), started.getBoolean("ok"))
        assertEquals(1, begins)
        val frame = started.getString("frame")
        assertNotNull(frame)
        assertThrows(PhoneStop::class.java) { gate.approve("perm_sky-check-0003", question, appA) }
        gate.stop()
        assertEquals(1, closes)
        assertFalse(gate.busy())
        val err = assertThrows(PhoneStop::class.java) {
            gate.capture(frame, vision, { appA }, { false }) { labelsDelivered = true }
        }
        assertEquals("phone_stopped", err.reason)
        assertEquals(0, observes)
        assertFalse(labelsDelivered)
        assertThrows(PhoneStop::class.java) {
            gate.capture(frame, vision, { appA }, { false }) { labelsDelivered = true }
        }
        assertEquals(0, observes)

        // Revoke forced inside observeFrame after validation but before delivery:
        // pixels are wiped and labels are not pushed to the caller.
        val gate2 = PhoneGate({ 0L }) { "synthetic-session-2" }
        var closes2 = 0
        val pixels2 = byteArrayOf(9, 8, 7)
        val surface2 = object : PhoneSurface {
            override fun begin(app: String, check: () -> Unit) = listOf("Search")
            override fun beginForeground(app: String, check: () -> Unit) = listOf("Search")
            override fun inspect(app: String, check: () -> Unit) = emptyList<String>()
            override fun step(app: String, step: PhoneStep, check: () -> Unit) = error("unexpected step")
            override fun observeFrame(app: String, check: () -> Unit, labels: (List<String>) -> Unit): ByteArray {
                check()
                labels(listOf("synthetic-ocr-2"))
                gate2.stop()
                return pixels2
            }
            override fun close() { closes2++ }
        }
        gate2.approve("perm_sky-check-0004", question, appA)
        val started2 = gate2.handle(start("perm_sky-check-0004"), { appA }, { surface2 }, { false }, vision)
        assertTrue(started2.toString(), started2.getBoolean("ok"))
        val frame2 = started2.getString("frame")
        var lateLabels = false
        val err2 = assertThrows(PhoneStop::class.java) {
            gate2.capture(frame2, vision, { appA }, { false }) { lateLabels = true }
        }
        assertEquals("phone_stopped", err2.reason)
        assertFalse(lateLabels)
        assertArrayEquals(ByteArray(3), pixels2)
        assertEquals(1, closes2)
        assertFalse(gate2.busy())

        // Session 60s timeout, foreground change and step index/replay checks.
        val gate3 = PhoneGate({ now }) { "synthetic-session-3" }
        val stepPlan = JSONObject("""{"app":"$appA","mode":"act","steps":[{"op":"tap","target":"Search"}]}""")
        val stepQuestion = PhonePlan(stepPlan).question
        var starts3 = 0
        var steps3 = 0
        var closes3 = 0
        val surface3 = object : PhoneSurface {
            override fun begin(app: String, check: () -> Unit): List<String> {
                check(); starts3++; return listOf("Search")
            }
            override fun beginForeground(app: String, check: () -> Unit): List<String> {
                check(); starts3++; return listOf("Search")
            }
            override fun inspect(app: String, check: () -> Unit) = emptyList<String>()
            override fun step(app: String, step: PhoneStep, check: () -> Unit): List<String> {
                check(); steps3++; return listOf("Search")
            }
            override fun close() { closes3++ }
        }
        fun stepReq(session: String, index: Int) =
            JSONObject().put("phone", "step").put("session", session).put("index", index)
        fun startStep(id: String) =
            JSONObject().put("phone", "start").put("approval", id).put("plan", stepPlan)

        gate3.approve("perm_sky-check-0005", stepQuestion, appA)
        // App mismatch at start is rejected before begin().
        val wrongApp = gate3.handle(startStep("perm_sky-check-0005"), { appB }, { surface3 }, { false }, null)
        assertFalse(wrongApp.getBoolean("ok"))
        assertEquals(0, starts3)
        gate3.approve("perm_sky-check-0006", stepQuestion, appA)
        now += 1
        val stepStarted = gate3.handle(startStep("perm_sky-check-0006"), { appA }, { surface3 }, { false }, null)
        val sid = stepStarted.getString("session")
        assertTrue(stepStarted.toString(), stepStarted.getBoolean("ok"))
        assertEquals(1, starts3)
        // Wrong session/index never executes a step.
        val wrongSession = gate3.handle(stepReq("other", 1), { appA }, { surface3 }, { false }, null)
        assertFalse(wrongSession.getBoolean("ok"))
        val replayIndex = gate3.handle(stepReq(sid, 0), { appA }, { surface3 }, { false }, null)
        assertFalse(replayIndex.getBoolean("ok"))
        assertEquals(0, steps3)
        // Foreground change stops before any step.
        val stale = gate3.handle(stepReq(sid, 1), { appB }, { surface3 }, { false }, null)
        assertFalse(stale.getBoolean("ok"))
        assertEquals("phone_stopped", stale.optString("error"))
        assertEquals(0, steps3)
        assertEquals(1, closes3)
        assertFalse(gate3.busy())

        gate3.approve("perm_sky-check-0007", stepQuestion, appA)
        val timed = gate3.handle(startStep("perm_sky-check-0007"), { appA }, { surface3 }, { false }, null)
        assertTrue(timed.getBoolean("ok"))
        now += 60_001L
        val expiredSession = gate3.handle(stepReq(timed.getString("session"), 1), { appA }, { surface3 }, { false }, null)
        assertFalse(expiredSession.getBoolean("ok"))
        assertEquals("phone_stopped", expiredSession.optString("error"))
        assertEquals(0, steps3)
        assertFalse(gate3.busy())

        // Plan validation rejects protected/sensitive actions and extra keys.
        assertThrows(PhoneStop::class.java) {
            PhonePlan(JSONObject("""{"app":"$appA","mode":"act","steps":[{"op":"tap","target":"密码"}]}"""))
        }
        assertThrows(PhoneStop::class.java) {
            PhonePlan(JSONObject("""{"app":"$appA","mode":"act","steps":[{"op":"tap","target":"Search","extra":1}]}"""))
        }
        assertThrows(PhoneStop::class.java) {
            PhonePlan(JSONObject("""{"app":"$appA","mode":"act","steps":[{"op":"input","target":"Search","value":"123456"}]}"""))
        }
    }

    @Test
    fun ocrRequiresSuccessfulRecognitionAndRejectsWholeFrame() {
        val sparse = labels("sparse")
        assertTrue(PhoneOcrPolicy.needed(sparse))
        for (failure in OcrRead.Failure.values()) {
            assertNull("OCR $failure must reject sparse frame", PhoneOcrPolicy.filter(sparse, failure))
        }
        assertEquals(emptyList<String>(), PhoneOcrPolicy.filter(sparse, OcrRead.Success(emptyList())))
        assertEquals(labels("ocrBenign"), PhoneOcrPolicy.filter(sparse, OcrRead.Success(labels("ocrBenign"))))
        for (line in labels("sensitive")) {
            assertNull("sensitive OCR line must reject whole frame: $line",
                PhoneOcrPolicy.filter(sparse, OcrRead.Success(listOf("benign", line))))
            assertNull("legacy untyped OCR with sensitive line must reject: $line",
                PhoneOcrPolicy.filter(emptyList(), listOf("benign", line)))
        }
        assertNull("legacy empty OCR list cannot prove no text on sparse page",
            PhoneOcrPolicy.filter(sparse, emptyList<String>()))
        assertFalse(PhoneOcrPolicy.needed(labels("benign")))
        assertEquals(labels("ocrBenign"), PhoneOcrPolicy.filter(labels("benign"), listOf("synthetic extra line")))

        val noOcr = source("dsh-go/app/android/app/src/noBunnyOcr/kotlin/io/github/ccch1mneyyy/dsh_app/bot/PhoneOcr.kt")
        assertTrue(noOcr.contains("OcrRead.Failure.UNAVAILABLE"))
        val realOcr = source("dsh-go/app/android/app/src/bunnyOcr/kotlin/io/github/ccch1mneyyy/dsh_app/bot/PhoneOcr.kt")
        for (failure in listOf("BUSY", "TIMEOUT", "INTERRUPTED", "FAILED")) {
            assertTrue("bunnyOcr must map $failure to OcrRead.Failure", realOcr.contains("OcrRead.Failure.$failure"))
        }
        assertTrue(realOcr.contains("OcrRead.Success"))
        val policy = source("$bot/PhoneOcrPolicy.kt")
        assertTrue(policy.contains("is OcrRead.Failure -> null"))
        val service = source("$bot/BunnyPhoneService.kt")
        assertTrue(service.contains("PhoneOcrPolicy.filter(nodes, PhoneOcr.read(bytes)) == null"))
        assertTrue(service.contains("if (!accepted) bytes.fill(0)"))
    }

    @Test
    fun skyNavigationPolicyChecksIdentityAndFailsClosed() {
        val appA = app("allowedA")
        val appB = app("allowedB")
        val previous = SkyNavigation.policy
        val access = SkydivePolicy {}
        assertTrue(access.switch(appA, 10, true))
        val service = allocateService()
        val session = allocateSession("session-1", access = access, service = service)
        val policy = FakePolicy(session, setOf(appA))
        try {
            SkyNavigation.policy = policy
            assertTrue("valid policy session and package are permitted",
                SkyNavigation.permits(policy, session, appA))
            assertFalse("app must be allowed by policy", SkyNavigation.permits(policy, session, appB))
            assertFalse(SkyNavigation.permits(policy, session, "bad"))
            assertFalse(SkyNavigation.permits(policy, session, "1bad.app"))
            assertFalse(SkyNavigation.permits(policy, session, "demo"))
            assertFalse(SkyNavigation.permits(policy, session, "a..b"))
            assertFalse(SkyNavigation.permits(policy, session, "demo.alpha/x"))
            assertFalse(SkyNavigation.permits(policy, session, "demo." + "a".repeat(116)))
            assertFalse(SkyNavigation.permits(FakePolicy(session, setOf(appA)), session, appA))
            val other = allocateSession("other-session", access = access, service = service)
            assertFalse(SkyNavigation.permits(policy, other, appA))
            val dead = allocateSession("session-1", dead = true, access = access, service = service)
            assertFalse(SkyNavigation.permits(FakePolicy(dead, setOf(appA)), dead, appA))

            // Service shell is not the registered BunnyPhoneHost.service, so valid()/safe() fail closed.
            assertFalse(session.valid())
            assertFalse("safe must not authorize without registered service",
                SkyNavigation.safe(session, policy))
            SkyNavigation.policy = null
            assertFalse(SkyNavigation.permits(policy, session, appA))
            assertFalse(SkyNavigation.safe(session, null))
        } finally {
            SkyNavigation.policy = previous
        }

        val nav = source("$bot/SkyNavigation.kt")
        assertTrue(nav.contains("policy === p && p.session(s.id) === s && !s.dead"))
        assertTrue(nav.contains("p.allowed(s.id, app)"))
        assertTrue(nav.contains("s.valid() && s.service.safeForResume(s.target)"))
    }

    @Test
    fun skyDraftSubmitReceiptsAreGenerationAndCommandScoped() {
        val draft = SkyDraft()
        val first = draft.begin()!!
        assertEquals(first, draft.pending)
        assertNull("same edit version cannot be submitted twice", draft.begin())
        draft.edited()
        val second = draft.begin()!!
        assertNotEquals(first, second)
        assertEquals(second, draft.pending)
        assertEquals("late receipt for previous edit must be ignored",
            SkyDraft.Result.IGNORE, draft.settle(first, true))
        assertEquals(second, draft.pending)
        assertEquals(SkyDraft.Result.KEEP, draft.settle(second, false))
        assertNull(draft.pending)
        val third = draft.begin()!!
        assertNotEquals(second, third)
        draft.edited()
        draft.edited()
        assertEquals("accepted receipt after a newer edit must not clear/newer state",
            SkyDraft.Result.IGNORE, draft.settle(third, true))
        assertNull(draft.pending)
        val fourth = draft.begin()!!
        assertEquals(SkyDraft.Result.CLEAR, draft.settle(fourth, true))
        assertNull(draft.pending)
        assertEquals(SkyDraft.Result.IGNORE, draft.settle(fourth, true))
        assertEquals("late old receipt cannot settle a new pending submit",
            SkyDraft.Result.IGNORE, run {
                val p = draft.begin()!!
                val r = draft.settle(second, true)
                assertEquals(p, draft.pending)
                r
            })

        val bridge = source("$bot/SkydiveBridge.kt")
        assertTrue(bridge.contains("if (type == \"submit\") data[\"commandId\"] = window.pendingSubmitId ?: return"))
        assertTrue(bridge.contains("window.submissionResult(id, matches(data) && ack?.get(\"commandId\") == id &&"))
        assertTrue(bridge.contains("ack[\"accepted\"] == true"))
        val window = source("$bot/SkyWindow.kt")
        assertTrue(window.contains("val id = submissions.begin() ?: return"))
        assertTrue(window.contains("fun submissionResult(id: String, accepted: Boolean)"))
        assertTrue(window.contains("submissions.edited()"))
    }

    @Test
    fun envelopeDenialAndPauseAckStateBehaviour() {
        for (state in SkyAccess.values()) {
            val denial = state.denial()
            assertEquals(setOf("protected", "blocked"), denial.keys)
            assertEquals(state != SkyAccess.AVAILABLE, denial.values.any { it })
            assertEquals(state == SkyAccess.BLOCKED, denial["blocked"])
            assertEquals(state != SkyAccess.AVAILABLE && state != SkyAccess.BLOCKED, denial["protected"])
        }
        val link = source("$bot/DuplexLink.kt")
        val screen = link.substringAfter("private fun screen(): Map<String,Any> {")
            .substringBefore("private fun envelope(")
        assertFalse("legacy screen() regex targets source format; fields live in envelope()",
            screen.contains("protected") || screen.contains("blocked"))
        val envelope = link.substringAfter("private fun envelope(").substringBefore("private fun destination(")
        assertTrue("real envelope wraps screen with AVAILABLE denial false/true flags",
            envelope.contains("SkyAccess.AVAILABLE.denial()"))
        val revoke = link.substringAfter("private fun revoke(").substringBefore("private fun screen()")
        assertTrue(revoke.contains("denial.denial()"))
        assertTrue(revoke.contains("\"allowed\" to emptyList<String>()"))
        assertTrue(revoke.contains("\"type\" to \"session.closed\""))
        assertTrue(revoke.contains("\"reason\" to \"revoked\""))
        assertFalse("revoke payload must not include labels or pixels",
            revoke.contains("labels") || revoke.contains("jpeg") || revoke.contains("bytes"))
        val same = link.substringAfter("private fun same(").substringBefore("private fun answer(")
        assertTrue(same.contains("map[\"protected\"] == true || map[\"blocked\"] == true"))
        assertTrue(link.contains("return frame.scoped { bound() && owner.page == revision }"))

        // V20 D-02 red test now green: DuplexAction acknowledges a pending pause at completion.
        val fence = SkyFence("s")
        assertTrue(fence.render("s", "r", 1))
        val ui = SkyPresentation()
        var replies = 0
        val action = DuplexAction(fence, {}, { uncertain ->
            assertFalse(uncertain)
            ui.paused(true)
        }) { result -> replies++; assertEquals(true, result?.get("ok")) }
        assertFalse("pause during an in-flight action must wait for ack", fence.pause())
        ui.foreground(1, SkyAccess.BLOCKED)
        ui.paused(false)
        assertTrue(ui.pending)
        assertFalse(ui.canResume)
        action.finish(mapOf("ok" to true))
        assertFalse("pending pause is acknowledged at action completion", ui.pending)
        assertEquals("应用已禁止 · 动作已暂停", ui.title("activity"))
        assertFalse("restricted foreground must not become resumable", ui.canResume)
        ui.foreground(2, SkyAccess.AVAILABLE)
        assertTrue(ui.canResume)
        assertEquals(1, replies)
        assertTrue(fence.resume())
        ui.resumed()
        val next = DuplexAction(fence, {}, {}) {}
        action.run()
        assertTrue("late old completion callback must not end the next action fence", fence.executing())
        next.finish(mapOf("error" to "denied"))
        fence.end()

        // PhoneCompletion single ownership protects late callbacks as well.
        val pending = SkyFence("s2")
        assertTrue(pending.render("s2", "r", 0))
        assertTrue(pending.begin())
        var acked = 0
        val completion = PhoneCompletion(pending) { acked++; pending.pause() }
        assertTrue(completion.finish())
        assertFalse(completion.finish())
        assertEquals(1, acked)

        val presentation = SkyPresentation()
        presentation.foreground(1, SkyAccess.AVAILABLE)
        presentation.uncertain()
        assertFalse(presentation.canResume)
        assertTrue(presentation.title("activity").contains("结果未知"))
        presentation.paused(true)
        assertFalse(presentation.canResume)
        val presentation2 = SkyPresentation()
        presentation2.foreground(1, SkyAccess.AVAILABLE)
        assertFalse(presentation2.unknown)
    }

    @Test
    fun nativeWindowIdentityAccessibilityAndIntegrationInvariants() {
        val xmlDefault = source("dsh-go/app/android/app/src/bunny/res/xml/bunny_phone.xml")
        val xml34 = source("dsh-go/app/android/app/src/bunny/res/xml-v34/bunny_phone.xml")
        fun attr(xml: String, name: String): String =
            Regex("android:" + name + "=\"([^\"]*)\"").find(xml)?.groupValues?.get(1) ?: ""
        for ((name, xml) in listOf("default" to xmlDefault, "v34" to xml34)) {
            val events = attr(xml, "accessibilityEventTypes").split("|")
            for (event in listOf("typeWindowStateChanged", "typeWindowsChanged", "typeViewTextChanged",
                "typeViewScrolled", "typeWindowContentChanged")) {
                assertTrue("$name lacks $event", event in events)
            }
            val flags = attr(xml, "accessibilityFlags").split("|")
            assertTrue("$name lacks flagReportViewIds", "flagReportViewIds" in flags)
            assertTrue("$name lacks flagRetrieveInteractiveWindows", "flagRetrieveInteractiveWindows" in flags)
            assertEquals("$name gestures", "true", attr(xml, "canPerformGestures"))
            assertEquals("$name retrieve", "true", attr(xml, "canRetrieveWindowContent"))
            assertEquals("$name timeout", "70", attr(xml, "notificationTimeout"))
            assertEquals("$name tool", "false", attr(xml, "isAccessibilityTool"))
        }
        assertEquals("v34 keeps screenshot capability", "true", attr(xml34, "canTakeScreenshot"))
        assertTrue("default XML must not advertise screenshot capability",
            attr(xmlDefault, "canTakeScreenshot").isEmpty() || attr(xmlDefault, "canTakeScreenshot") == "false")

        val manifest = source("dsh-go/app/android/app/src/bunny/AndroidManifest.xml")
        assertTrue(manifest.contains("android:name=\".bot.BunnyPhoneService\""))
        assertTrue(manifest.contains("android.permission.BIND_ACCESSIBILITY_SERVICE"))
        assertTrue(manifest.contains("android:enabled=\"false\""))
        assertTrue(manifest.contains("android.accessibilityservice.AccessibilityService"))
        assertTrue(manifest.contains("android:resource=\"@xml/bunny_phone\""))
        val service = source("$bot/BunnyPhoneService.kt")
        for (needle in listOf("TYPE_WINDOWS_CHANGED", "TYPE_VIEW_TEXT_CHANGED", "windows.single", "windows.any",
            "dispatchGesture", "CAPABILITY_CAN_TAKE_SCREENSHOT", "epoch::enqueue", "bytes.fill(0)",
            "SkydiveBridge.protectedPage", "safeForImage", "SkydiveBridge.page() === epoch")) {
            assertTrue("BunnyPhoneService must contain $needle", service.contains(needle))
        }
        assertFalse("service must not replace XML service info at runtime", service.contains("setServiceInfo"))

        val host = source("$bot/BunnyPhoneHost.kt")
        for (needle in listOf("fun skyEligible", "classification.eligible(app, canOpen(c), blocked(c))",
            "classification.invalidate()", "service?.refreshForeground()", "if (deny && standalone.app == pkg)",
            "app !in blocked(c)", "SkydiveBridge.page()?.app == app")) {
            assertTrue("BunnyPhoneHost must contain $needle", host.contains(needle))
        }

        val bridge = source("$bot/SkydiveBridge.kt")
        for (needle in listOf("isKeyguardLocked", "s.restricted(SkyAccess.PROTECTED)", "s.access.switch(null, -1, false)",
            "s.window.invalidatePage()", "s.access.current?.retire()", "if (previous != null && state != SkyAccess.AVAILABLE) restricted(state)",
            "pkg in BunnyPhoneHost.blocked(service) -> SkyAccess.BLOCKED", "access.accepts(bound, root.packageName?.toString(), root.windowId)",
            "window.paused(true)", "onRevoked?.invoke(state)", "DuplexLink.disarm(s.id)")) {
            assertTrue("SkydiveBridge must contain $needle", bridge.contains(needle))
        }

        val link = source("$bot/DuplexLink.kt")
        for (needle in listOf("SkyNavigation.safe(owner,policy)", "!dead && owner.accessState == SkyAccess.AVAILABLE",
            "owner.service.duplexWindow(page.app)", "val revision = owner.page",
            "if (restricted || SkydiveBridge.page() == null) return revoke()",
            "cancelNavigation?.invoke()", "cancelNavigation = it", "generation++",
            "if (owner.targetId != source || owner.page != sourcePage)",
            "pendingUntil > SystemClock.elapsedRealtime()", "SkyNavigation.permits(policy,owner,dest)",
            "SystemClock.elapsedRealtime() < until", "same(saved[\"frame\"])",
            "if (result == null || !runCatching { current() }.getOrDefault(false)) reject(r)")) {
            assertTrue("DuplexLink must contain $needle", link.contains(needle))
        }
        val engine = source("$bot/duplex/engine/OmniEngine.kt")
        assertTrue(engine.contains("if (frame != null && !frame.claim())"))
        assertTrue(engine.contains("frame?.commit?.invoke(enqueue)"))
        val frame = source("$bot/duplex/engine/Duplex.kt")
        assertTrue(frame.contains("consumed.compareAndSet(false, true) && stamp?.invoke() != false"))
        val policySrc = source("$bot/SkydivePolicy.kt")
        assertTrue(policySrc.contains("fun enqueue(send: () -> Boolean): Boolean = !retired && send()"))
        assertTrue(policySrc.contains("fun retire() { retired = true }"))

        val phoneDartRoot = File(root, "dsh-go/app/lib")
        val dartFiles = mutableListOf<File>()
        fun walk(dir: File) {
            dir.listFiles()?.forEach { f -> if (f.isDirectory) walk(f) else if (f.name.endsWith(".dart")) dartFiles.add(f) }
        }
        walk(phoneDartRoot)
        val productionDart = dartFiles.joinToString("\n") { it.readText(Charsets.UTF_8) }
        assertFalse("no production Dart phoneSelect caller", productionDart.contains("'phoneSelect'") || productionDart.contains("\"phoneSelect\""))
        assertFalse("no production Dart phoneAllow caller", productionDart.contains("'phoneAllow'") || productionDart.contains("\"phoneAllow\""))
        val phoneUi = source("dsh-go/app/lib/bunny/bunny_phone.dart")
        assertTrue(phoneUi.contains("blockedTile"))
        assertTrue(phoneUi.contains("phoneBlock"))
        assertFalse(phoneUi.contains("Allowed app"))
        assertFalse(phoneUi.contains("allowedApps"))
    }
    @Test
    fun skyFenceHandoffActivationAndStaleCommands() {
        val fence = SkyFence("s")
        assertTrue(fence.render("s", "r1", 0))
        assertEquals("stopped", fence.handoff("s", "r1", 0, "r2", "cmd"))
        assertTrue(fence.pending())
        assertFalse(fence.activate("wrong"))
        assertTrue(fence.activate("cmd"))
        assertFalse(fence.activate("cmd"))
        assertTrue(fence.render("s", "r2", 1))
        fence.invalidatePage()
        assertEquals("stale", fence.handoff("s", "r1", 0, "r2", "cmd"))
        assertEquals("stale", fence.handoff("s", "r1", 0, "r3", ""))
        val busy = SkyFence("s2")
        assertTrue(busy.render("s2", "a", 0))
        assertTrue(busy.begin())
        assertEquals("unknown", busy.handoff("s2", "a", 0, "b", "c"))
        assertFalse(busy.activate("c"))
        assertFalse(busy.executing())
        busy.end()
    }

    @Test
    fun sessionRestrictedRetiresPageAndNotifies() {
        val appA = app("allowedA")
        val access = SkydivePolicy {}
        val session = allocateSession("session-restricted", access = access)
        assertTrue(access.switch(appA, 10, true))
        val page = requireNotNull(access.current)
        var revoked: SkyAccess? = null
        session.onRevoked = { revoked = it }
        session.restricted(SkyAccess.BLOCKED)
        var sent = 0
        assertFalse("restricted page must not enqueue", page.enqueue { sent++; true })
        assertEquals(0, sent)
        assertEquals(SkyAccess.BLOCKED, session.accessState)
        assertEquals(SkyAccess.BLOCKED, revoked)
        session.restricted(SkyAccess.AVAILABLE)
        assertEquals(SkyAccess.BLOCKED, session.accessState)
        assertTrue(access.switch(null, -1, false))
        assertNull(access.current)
        assertFalse(access.accepts(page, appA, 10))
    }
}
