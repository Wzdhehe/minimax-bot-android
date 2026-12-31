// SPDX-License-Identifier: AGPL-3.0-only
// V18 models & execution handoff JVM contract tests.
// Compiles real SkydiveBridge.kt, SkyState.kt, PhoneFlow.kt and PhoneSafety.kt.
// Android/Flutter and SkyWindow UI boundaries are minimal test stubs (clearly marked).
package io.github.ccch1mneyyy.dsh_app.bot

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.SystemClock
import android.text.InputType
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import org.json.JSONArray
import org.json.JSONObject

private var passed = 0
private val failures = mutableListOf<String>()

private fun expect(condition: Boolean, message: String) {
    if (!condition) throw AssertionError(message)
}

private fun test(name: String, block: () -> Unit) {
    try {
        block()
        passed++
        println("PASS  $name")
    } catch (t: Throwable) {
        failures += name
        println("FAIL  $name: ${t::class.simpleName}: ${t.message}")
    }
}

private fun expectPhoneError(reason: String, block: () -> Unit) {
    try {
        block()
    } catch (e: PhoneStop) {
        expect(e.reason == reason, "expected PhoneStop($reason), got ${e.reason}")
        return
    }
    throw AssertionError("expected PhoneStop($reason), but no PhoneStop was thrown")
}

private class FakeVoice : SkyVoice {
    val started = mutableListOf<SkyStamp>()
    val finished = mutableListOf<String>()
    val cancelled = mutableListOf<String>()
    var disposed = false
    override fun prepare(activity: Activity, reply: (Boolean) -> Unit) = reply(true)
    override fun start(id: SkyStamp) { started += id }
    override fun finish(id: String) { finished += id }
    override fun cancel(id: String) { cancelled += id }
    override fun dispose() { disposed = true }
}

private class FakeSurface : PhoneSurface {
    val calls = mutableListOf<String>()
    var closed = false
    var labels = listOf("OK", "Cancel")
    override fun begin(app: String, check: () -> Unit): List<String> {
        calls += "begin:$app"
        check()
        return labels
    }
    override fun beginForeground(app: String, check: () -> Unit): List<String> {
        calls += "beginForeground:$app"
        check()
        return labels
    }
    override fun inspect(app: String, check: () -> Unit): List<String> {
        calls += "inspect:$app"
        check()
        return labels
    }
    override fun step(app: String, step: PhoneStep, check: () -> Unit): List<String> {
        calls += "step:$app:${step.op}:${step.target}"
        check()
        return labels
    }
    override fun close() {
        closed = true
        calls += "close"
    }
}

private fun phonePlan(
    app: String = "com.demo",
    mode: String = "apply",
    steps: JSONArray = JSONArray()
        .put(JSONObject().put("op", "tap").put("target", "OK"))
        .put(JSONObject().put("op", "expect").put("target", "OK")),
    goal: String? = null,
    vision: String? = null,
): JSONObject {
    val plan = JSONObject().put("app", app).put("mode", mode).put("steps", steps)
    if (goal != null) plan.put("goal", goal)
    if (vision != null) plan.put("vision", vision)
    return plan
}

private fun startRequest(plan: JSONObject, approval: String): JSONObject =
    JSONObject().put("phone", "start").put("approval", approval).put("plan", plan)

private class ResultCapture : MethodChannel.Result {
    var value: Any? = null
    var errorCode: String? = null
    var errorMessage: String? = null
    var notImplemented = false
    override fun success(result: Any?) { value = result }
    override fun error(code: String, message: String?, details: Any?) {
        errorCode = code
        errorMessage = message
    }
    override fun notImplemented() { notImplemented = true }
}

private data class Ready(val sid: String, val targetId: String, val pageId: String)

private class BridgeHarness {
    private val bus = object : BinaryMessenger {}
    private val activity = Activity()
    val service = BunnyPhoneService()
    val channel: MethodChannel
        get() = MethodChannel.instances["bunny/skydive"]
            ?: throw AssertionError("method channel not registered")

    init {
        BunnyPhoneHost.reset()
        SkyWindow.reset()
        MethodChannel.events.clear()
        SystemClock.elapsed = 0L
        service.rootInActiveWindow = RootWindow(11, "com.demo")
        service.safeResume = true
        service.permissionGranted = true
        service.keyguard.isKeyguardLocked = false
        service.userManager.userProfiles = listOf(Any())
        BunnyPhoneHost.service = service
        BunnyPhoneHost.targetPkg = "com.demo"
        BunnyPhoneHost.busyFlag = false
        BunnyPhoneHost.inScopeFlag = true
        SkydiveBridge.attach(activity)
        SkydiveBridge.register(bus)
    }

    fun call(method: String, args: Map<String, Any?>): ResultCapture {
        val result = ResultCapture()
        val handler = channel.handler ?: throw AssertionError("no method handler")
        handler.invoke(MethodCall(method, args), result)
        return result
    }

    fun events(): List<MethodChannel.RecordedEvent> = MethodChannel.events.toList()

    fun renderArgs(
        sid: String,
        run: String,
        revision: Long,
        seq: Int,
        approval: Map<String, Any?>?,
    ): Map<String, Any?> = mapOf(
        "sessionId" to sid,
        "runId" to run,
        "revision" to revision,
        "seq" to seq,
        "models" to emptyList<Any>(),
        "selection" to null,
        "modelLabel" to "",
        "listening" to false,
        "draft" to null,
        "phase" to "ready",
        "activity" to "fixture",
        "caption" to null,
        "approval" to approval,
        "issue" to null,
        "completed" to 0,
        "unknown" to null,
    )

    fun openReady(): Ready {
        val open = call("open", mapOf("sessionId" to "sess-fixture"))
        expect(open.errorCode == null, "open failed: ${open.errorCode} ${open.errorMessage}")
        val sid = (open.value as Map<*, *>)["sessionId"] as String
        expect(sid == "sess-fixture", "sessionId mismatch: $sid")
        SkydiveBridge.foreground("com.demo")
        val render = call("render", renderArgs(sid, "run-1", 1L, 1, null))
        expect(render.value == true, "initial render rejected: ${render.errorCode}")
        val proof = call(
            "target",
            mapOf("sessionId" to sid, "runId" to "run-1", "revision" to 1L),
        )
        val map = proof.value as Map<*, *>
        expect(map["ready"] == true, "target proof not ready: $map")
        expect(map["app"] == "com.demo", "target proof app mismatch: $map")
        return Ready(sid, map["targetId"] as String, map["pageId"] as String)
    }

    fun dispose() {
        runCatching { SkydiveBridge.unregister(bus) }
        SkyWindow.reset()
        MethodChannel.events.clear()
    }
}

private const val QUESTION =
    "Phone Use · com.demo · apply\n" +
        "1. 点击「OK」\n" +
        "本次将打开应用并向当前会话模型提供可见文字。只允许这一次？"

private fun offer(
    rid: Ready,
    commandId: String = "cmd-1",
    requestId: String = "perm_sky-fixture1234",
    nextRunId: String = "run-2",
    read: Boolean = false,
    op: String = "phone_flow",
): Map<String, Any?> = mapOf(
    "commandId" to commandId,
    "question" to QUESTION,
    "requestId" to requestId,
    "nextRunId" to nextRunId,
    "op" to op,
    "read" to read,
    "pageId" to rid.pageId,
    "targetId" to rid.targetId,
)

private fun handoffArgs(
    rid: Ready,
    commandId: String = "cmd-1",
    runId: String = "run-1",
    revision: Long = 1L,
    nextRunId: String = "run-2",
    targetId: String? = rid.targetId,
    app: String = "com.demo",
    pageId: String? = rid.pageId,
    sessionId: String? = rid.sid,
): Map<String, Any?> = mapOf(
    "sessionId" to sessionId,
    "runId" to runId,
    "revision" to revision,
    "commandId" to commandId,
    "nextRunId" to nextRunId,
    "targetId" to targetId,
    "app" to app,
    "pageId" to pageId,
)

private fun grantArgs(
    rid: Ready,
    commandId: String = "cmd-1",
    requestId: String = "perm_sky-fixture1234",
    question: String = QUESTION,
    runId: String = "run-1",
    revision: Long = 1L,
    overlaySession: String? = rid.sid,
    targetId: String? = rid.targetId,
    app: String = "com.demo",
    pageId: String? = rid.pageId,
): Map<String, Any?> = mapOf(
    "sessionId" to rid.sid,
    "runId" to runId,
    "revision" to revision,
    "overlaySession" to overlaySession,
    "commandId" to commandId,
    "targetId" to targetId,
    "app" to app,
    "pageId" to pageId,
    "id" to requestId,
    "question" to question,
)

fun main() {
    test("SKYFENCE-01 monotonic render, handoff idempotency, activation and retired runs") {
        val fence = SkyFence("s")
        expect(!fence.render("other", "run-1", 1), "wrong session accepted")
        expect(fence.render("s", "run-1", 1), "initial render rejected")
        expect(!fence.render("s", "run-1", 0), "lower revision accepted")
        expect(!fence.render("s", "run-2", 2), "unexpected new run accepted")
        expect(fence.render("s", "run-1", 2), "revision bump rejected")
        expect(!fence.render("s", "run-1", 1), "lower revision accepted after bump")
        expect(fence.handoff("s", "run-1", 2, "run-2", "cmd") == "stopped", "handoff not stopped")
        expect(fence.pending(), "awaiting grant not pending")
        expect(fence.handoff("s", "run-1", 2, "run-2", "cmd") == "stopped", "idempotent handoff failed")
        expect(fence.handoff("s", "run-1", 2, "run-3", "cmd") == "stale", "changed nextRunId not stale")
        expect(!fence.render("s", "run-1", 2), "retired run render accepted")
        expect(fence.pending(), "old render cleared pending grant")
        expect(!fence.activate("other"), "wrong command activated")
        expect(fence.activate("cmd"), "matching command did not activate")
        expect(!fence.activate("cmd"), "grant activated twice")
        expect(!fence.pending(), "pending remained after activation")
        expect(fence.render("s", "run-2", 3), "next run render rejected")
        expect(!fence.render("s", "run-1", 4), "retired run render accepted after next")
    }

    test("SKYFENCE-02 busy handoff returns unknown, blocks activation and fences resume") {
        val fence = SkyFence("s")
        expect(fence.render("s", "run-1", 1), "render failed")
        expect(fence.begin(), "begin failed")
        expect(fence.handoff("s", "run-1", 1, "run-2", "cmd") == "unknown", "busy handoff not unknown")
        expect(fence.pending(), "unknown handoff did not keep pending")
        expect(!fence.activate("cmd"), "busy unknown activated grant")
        expect(!fence.resume(), "unknown handoff resumed while next pending")
        expect(!fence.begin(), "new action began while paused")
        fence.end()
        expect(!fence.resume(), "resume succeeded with next pending")
        expect(fence.handoff("s", "run-1", 1, "run-2", "cmd") == "unknown", "idempotency changed status")
    }

    test("SKYFENCE-03 out-of-order next-run render before grant clears pending (observation)") {
        val fence = SkyFence("s")
        expect(fence.render("s", "run-1", 1), "render failed")
        expect(fence.handoff("s", "run-1", 1, "run-2", "cmd") == "stopped", "handoff failed")
        expect(fence.render("s", "run-2", 2), "next run render accepted") // documented current behavior
        expect(!fence.pending(), "pending should clear when next run rendered")
        expect(!fence.activate("cmd"), "late grant must fail after new run render")
        println("OBSERVE SKYFENCE-03: render(run-2, rev=2) accepted before grant; pending cleared; late activate=false")
    }

    test("SKYINPUT-01 voice lifecycle ordering, cancel and late-event rejection") {
        val voice = FakeVoice()
        val emitted = mutableListOf<Triple<String, SkyStamp, String>>()
        val input = SkyInput(voice) { type, stamp, value -> emitted += Triple(type, stamp, value) }
        val stamp = SkyStamp("s", "r", 1, "p1", "com.demo", 10001)
        expect(!input.begin(stamp, true), "begin without voice mode accepted")
        input.toggle()
        expect(input.begin(stamp, true), "begin failed in voice mode")
        expect(emitted.map { it.first } == listOf("pressStarted"), "pressStarted missing")
        expect(voice.started.size == 1, "voice not started")
        expect(input.receive(stamp, "recordingStarted", ""), "recordingStarted rejected")
        expect(!input.receive(stamp, "recordingStarted", ""), "duplicate recordingStarted accepted")
        input.up(false)
        expect(
            emitted.map { it.first } == listOf("pressStarted", "recordingStarted", "pressReleased"),
            "pressReleased missing: ${emitted.map { it.first }}",
        )
        expect(voice.finished == listOf("p1"), "voice finish mismatch")
        expect(input.receive(stamp, "recognizing", ""), "recognizing rejected")
        expect(input.receive(stamp, "transcript", "合成转写"), "transcript rejected")
        expect(input.active == null, "active not cleared after transcript")
        expect(!input.receive(stamp, "transcript", "重复"), "late transcript accepted")
        // A second press cancelled before release must reject its late callbacks.
        val stamp2 = stamp.copy(press = "p2")
        expect(input.begin(stamp2, true), "second begin failed")
        input.abort()
        expect(voice.cancelled == listOf("p2"), "voice cancel mismatch")
        expect(!input.receive(stamp2, "transcript", "迟到"), "late transcript after cancel accepted")
        expect(input.active == null, "active not cleared after abort")
        input.dispose()
        expect(voice.disposed, "voice not disposed")
        expect(!input.begin(stamp, true), "begin after dispose accepted")
    }

    test("SKY-CAPTIONS-01 monotonic sequence, final reply and stale reply retirement") {
        val captions = SkyCaptions()
        expect(captions.accept("r1", 0, false), "initial caption rejected")
        expect(!captions.accept("r1", 0, false), "duplicate seq accepted")
        expect(captions.accept("r1", 1, true), "final seq rejected")
        expect(!captions.accept("r1", 2, false), "post-final seq accepted")
        expect(captions.accept("r2", 0, false), "new reply rejected")
        expect(!captions.accept("r1", 3, false), "retired reply accepted")
        expect(!captions.accept("", 0, false), "blank reply accepted")
        expect(!captions.accept("r2", -1, false), "negative seq accepted")
    }

    test("PHONE-GATE-01 approval binding, single use, revoke, expiry, foreground-only and step order") {
        var now = 0L
        val gate = PhoneGate({ now })
        val plan = phonePlan()
        val question = PhonePlan(plan).question
        val req = "perm_fixture1234"

        expectPhoneError("invalid_phone_plan") { gate.approve("bad", question, "com.demo") }
        expectPhoneError("invalid_phone_plan") { gate.approve(req, "Other", "com.demo") }
        gate.approve(req, question, "com.demo")
        expect(gate.busy(), "approval did not mark busy")
        expectPhoneError("phone_busy") { gate.approve("perm_other1234", question, "com.demo") }
        expect(!gate.revoke(req, "wrong question"), "revoked with wrong question")
        expect(gate.revoke(req, question), "valid revoke failed")
        expect(!gate.busy(), "revoke did not clear busy")

        gate.approve(req, question, "com.demo")
        val surface = FakeSurface()
        val wrong = gate.handle(
            startRequest(plan, "perm_wrong1234"),
            { "com.demo" },
            { surface },
            { false },
        )
        expect(!wrong.getBoolean("ok"), "start with wrong approval succeeded")
        expect(wrong.optString("error") == "approval_required", "wrong approval error=${wrong.optString("error")}")
        expect(surface.calls.isEmpty(), "surface touched before valid start")
        val started = gate.handle(startRequest(plan, req), { "com.demo" }, { surface }, { false })
        expect(started.getBoolean("ok"), "valid start failed: $started")
        val session = started.getString("session")
        expect(surface.calls == listOf("begin:com.demo"), "surface calls=${surface.calls}")
        expect(gate.busy(), "active session not busy")
        expectPhoneError("phone_busy") { gate.approve("perm_second1234", question, "com.demo") }

        val step1 = gate.handle(
            JSONObject().put("phone", "step").put("session", session).put("index", 1),
            { "com.demo" }, { surface }, { false },
        )
        expect(step1.getBoolean("ok"), "step 1 failed: $step1")
        val step2 = gate.handle(
            JSONObject().put("phone", "step").put("session", session).put("index", 2),
            { "com.demo" }, { surface }, { false },
        )
        expect(step2.getBoolean("ok"), "step 2 failed: $step2")
        val ended = gate.handle(
            JSONObject().put("phone", "end").put("session", session),
            { "com.demo" }, { surface }, { false },
        )
        expect(ended.getBoolean("ok"), "end failed: $ended")
        expect(surface.closed, "surface not closed on end")
        expect(!gate.busy(), "busy remained after end")
        val again = gate.handle(
            JSONObject().put("phone", "end").put("session", session),
            { "com.demo" }, { surface }, { false },
        )
        expect(again.optString("error") == "phone_stopped", "ended session still accepted")

        // Out-of-order step is rejected and stops the whole batch fail-closed.
        val orderGate = PhoneGate({ now })
        val orderSurface = FakeSurface()
        orderGate.approve(req, question, "com.demo")
        val orderStart = orderGate.handle(startRequest(plan, req), { "com.demo" }, { orderSurface }, { false })
        expect(orderStart.getBoolean("ok"), "order fixture start failed: $orderStart")
        val orderSession = orderStart.getString("session")
        val wrongStep = orderGate.handle(
            JSONObject().put("phone", "step").put("session", orderSession).put("index", 2),
            { "com.demo" }, { orderSurface }, { false },
        )
        expect(wrongStep.optString("error") == "wrong_step", "out-of-order step accepted: $wrongStep")
        expect(orderSurface.closed, "out-of-order step did not close surface")
        expect(!orderGate.busy(), "out-of-order step left batch busy")

        // perm_sky- uses foreground-only beginForeground and never the old app launch path.
        val skySurface = FakeSurface()
        val skyGate = PhoneGate({ now })
        val skyReq = "perm_sky-fixture1234"
        skyGate.approve(skyReq, question, "com.demo")
        val skyStart = skyGate.handle(startRequest(plan, skyReq), { "com.demo" }, { skySurface }, { false })
        expect(skyStart.getBoolean("ok"), "perm_sky start failed: $skyStart")
        expect(skySurface.calls == listOf("beginForeground:com.demo"), "sky surface calls=${skySurface.calls}")

        // Expiry: grant expires at 30s, duplicate request id stays seen until 120s.
        var later = 0L
        val expGate = PhoneGate({ later })
        expGate.approve(req, question, "com.demo")
        later = 30_001L
        val expired = expGate.handle(startRequest(plan, req), { "com.demo" }, { FakeSurface() }, { false })
        expect(expired.optString("error") == "approval_required", "expired grant accepted: $expired")
        expect(!expGate.busy(), "expired grant still busy")
        later = 120_001L
        expGate.approve(req, question, "com.demo")
        val reapproved = expGate.handle(startRequest(plan, req), { "com.demo" }, { FakeSurface() }, { false })
        expect(reapproved.getBoolean("ok"), "reapproved after seen expiry failed: $reapproved")

        // Plan changed consumes the pending grant and does not touch the surface.
        val planGate = PhoneGate({ now })
        planGate.approve(req, question, "com.demo")
        val changedSurface = FakeSurface()
        val changed = planGate.handle(
            startRequest(phonePlan(app = "com.other"), req),
            { "com.demo" }, { changedSurface }, { false },
        )
        expect(changed.optString("error") == "plan_changed", "changed plan error=${changed.optString("error")}")
        expect(changedSurface.calls.isEmpty(), "surface touched after plan_changed")
        expect(!planGate.busy(), "grant survived plan_changed")

        // Cancellation callback fails before begin and closes no unknown session.
        val cancelGate = PhoneGate({ now })
        cancelGate.approve(req, question, "com.demo")
        val cancelSurface = FakeSurface()
        val cancelled = cancelGate.handle(
            startRequest(plan, req), { "com.demo" }, { cancelSurface }, { true },
        )
        expect(cancelled.optString("error") == "phone_stopped", "cancel check error=${cancelled.optString("error")}")
        expect(cancelSurface.calls == listOf("close"), "cancelled start calls=${cancelSurface.calls}")
        expect(cancelSurface.closed, "cancelled start did not close surface")
        expect(!cancelGate.busy(), "cancelled start left busy")
    }

    test("PHONE-SAFETY-01 restricted apps/inputs and plan validation") {
        expect(PhoneSafety.allowed("com.demo", "Demo", "Demo"), "safe app rejected")
        expect(!PhoneSafety.allowed("com.icbc", "ICBC", "ICBC"), "restricted id allowed")
        expect(!PhoneSafety.allowed("com.demo", "登录", "Demo"), "protected label allowed")
        expect(!PhoneSafety.allowed("com.example.settings", "Settings", "Settings"), "settings package allowed")
        expect(PhoneSafety.protectedInput(true, 0), "password flag not protected")
        expect(PhoneSafety.protectedInput(false, InputType.TYPE_CLASS_PHONE), "phone input not protected")
        expect(
            PhoneSafety.protectedInput(false, InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD),
            "password variation not protected",
        )
        expect(
            PhoneSafety.protectedInput(false, InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS),
            "email variation not protected",
        )
        expect(!PhoneSafety.protectedInput(false, InputType.TYPE_CLASS_TEXT), "plain text rejected")
        expect(PhoneSafety.sensitiveValue("1234"), "digits not sensitive")
        expect(PhoneSafety.sensitiveValue("user@example.com"), "email not sensitive")
        expect(PhoneSafety.sensitiveValue("token = synthetic"), "token marker not sensitive")
        expect(!PhoneSafety.sensitiveValue("OK"), "plain label sensitive")

        expectPhoneError("protected_screen") {
            PhonePlan(phonePlan(steps = JSONArray().put(JSONObject().put("op", "tap").put("target", "登录"))))
        }
        expectPhoneError("protected_action") {
            PhonePlan(
                phonePlan(
                    steps = JSONArray().put(
                        JSONObject().put("op", "input").put("target", "Search").put("value", "1234"),
                    ),
                ),
            )
        }
        expectPhoneError("invalid_phone_plan") {
            PhonePlan(
                phonePlan(
                    mode = "task",
                    goal = "合成目标",
                    steps = JSONArray().put(
                        JSONObject().put("op", "input").put("target", "Search").put("value", "hello"),
                    ),
                ),
            )
        }
        expect(
            PhonePlan(
                phonePlan(
                    mode = "watch",
                    steps = JSONArray().put(JSONObject().put("op", "wait").put("target", "OK")),
                ),
            ).mode == "watch",
            "watch plan with wait rejected",
        )
        expectPhoneError("invalid_phone_plan") {
            PhonePlan(
                phonePlan(
                    mode = "watch",
                    steps = JSONArray().put(JSONObject().put("op", "tap").put("target", "OK")),
                ),
            )
        }
    }

    test("BRIDGE-01 real SkydiveBridge open/target/approve/handoff/checkGrant/new-run handshake") {
        val h = BridgeHarness()
        try {
            val rid = h.openReady()
            val offer = offer(rid)
            val rendered = h.call("render", h.renderArgs(rid.sid, "run-1", 1L, 2, offer))
            expect(rendered.value == true, "offer render rejected")
            val window = SkyWindow.last ?: throw AssertionError("SkyWindow not mounted")
            window.approve("cmd-1")
            val approveEvents = h.events().filter { it.method == "event" }
            expect(approveEvents.size == 1, "expected one approve event, got ${approveEvents.size}")
            val first = approveEvents.single().arguments as Map<*, *>
            expect(first["type"] == "approve", "event type=${first["type"]}")
            expect(first["commandId"] == "cmd-1", "event commandId=${first["commandId"]}")
            expect(first["sessionId"] == rid.sid, "event session mismatch")
            expect(first["runId"] == "run-1", "event run mismatch")
            expect((first["revision"] as Number).toLong() == 1L, "event revision mismatch")
            window.approve("cmd-1")
            expect(h.events().count { it.method == "event" } == 1, "duplicate approve emitted twice")
            window.deny("cmd-1")
            expect(h.events().count { it.method == "event" } == 1, "deny after approve emitted")

            val handoff = h.call("handoff", handoffArgs(rid))
            expect(handoff.errorCode == null, "handoff error: ${handoff.errorCode}")
            val hmap = handoff.value as Map<*, *>
            expect(hmap["commandId"] == "cmd-1", "handoff commandId=${hmap["commandId"]}")
            expect(hmap["status"] == "stopped", "handoff status=${hmap["status"]}")
            val grant = grantArgs(rid)
            SkydiveBridge.checkGrant(grant)
            expectPhoneError("phone_busy") { SkydiveBridge.checkGrant(grant) }
            expect(h.call("handoff", handoffArgs(rid)).value == hmap, "handoff not idempotent")

            val nextRender = h.call("render", h.renderArgs(rid.sid, "run-2", 2L, 3, null))
            expect(nextRender.value == true, "next-run render rejected")
            val proof = h.call("target", mapOf("sessionId" to rid.sid, "runId" to "run-2", "revision" to 2L))
            val pmap = proof.value as Map<*, *>
            expect(pmap["ready"] == true, "next-run proof not ready: $pmap")
            expect(pmap["targetId"] == rid.targetId, "targetId changed across new run")
            var acted = false
            expect(SkydiveBridge.execute("com.demo") { acted = true; true }, "execute rejected on valid target")
            expect(acted, "execute did not call action")

            val close = h.call("close", mapOf("sessionId" to rid.sid))
            expect(close.value == true, "close failed")
            expect(!SkydiveBridge.opened, "bridge still opened")
            expect(window.closed, "stub window not closed")
            expect(h.events().any { e ->
                e.method == "event" && (e.arguments as? Map<*, *>)?.get("type") == "close"
            }, "close event missing")
        } finally {
            h.dispose()
        }
    }

    test("BRIDGE-02 handoff/grant field mismatch matrix and read-only grant path") {
        val h = BridgeHarness()
        try {
            val rid = h.openReady()
            expect(h.call("render", h.renderArgs(rid.sid, "run-1", 1L, 2, offer(rid))).value == true, "offer render failed")
            SkyWindow.last!!.approve("cmd-1")
            val badHandoffs = listOf(
                "session" to handoffArgs(rid, sessionId = "other"),
                "run" to handoffArgs(rid, runId = "run-x"),
                "revision" to handoffArgs(rid, revision = 9L),
                "command" to handoffArgs(rid, commandId = "cmd-x"),
                "nextRun" to handoffArgs(rid, nextRunId = "run-x"),
                "target" to handoffArgs(rid, targetId = "other-target"),
                "app" to handoffArgs(rid, app = "com.other"),
                "page" to handoffArgs(rid, pageId = "other-page"),
            )
            for ((label, args) in badHandoffs) {
                val r = h.call("handoff", args)
                val status = (r.value as? Map<*, *>)?.get("status")
                expect(r.errorCode == null && status == "stale", "bad handoff $label accepted: $r.value")
            }
            // Still not consumed by stale attempts: the correct handoff must still work.
            val good = h.call("handoff", handoffArgs(rid))
            expect((good.value as Map<*, *>)["status"] == "stopped", "valid handoff after stale attempts failed")
            val badGrants = listOf(
                "overlaySession" to grantArgs(rid, overlaySession = "other"),
                "run" to grantArgs(rid, runId = "run-x"),
                "revision" to grantArgs(rid, revision = 9L),
                "command" to grantArgs(rid, commandId = "cmd-x"),
                "request" to grantArgs(rid, requestId = "perm_sky-other1234"),
                "question" to grantArgs(rid, question = QUESTION + " "),
                "target" to grantArgs(rid, targetId = "other-target"),
                "app" to grantArgs(rid, app = "com.other"),
                "page" to grantArgs(rid, pageId = "other-page"),
            )
            for ((label, args) in badGrants) {
                expectPhoneError("phone_busy") { SkydiveBridge.checkGrant(args) }
            }
            SkydiveBridge.checkGrant(grantArgs(rid))
            expect(h.call("close", mapOf("sessionId" to rid.sid)).value == true, "close failed")
        } finally {
            h.dispose()
        }

        val read = BridgeHarness()
        try {
            val rid = read.openReady()
            val readOffer = offer(rid, read = true, nextRunId = "run-1")
            expect(read.call("render", read.renderArgs(rid.sid, "run-1", 1L, 2, readOffer)).value == true, "read offer render failed")
            SkyWindow.last!!.approve("cmd-1")
            val grant = grantArgs(rid)
            SkydiveBridge.checkGrant(grant)
            expect(read.call("close", mapOf("sessionId" to rid.sid)).value == true, "read close failed")
        } finally {
            read.dispose()
        }
    }

    test("BRIDGE-03 open rejects locked/multi-profile/busy; used session id cannot be reused") {
        val h = BridgeHarness()
        try {
            h.service.keyguard.isKeyguardLocked = true
            var r = h.call("open", mapOf("sessionId" to "sess-locked"))
            expect(r.errorCode == "skydive_unavailable" && !SkydiveBridge.opened, "locked open accepted")
            h.service.keyguard.isKeyguardLocked = false
            h.service.userManager.userProfiles = listOf(Any(), Any())
            r = h.call("open", mapOf("sessionId" to "sess-profiles"))
            expect(r.errorCode == "skydive_unavailable" && !SkydiveBridge.opened, "multi-profile open accepted")
            h.service.userManager.userProfiles = listOf(Any())
            BunnyPhoneHost.busyFlag = true
            r = h.call("open", mapOf("sessionId" to "sess-busy"))
            expect(r.errorCode == "skydive_unavailable" && !SkydiveBridge.opened, "busy open accepted")
            BunnyPhoneHost.busyFlag = false

            val opened = h.call("open", mapOf("sessionId" to "sess-once"))
            expect(opened.errorCode == null && SkydiveBridge.opened, "valid open failed")
            val close = h.call("close", mapOf("sessionId" to "sess-once"))
            expect(close.value == true && !SkydiveBridge.opened, "close failed")
            val reused = h.call("open", mapOf("sessionId" to "sess-once"))
            expect(reused.errorCode == "skydive_unavailable" && !SkydiveBridge.opened, "reused session id accepted")
            val again = h.call("open", mapOf("sessionId" to "sess-next"))
            expect(again.errorCode == null && SkydiveBridge.opened, "new session id rejected")
            expect(h.call("close", mapOf("sessionId" to "sess-next")).value == true, "final close failed")
        } finally {
            h.dispose()
        }
    }

    test("BRIDGE-04 halt pause immediately blocks execute, resume requires valid target, no-session legacy check") {
        val h = BridgeHarness()
        try {
            val rid = h.openReady()
            val controlOffer = offer(rid, nextRunId = "run-1", op = "pause")
            expect(h.call("render", h.renderArgs(rid.sid, "run-1", 1L, 2, controlOffer)).value == true, "control offer render failed")
            val stale = h.call(
                "halt",
                mapOf("sessionId" to rid.sid, "runId" to "run-1", "revision" to 1L, "commandId" to "other", "op" to "pause"),
            )
            expect((stale.value as Map<*, *>)["status"] == "stale", "wrong halt command accepted")
            val halted = h.call(
                "halt",
                mapOf("sessionId" to rid.sid, "runId" to "run-1", "revision" to 1L, "commandId" to "cmd-1", "op" to "pause"),
            )
            expect((halted.value as Map<*, *>)["status"] == "stopped", "halt status=${halted.value}")
            expectPhoneError("phone_stopped") { SkydiveBridge.execute("com.demo") { true } }
            SkyWindow.last!!.resume()
            expect(h.events().any { e ->
                e.method == "event" && (e.arguments as? Map<*, *>)?.get("type") == "resume"
            }, "resume event missing")
            var ran = false
            expect(SkydiveBridge.execute("com.demo") { ran = true; true } && ran, "execute after resume failed")

            // No current session: skydive grant must fail, legacy approval without overlaySession stays no-op.
            expect(h.call("close", mapOf("sessionId" to rid.sid)).value == true, "close failed")
            expectPhoneError("phone_stopped") {
                SkydiveBridge.checkGrant(mapOf("overlaySession" to rid.sid))
            }
            SkydiveBridge.checkGrant(mapOf("id" to "perm_legacy1234"))
        } finally {
            h.dispose()
        }
    }

    test("FINDING-01 execute/allowed fail to revalidate keyguard, root package and selected target") {
        val h = BridgeHarness()
        try {
            val rid = h.openReady()
            val proofArgs = mapOf("sessionId" to rid.sid, "runId" to "run-1", "revision" to 1L)
            expect((h.call("target", proofArgs).value as Map<*, *>)["ready"] == true, "baseline proof not ready")

            h.service.keyguard.isKeyguardLocked = true
            val proofLocked = h.call("target", proofArgs).value as Map<*, *>
            expect(proofLocked["ready"] == false, "proof accepted locked screen")
            var ranLocked = false
            val lockedResult = runCatching { SkydiveBridge.execute("com.demo") { ranLocked = true; true } }
            val allowedLocked = SkydiveBridge.allowed("com.demo")
            h.service.keyguard.isKeyguardLocked = false

            h.service.rootInActiveWindow = RootWindow(12, "com.other")
            val proofRoot = h.call("target", proofArgs).value as Map<*, *>
            expect(proofRoot["ready"] == false, "proof accepted changed root")
            var ranRoot = false
            val rootResult = runCatching { SkydiveBridge.execute("com.demo") { ranRoot = true; true } }
            val allowedRoot = SkydiveBridge.allowed("com.demo")
            h.service.rootInActiveWindow = RootWindow(11, "com.demo")

            BunnyPhoneHost.targetPkg = "com.other"
            val proofTarget = h.call("target", proofArgs).value as Map<*, *>
            expect(proofTarget["ready"] == false, "proof accepted changed selected target")
            var ranTarget = false
            val targetResult = runCatching { SkydiveBridge.execute("com.demo") { ranTarget = true; true } }
            val allowedTarget = SkydiveBridge.allowed("com.demo")
            BunnyPhoneHost.targetPkg = "com.demo"

            val evidence =
                "locked execute=${lockedResult.getOrNull()}/ran=$ranLocked allowed=$allowedLocked; " +
                    "rootChanged execute=${rootResult.getOrNull()}/ran=$ranRoot allowed=$allowedRoot; " +
                    "targetChanged execute=${targetResult.getOrNull()}/ran=$ranTarget allowed=$allowedTarget"
            if (ranLocked || ranRoot || ranTarget || allowedLocked || allowedRoot || allowedTarget) {
                throw AssertionError(evidence)
            }
        } finally {
            h.dispose()
        }
    }

    println("SUMMARY passed=$passed failed=${failures.size}")
    if (failures.isNotEmpty()) {
        failures.forEach { println("FAILED_CASE $it") }
        kotlin.system.exitProcess(1)
    }
}
