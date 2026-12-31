// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import android.os.FakeRuntime
import io.flutter.plugin.common.MethodChannel
import io.github.ccch1mneyyy.dsh_app.bot.duplex.engine.Duplex
import io.github.ccch1mneyyy.dsh_app.bot.duplex.engine.DuplexService
import io.github.ccch1mneyyy.dsh_app.bot.duplex.engine.Events
import io.github.ccch1mneyyy.dsh_app.bot.duplex.engine.Frame
import io.github.ccch1mneyyy.dsh_app.bot.duplex.engine.OmniEngine
import io.github.ccch1mneyyy.dsh_app.bot.duplex.engine.Phase
import io.github.ccch1mneyyy.dsh_app.bot.duplex.engine.Stats
import io.github.ccch1mneyyy.dsh_app.bot.duplex.engine.WindowGrant
import org.json.JSONObject
import java.lang.reflect.Field
import java.lang.reflect.Method
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.system.exitProcess

private var passed = 0
private val failed = mutableListOf<String>()

private fun must(cond: Boolean, message: String) {
    if (!cond) throw AssertionError(message)
}

private fun same(actual: Any?, expected: Any?, message: String) {
    if (actual != expected) throw AssertionError(message + " :: expected=" + expected + " actual=" + actual)
}

private fun test(name: String, block: () -> Unit) {
    try {
        block()
        passed++
        println("PASS " + name)
    } catch (t: Throwable) {
        failed.add(name)
        println("FAIL " + name + " :: " + t)
        val trace = t.stackTrace.take(4).joinToString(" <- ") { it.methodName + ":" + it.lineNumber }
        println("     at " + trace)
    }
}

private fun fieldOf(obj: Any, name: String): Field {
    var c: Class<*>? = obj.javaClass
    while (c != null) {
        try {
            val f = c.getDeclaredField(name)
            f.isAccessible = true
            return f
        } catch (_: NoSuchFieldException) {}
        c = c.superclass
    }
    error("field not found: " + name)
}

private fun setField(obj: Any, name: String, value: Any?) = fieldOf(obj, name).set(obj, value)
private fun getField(obj: Any, name: String): Any? = fieldOf(obj, name).get(obj)

private fun methodOf(obj: Any, name: String, vararg params: Class<*>): Method {
    var c: Class<*>? = obj.javaClass
    while (c != null) {
        try {
            val m = c.getDeclaredMethod(name, *params)
            m.isAccessible = true
            return m
        } catch (_: NoSuchMethodException) {}
        c = c.superclass
    }
    error("method not found: " + name)
}

private fun linkInstance(): Any = DuplexLink::class.java.getDeclaredField("INSTANCE").apply { isAccessible = true }.get(null)

private var lastChannel: MethodChannel? = null

private fun resetWorld() {
    FakeRuntime.reset()
    BunnyPhoneHost.reset()
    SkyNavigation.policy = null
    SkydiveBridge.shutdown()
    DuplexService.reset()
    runCatching {
        val link = linkInstance()
        setField(link, "active", null)
        setField(link, "lease", null)
        setField(link, "window", "")
    }
    DuplexRuntime.create = null
}

private fun newChannel(): MethodChannel {
    val ch = MethodChannel()
    lastChannel = ch
    DuplexLink.attach(ch)
    return ch
}

private fun makeSession(
    id: String = "s1",
    app: String = "a.app",
    window: Int = 10,
    duplex: Boolean = false,
): SkydiveBridge.Session {
    val service = FakePhoneService()
    BunnyPhoneHost.service = service
    val s = SkydiveBridge.Session(id, if (duplex) Any() else null, service)
    s.foreground(app, window, true)
    SkydiveBridge.current = s
    SkydiveBridge.duplex = duplex
    return s
}

private fun pageId(s: SkydiveBridge.Session) = s.page.toString() + ":" + s.service.rootWindowId

private fun switchPayload(
    s: SkydiveBridge.Session,
    commandId: String,
    destination: String,
    nextRunId: String,
    remaining: Long = 20000L,
): MutableMap<String, Any?> = mutableMapOf(
    "sessionId" to s.id, "runId" to s.fence.run, "revision" to s.fence.revision,
    "targetId" to s.targetId, "app" to s.target, "pageId" to pageId(s),
    "commandId" to commandId, "destination" to destination,
    "nextRunId" to nextRunId, "remainingMs" to remaining,
)

private fun offer(s: SkydiveBridge.Session, commandId: String, destination: String, nextRunId: String) {
    s.offered = mapOf("destination" to destination, "nextRunId" to nextRunId, "commandId" to commandId)
    s.approved = commandId
}

private class ReplyBox : MethodChannel.Result {
    val answers = mutableListOf<Any?>()
    val errors = mutableListOf<String>()
    override fun success(result: Any?) { answers.add(result) }
    override fun error(code: String, message: String?, details: Any?) { errors.add(code) }
    override fun notImplemented() { errors.add("notImplemented") }
}

private fun dispatch(channel: MethodChannel, method: String, payload: Map<String, Any?>): ReplyBox {
    val box = ReplyBox()
    DuplexLink.dispatch(channel, mapOf("method" to method, "payload" to payload), box)
    return box
}

private fun answerMap(box: ReplyBox): Map<*, *> {
    same(box.answers.size, 1, "exactly one reply")
    return box.answers.single() as Map<*, *>
}

private class Once(private val complete: (Boolean) -> Unit) {
    var done = false
    fun run(ok: Boolean) {
        if (!done) {
            done = true
            complete(ok)
        }
    }
}

private class TestPolicy(private val s: SkydiveBridge.Session) : SkyAppPolicy {
    val allowed = mutableSetOf<String>()
    var launches = 0
    val launchedTo = mutableListOf<String>()
    var mode = "arrive"
    private var pendingDest: String? = null
    private var pendingOnce: Once? = null
    private var nextWindow = 40

    override fun session(id: String) = s.takeIf { it.id == id && !it.dead }
    override fun allowed(id: String, app: String) = !s.dead && app in allowed

    override fun switchApp(
        id: String, sourceId: String, destination: String, deadline: Long,
        current: () -> Boolean, complete: (Boolean) -> Unit,
    ) {
        launches++
        launchedTo.add(destination)
        when (mode) {
            "refuse" -> complete(false)
            "throw" -> throw IllegalStateException("synthetic-launch-error")
            "defer" -> {
                val once = Once(complete)
                pendingDest = destination
                pendingOnce = once
                s.arrival = { ok -> s.arrival = null; once.run(ok) }
            }
            else -> {
                if (s.targetId != sourceId || !current()) {
                    complete(false)
                    return
                }
                val once = Once(complete)
                s.arrival = { ok -> s.arrival = null; once.run(ok) }
                s.foreground(destination, ++nextWindow, destination in allowed)
                if (!once.done) once.run(false)
            }
        }
    }

    fun deliver(foreground: Boolean, ok: Boolean = true, pkg: String? = null) {
        val once = pendingOnce ?: error("no deferred switch")
        val dest = pendingDest ?: error("no pending destination")
        if (foreground) {
            s.foreground(pkg ?: dest, ++nextWindow, (pkg ?: dest) in allowed)
        }
        if (!once.done) once.run(ok)
    }
}

private class FakeConnection : Duplex {
    val results = mutableListOf<Pair<String, String>>()
    val externalCalls = mutableListOf<Pair<String, String>>()
    val muteCalls = mutableListOf<Boolean>()
    var closeCount = 0
    var connectCount = 0
    override fun connect() { connectCount++ }
    override fun result(callId: String, content: String): Boolean {
        results.add(callId to content)
        return true
    }
    override fun external(eventId: String, content: String): Boolean {
        externalCalls.add(eventId to content)
        return true
    }
    override fun mute(value: Boolean) { muteCalls.add(value) }
    override fun stats() = Stats(phase = Phase.NEW)
    override fun close() { closeCount++ }
}

private class PortFixture(
    val channel: MethodChannel,
    val session: SkydiveBridge.Session,
    val ticket: DuplexService.Ticket,
    val connection: FakeConnection,
    val phases: MutableList<DuplexPhase>,
    val reviews: MutableList<Map<*, *>>,
    val port: DuplexPort,
    val listener: Events,
)

private fun newPort(
    duplex: Boolean = true,
    app: String = "a.app",
    window: Int = 10,
): PortFixture {
    val s = makeSession(app = app, window = window, duplex = duplex)
    val ch = newChannel()
    val policy = TestPolicy(s)
    policy.allowed.addAll(listOf("a.app", "b.app"))
    SkyNavigation.policy = policy
    val ticket = DuplexService.Ticket()
    val link = linkInstance()
    setField(link, "lease", ticket)
    setField(link, "window", s.id)
    val phases = mutableListOf<DuplexPhase>()
    val reviews = mutableListOf<Map<*, *>>()
    val req = DuplexRequest(
        s.id, s.access, { "synthetic-key" },
        { !s.dead && s.valid() && !s.paused && s.service.safeForResume(s.target) },
        { null }, { false },
        { p -> phases.add(p) },
        { _, _, _, _ -> },
        { m -> reviews.add(m); true },
    )
    val port = DuplexRuntime.create!!(req)
    setField(port, "session", s.id)
    setField(port, "run", s.fence.run)
    val connection = FakeConnection()
    setField(port, "connection", connection)
    val listener = methodOf(port, "listener", Int::class.javaPrimitiveType!!).invoke(port, 0) as Events
    return PortFixture(ch, s, ticket, connection, phases, reviews, port, listener)
}

private fun testOrdinaryFirstLock() = test("ordinary: execution lock, approval and host gate") {
    resetWorld()
    val s = makeSession()
    val ch = newChannel()
    val policy = TestPolicy(s)
    policy.allowed.addAll(listOf("a.app", "b.app"))
    SkyNavigation.policy = policy
    val early = answerMap(dispatch(ch, "skyCapabilities", switchPayload(s, "c0", "b.app", "r2")))
    same(early["failed"], true, "capabilities before render must reject")
    must(s.fence.render(s.id, "run1", 0), "initial render")
    val cap = answerMap(dispatch(ch, "skyCapabilities", switchPayload(s, "c0", "b.app", "r2")))
    same(cap["navigation"], true, "navigation capability")
    val stale = answerMap(dispatch(ch, "skySwitch", switchPayload(s, "cmd1", "b.app", "r2")))
    same(stale["status"], "stale", "switch without approval is stale")
    val pl = switchPayload(s, "cmd1", "b.app", "r2")
    offer(s, "cmd1", "b.app", "wrong-next")
    val wrongNext = answerMap(dispatch(ch, "skySwitch", pl))
    same(wrongNext["status"], "stale", "nextRun mismatch is stale")
    offer(s, "cmd1", "b.app", "r2")
    BunnyPhoneHost.busyFlag = true
    val busy = answerMap(dispatch(ch, "skySwitch", pl))
    same(busy["status"], "stale", "busy host rejects before handoff")
    same(policy.launches, 0, "busy host does not launch")
    BunnyPhoneHost.busyFlag = false
    val ok = answerMap(dispatch(ch, "skySwitch", pl))
    same(ok["commandId"], "cmd1", "reply command id")
    same(ok["status"], "stopped", "reply stopped")
    same(policy.launches, 1, "single launch")
    same(s.target, "b.app", "target switched")
    val arrival = ok["arrival"] as Map<*, *>
    same(arrival["ready"], true, "arrival ready")
    same(arrival["app"], "b.app", "arrival app")
    must(arrival["targetId"] is String && arrival["targetId"] != null, "arrival target id")
    val again = answerMap(dispatch(ch, "skySwitch", pl))
    same(again["failed"], true, "replayed payload rejects")
    same(policy.launches, 1, "no duplicate launch")
}

private fun testSecondSwitchInFlight() = test("ordinary: second switch while first execution is in flight") {
    resetWorld()
    val s = makeSession()
    val ch = newChannel()
    val policy = TestPolicy(s)
    policy.allowed.addAll(listOf("a.app", "b.app", "c.app"))
    SkyNavigation.policy = policy
    policy.mode = "defer"
    must(s.fence.render(s.id, "run1", 0), "initial render")
    offer(s, "cmd1", "b.app", "r2")
    val pl1 = switchPayload(s, "cmd1", "b.app", "r2")
    val first = dispatch(ch, "skySwitch", pl1)
    same(first.answers.size, 0, "first reply waits for device result")
    same(policy.launches, 1, "first launch issued")
    // Same command again: cached handoff is not a second execution grant.
    val dup = answerMap(dispatch(ch, "skySwitch", pl1))
    same(dup["failed"], true, "duplicate in-flight command rejects")
    same(policy.launches, 1, "duplicate command does not launch")
    // A different command cannot reserve the executor before the next render.
    offer(s, "cmd2", "c.app", "r3")
    val pl2 = switchPayload(s, "cmd2", "c.app", "r3")
    val second = answerMap(dispatch(ch, "skySwitch", pl2))
    same(second["status"], "stale", "second command stale while next run pending")
    same(policy.launches, 1, "second command does not launch")
    policy.deliver(foreground = true, ok = true)
    val done = answerMap(first)
    same(done["commandId"], "cmd1", "first command reply")
    same(done["status"], "stopped", "first command completes")
    same(policy.launches, 1, "still only one launch")
}

private fun testConsecutiveSwitches() = test("ordinary: consecutive switches rotate identity and reject stale snapshots") {
    resetWorld()
    val s = makeSession()
    val ch = newChannel()
    val policy = TestPolicy(s)
    policy.allowed.addAll(listOf("a.app", "b.app", "c.app"))
    SkyNavigation.policy = policy
    must(s.fence.render(s.id, "run1", 0), "render run1")
    val originalId = s.targetId
    offer(s, "cmd1", "b.app", "r2")
    val pl1 = switchPayload(s, "cmd1", "b.app", "r2")
    val r1 = answerMap(dispatch(ch, "skySwitch", pl1))
    same(r1["status"], "stopped", "first switch")
    val idB = s.targetId
    must(idB != originalId, "B has fresh target id")
    must(s.fence.render(s.id, "r2", 1), "render r2")
    offer(s, "cmd2", "c.app", "r3")
    val pl2 = switchPayload(s, "cmd2", "c.app", "r3")
    val r2 = answerMap(dispatch(ch, "skySwitch", pl2))
    same(r2["status"], "stopped", "second switch")
    must(s.targetId != idB, "C has fresh target id")
    must(s.fence.render(s.id, "r3", 2), "render r3")
    offer(s, "cmd3", "a.app", "r4")
    val pl3 = switchPayload(s, "cmd3", "a.app", "r4")
    val r3 = answerMap(dispatch(ch, "skySwitch", pl3))
    same(r3["status"], "stopped", "return switch")
    same(s.target, "a.app", "returned to a.app")
    must(s.targetId != originalId, "return to A gets new target id")
    same(policy.launches, 3, "three launches")
    val stale1 = answerMap(dispatch(ch, "skySwitch", pl1))
    same(stale1["failed"], true, "old snapshot rejected")
    val stale2 = answerMap(dispatch(ch, "skySwitch", pl2))
    same(stale2["failed"], true, "middle snapshot rejected")
    same(policy.launches, 3, "no stale replay")
}

private fun testWrongPackageArrival() = test("ordinary: wrong-package arrival is unknown and never replays") {
    resetWorld()
    val s = makeSession()
    val ch = newChannel()
    val policy = TestPolicy(s)
    policy.allowed.addAll(listOf("a.app", "b.app"))
    SkyNavigation.policy = policy
    must(s.fence.render(s.id, "run1", 0), "render")
    offer(s, "cmd1", "b.app", "r2")
    policy.mode = "defer"
    val box = dispatch(ch, "skySwitch", switchPayload(s, "cmd1", "b.app", "r2"))
    policy.deliver(foreground = true, pkg = "evil.app", ok = true)
    val ans = answerMap(box)
    same(ans["status"], "unknown", "wrong package arrival is unknown")
    same(ans["arrival"], null, "no arrival proof")
    must(s.target != "b.app", "wrong package did not become target")
    same(policy.launches, 1, "no retry launch")
    must(s.paused, "session paused after leaving allowed app")
}

private fun testMalformedRejections() = test("ordinary: malformed, denied, same-package and busy requests leave no side effects") {
    resetWorld()
    val s = makeSession()
    val ch = newChannel()
    val policy = TestPolicy(s)
    policy.allowed.addAll(listOf("a.app", "b.app"))
    SkyNavigation.policy = policy
    must(s.fence.render(s.id, "run1", 0), "render")
    offer(s, "cmd1", "b.app", "r2")
    val longPkg = "a" + ".b".repeat(60)
    val cases: List<Pair<String, MutableMap<String, Any?>>> = listOf(
        "malformed" to switchPayload(s, "cmd1", "b.app;rm", "r2"),
        "space" to switchPayload(s, "cmd1", "bad app", "r2"),
        "same" to switchPayload(s, "cmd1", "a.app", "r2"),
        "denied" to switchPayload(s, "cmd1", "c.app", "r2"),
        "long" to switchPayload(s, "cmd1", longPkg, "r2"),
        "zero-ms" to switchPayload(s, "cmd1", "b.app", "r2", 0L),
        "too-long-ms" to switchPayload(s, "cmd1", "b.app", "r2", 30001L),
    )
    for ((name, payload) in cases) {
        val res = answerMap(dispatch(ch, "skySwitch", payload))
        same(res["status"], "stale", name + " is stale")
        same(policy.launches, 0, name + " launches nothing")
        must(!s.fence.pending(), name + " leaves no pending handoff")
        same(s.target, "a.app", name + " keeps target")
    }
    BunnyPhoneHost.busyFlag = true
    val busy = answerMap(dispatch(ch, "skySwitch", switchPayload(s, "cmd1", "b.app", "r2")))
    same(busy["status"], "stale", "busy host is stale")
    same(policy.launches, 0, "busy launches nothing")
    BunnyPhoneHost.busyFlag = false
    val good = answerMap(dispatch(ch, "skySwitch", switchPayload(s, "cmd1", "b.app", "r2")))
    same(good["status"], "stopped", "valid request still works")
    same(policy.launches, 1, "only valid request launches")
}

private fun testLaunchException() = test("ordinary: launch exception returns unknown without replay") {
    resetWorld()
    val s = makeSession()
    val ch = newChannel()
    val policy = TestPolicy(s)
    policy.allowed.addAll(listOf("a.app", "b.app"))
    SkyNavigation.policy = policy
    policy.mode = "throw"
    must(s.fence.render(s.id, "run1", 0), "render")
    offer(s, "cmd1", "b.app", "r2")
    val ans = answerMap(dispatch(ch, "skySwitch", switchPayload(s, "cmd1", "b.app", "r2")))
    same(ans["status"], "unknown", "exception is unknown")
    same(ans["arrival"], null, "no arrival on exception")
    same(policy.launches, 1, "single launch attempt")
    must(!s.fence.executing(), "executor released")
    same(s.target, "a.app", "target unchanged")
}

private fun testTimeoutAndLateReceipt() = test("ordinary: timeout yields one unknown reply and late receipt does not replay") {
    resetWorld()
    val s = makeSession()
    val ch = newChannel()
    val policy = TestPolicy(s)
    policy.allowed.addAll(listOf("a.app", "b.app"))
    SkyNavigation.policy = policy
    policy.mode = "defer"
    must(s.fence.render(s.id, "run1", 0), "render")
    offer(s, "cmd1", "b.app", "r2")
    val box = dispatch(ch, "skySwitch", switchPayload(s, "cmd1", "b.app", "r2", 5000L))
    same(box.answers.size, 0, "pending before timeout")
    FakeRuntime.advance(5000L)
    val ans = answerMap(box)
    same(ans["status"], "unknown", "timeout status unknown")
    same(ans["arrival"], null, "timeout has no arrival")
    must(!s.fence.executing(), "fence released on timeout")
    // Late physical arrival after the timeout must not produce another reply or run.
    policy.deliver(foreground = true, ok = true)
    same(box.answers.size, 1, "late receipt adds no reply")
    same(s.target, "b.app", "late arrival observed as foreground state")
    val retry = answerMap(dispatch(ch, "skySwitch", switchPayload(s, "cmd2", "a.app", "r3")))
    must(retry["failed"] == true || retry["status"] == "stale", "retry requires fresh render/offer")
    same(policy.launches, 1, "no replay after late receipt")
}

private fun testPauseDuringSwitch() = test("ordinary: pause during switch yields unknown and resume needs fresh observation") {
    resetWorld()
    val s = makeSession()
    val ch = newChannel()
    val policy = TestPolicy(s)
    policy.allowed.addAll(listOf("a.app", "b.app"))
    SkyNavigation.policy = policy
    policy.mode = "defer"
    must(s.fence.render(s.id, "run1", 0), "render")
    offer(s, "cmd1", "b.app", "r2")
    val box = dispatch(ch, "skySwitch", switchPayload(s, "cmd1", "b.app", "r2"))
    same(s.pause(), "unknown", "pause while busy is unknown")
    must(s.paused, "session paused")
    same(s.pauseEvents.last(), false, "fence pause reports busy")
    policy.deliver(foreground = true, ok = true)
    val ans = answerMap(box)
    same(ans["status"], "unknown", "paused switch is unknown")
    must(s.paused, "still paused after arrival")
    val blocked = answerMap(dispatch(ch, "skyCapabilities", switchPayload(s, "c9", "b.app", "r2")))
    same(blocked["failed"], true, "paused session rejects capabilities")
    must(!s.resume(), "resume blocked while next run remains unrendered")
    must(s.fence.render(s.id, "r2", 1), "render next run")
    must(s.resume(), "resume allowed after fresh render")
    val fresh = answerMap(dispatch(ch, "skyCapabilities", switchPayload(s, "c9", "a.app", "r3")))
    same(fresh["navigation"], true, "fresh observation works after resume")
}

private fun testUnknownHandoff() = test("ordinary: busy fence handoff returns unknown, pauses and rejects late grant") {
    resetWorld()
    val s = makeSession()
    must(s.fence.render(s.id, "run1", 0), "render")
    offer(s, "cmd2", "b.app", "r2")
    val payload = switchPayload(s, "cmd2", "b.app", "r2")
    must(s.fence.begin(), "first action holds fence")
    val status = s.handoff(payload, "cmd2")
    same(status, "unknown", "handoff while busy is unknown")
    must(s.paused, "session paused")
    must(s.fence.pending(), "handoff still awaits grant")
    must(!s.fence.executing(), "paused fence cannot execute")
    must(!s.fence.activate("cmd2"), "late grant activation rejected")
    same(s.handoff(payload, "cmd2"), "unknown", "duplicate handoff is inert")
    s.fence.end()
    must(!s.fence.resume(), "resume refused while next run pending")
    must(s.fence.render(s.id, "r2", 1), "next render")
    must(s.fence.resume(), "fence resume after fresh render")
    must(s.resume(), "session resumes after fresh render")
}

private fun testSkydivePolicy() = test("skydive policy: same-app switch preserves targetId; returning rotates identity") {
    var invalid = 0
    val p = SkydivePolicy { invalid++ }
    must(p.switch("a.app", 10, true), "initial A")
    val first = p.current!!
    must(p.switch("a.app", 11, true), "same-app window change")
    val second = p.current!!
    same(second.id, first.id, "same-app window change preserves targetId")
    must(second !== first, "page object is fresh")
    must(p.accepts(second, "a.app", 11), "new window accepted")
    must(!p.accepts(first, "a.app", 11), "old page object rejected")
    same(invalid, 1, "invalidate once for same-app window change")
    must(p.switch("b.app", 12, true), "switch to B")
    val b = p.current!!
    must(b.id != first.id, "B has new targetId")
    must(p.switch("a.app", 13, true), "return to A")
    val back = p.current!!
    must(back.id != first.id && back.id != b.id, "return to A has new targetId")
    must(!p.switch("a.app", 13, true), "unchanged switch is a no-op")
    must(p.switch(null, -1, false), "leave to unavailable")
    same(p.current, null, "no current page")
    p.close()
    must(!p.switch("a.app", 14, true), "closed policy rejects")
}

private fun testSkyNavigation() = test("sky navigation: permits and safe gate by policy, regex and page") {
    resetWorld()
    val s = makeSession()
    val policy = TestPolicy(s)
    policy.allowed.addAll(listOf("a.app", "b.app"))
    SkyNavigation.policy = policy
    must(SkyNavigation.permits(policy, s, "b.app"), "allowed regex app permits")
    must(!SkyNavigation.permits(policy, s, "bad app"), "space rejects")
    must(!SkyNavigation.permits(policy, s, "c.app"), "not in policy allows rejects")
    must(!SkyNavigation.permits(policy, s, ""), "empty rejects")
    must(!SkyNavigation.permits(policy, s, "a." + "b".repeat(119)), "dotted name over 120 rejects by length")
    must(SkyNavigation.safe(s, policy), "safe when valid")
    s.service.safeResume = false
    must(!SkyNavigation.safe(s, policy), "safeForResume false blocks safety")
    s.service.safeResume = true
    SkyNavigation.policy = null
    must(!SkyNavigation.safe(s, policy), "uninstalled policy rejects")
}

private fun testListenerStateMapping() = test("duplex port: disconnect maps to recovering and scope loss maps to error") {
    resetWorld()
    val fx = newPort()
    try {
        fx.listener.state(Stats(phase = Phase.LIVE))
        FakeRuntime.drain()
        same(fx.phases.size, 0, "live without opening does not change phase")
        fx.listener.state(Stats(phase = Phase.CLOSED, terminal = "disconnected"))
        FakeRuntime.drain()
        same(fx.phases.last(), DuplexPhase.RECOVERING, "disconnect enters recovering")
        val call = fx.channel.calls.last { it.first == "event" }.second as Map<*, *>
        val event = call["event"] as Map<*, *>
        same(event["type"], "session.closed", "closed event type")
        same(event["reason"], "network_lost", "network_lost reason")
        same(call["sessionId"], fx.session.id, "event session scope")
        fx.listener.state(Stats(phase = Phase.CLOSED, terminal = "timeout"))
        FakeRuntime.drain()
        same(fx.phases.last(), DuplexPhase.RECOVERING, "timeout enters recovering")
        var evMap = fx.channel.calls.last { it.first == "event" }.second as Map<*, *>
        same((evMap["event"] as Map<*, *>)["reason"], "timeout", "timeout reason")
        fx.listener.state(Stats(phase = Phase.CLOSED, terminal = "context_exhausted"))
        FakeRuntime.drain()
        same(fx.phases.last(), DuplexPhase.RECOVERING, "context_exhausted enters recovering")
        evMap = fx.channel.calls.last { it.first == "event" }.second as Map<*, *>
        same((evMap["event"] as Map<*, *>)["reason"], "context_exhausted", "context_exhausted reason")
        fx.listener.state(Stats(phase = Phase.CLOSED, terminal = "scope_lost"))
        FakeRuntime.drain()
        same(fx.phases.last(), DuplexPhase.ERROR, "scope_lost ends connection in error")
        fx.listener.state(Stats(phase = Phase.CLOSED, terminal = "capture_failed"))
        FakeRuntime.drain()
        same(fx.phases.last(), DuplexPhase.ERROR, "capture_failed ends connection in error")
        fx.listener.state(Stats(phase = Phase.CLOSED, terminal = "capture_denied"))
        FakeRuntime.drain()
        same(fx.phases.last(), DuplexPhase.ERROR, "capture_denied ends connection in error")
    } finally {
        fx.port.close()
    }
}

private fun testListenerToolStalePage() = test("duplex port: tool completion rejected after page or target change") {
    resetWorld()
    val fx = newPort()
    try {
        fx.listener.tool("call1", "mobile_batch", JSONObject())
        fx.session.page += 1
        FakeRuntime.drain()
        same(fx.connection.results.size, 1, "one stale result")
        same(fx.connection.results[0].first, "call1", "stale call id")
        same(fx.connection.results[0].second, "Screen changed. Observe again.", "stale message")
        must(fx.channel.calls.none { it.first == "event" }, "no completion event on stale page")
        fx.session.foreground("b.app", 41, true)
        fx.listener.tool("call2", "mobile_batch", JSONObject())
        fx.session.foreground("a.app", 42, true)
        FakeRuntime.drain()
        same(fx.connection.results.size, 2, "second stale result")
        same(fx.connection.results[1].first, "call2", "second stale call id")
        same(fx.connection.results[1].second, "Screen changed. Observe again.", "second stale message")
    } finally {
        fx.port.close()
    }
}

private fun testRoutedWindowValidity() = test("duplex port: routed window valid stays true across allowed switch") {
    resetWorld()
    val fx = newPort()
    try {
        val grant = methodOf(fx.port, "routedWindow", Int::class.javaPrimitiveType!!).invoke(fx.port, 0) as WindowGrant
        must(grant.valid(), "grant valid initially")
        fx.session.foreground("b.app", 43, true)
        must(fx.session.valid(), "session valid on B")
        must(grant.valid(), "routed grant remains valid after allowed target switch")
        fx.session.foreground("c.app", 44, false)
        must(!grant.valid(), "grant invalid after ineligible page")
    } finally {
        fx.port.close()
    }
}

private fun liveEngine(
    media: EngineMedia = EngineMedia(),
    events: EngineEvents = EngineEvents(),
): Pair<OmniEngine, FakeSocket> {
    val socket = FakeSocket()
    val engine = makeOmniEngine(media, events)
    injectSocket(engine, socket)
    injectState(engine, Stats(phase = Phase.LIVE))
    return engine to socket
}

private fun testEngineAppendBaseline() = test("omni engine: current frame append sends one input and counts unit") {
    val media = EngineMedia(validResult = true)
    val events = EngineEvents()
    val (engine, socket) = liveEngine(media, events)
    try {
        var proofCalls = 0
        val frame = Frame(byteArrayOf(1, 2, 3), 10, 20) { proofCalls++; true }
        invokeAppend(engine, frame)
        same(proofCalls, 1, "final frame proof checked once")
        same(socket.sent.size, 1, "one packet sent")
        val msg = JSONObject(socket.sent[0])
        same(msg.getString("type"), "input.append", "input.append type")
        same(engine.stats().units, 1L, "one unit counted")
        same(events.states.last().units, 1L, "unit published")
    } finally {
        engine.stop("test_cleanup")
    }
}

private fun testEngineScopeLostOnProofFalse() = test("omni engine: false frame proof stops with scope_lost and no send") {
    val media = EngineMedia(validResult = true)
    val events = EngineEvents()
    val (engine, socket) = liveEngine(media, events)
    val frame = Frame(byteArrayOf(1, 2, 3), 10, 20) { false }
    invokeAppend(engine, frame)
    same(socket.sent.size, 0, "stale frame not sent")
    val stats = engine.stats()
    same(stats.phase, Phase.CLOSED, "connection closed")
    same(stats.terminal, "scope_lost", "scope_lost terminal")
    same(socket.cancelCount, 1, "socket cancelled")
    must(media.closeCount >= 1, "media closed")
    must(events.states.any { it.terminal == "scope_lost" }, "terminal published")
}

private fun testEngineInLockCheck() = test("omni engine: final media.valid false stops with scope_lost") {
    val media = EngineMedia(validResult = true)
    media.validGate = { call -> call != 1 }
    val events = EngineEvents()
    val (engine, socket) = liveEngine(media, events)
    try {
        val frame = Frame(byteArrayOf(1, 2, 3), 10, 20) { true }
        invokeAppend(engine, frame)
        same(media.validChecks, 1, "in-lock media validity checked once")
        same(socket.sent.size, 0, "no send when media invalid")
        same(engine.stats().terminal, "scope_lost", "scope_lost from in-lock check")
    } finally {
        engine.stop("test_cleanup")
    }
}

private fun testEngineCapturePath() = test("omni engine: capture path sends frame then switch proof stops next frame") {
    val latch1 = CountDownLatch(1)
    val latch2 = CountDownLatch(1)
    val latch3 = CountDownLatch(1)
    val events = EngineEvents { st ->
        if (st.units >= 1L) latch1.countDown()
        if (st.phase == Phase.CLOSED && st.terminal == "scope_lost") latch2.countDown()
        if (st.phase == Phase.CLOSED && st.terminal == "capture_failed") latch3.countDown()
    }
    val media = EngineMedia(validResult = true)
    val engine = makeOmniEngine(media, events)
    val socket = FakeSocket()
    injectSocket(engine, socket)
    injectState(engine, Stats(phase = Phase.INITIALIZING))
    try {
        // First frame: proof true, capture succeeds.
        media.captureFrame = Frame(byteArrayOf(1, 2, 3), 4, 5) { true }
        engine.onMessage(socket, JSONObject().put("type", "session.created").toString())
        same(engine.stats().phase, Phase.LIVE, "live after session.created")
        val unit = media.unit ?: error("media.start unit callback missing")
        unit(ShortArray(16000))
        must(latch1.await(3, TimeUnit.SECONDS), "first async append completed")
        same(socket.sent.size, 1, "first frame sent")
        // Second frame: page proof reports switch before send.
        media.captureFrame = Frame(byteArrayOf(4, 5, 6), 4, 5) { false }
        unit(ShortArray(16000))
        must(latch2.await(3, TimeUnit.SECONDS), "scope_lost after capture switch")
        same(socket.sent.size, 1, "stale second frame not sent")
        same(engine.stats().terminal, "scope_lost", "scope_lost terminal")
        same(socket.cancelCount, 1, "socket cancelled on scope_lost")
    } finally {
        engine.stop("test_cleanup")
    }
}

private fun testEngineCaptureThrows() = test("omni engine: proof exception during capture stops with capture_failed") {
    val latch = CountDownLatch(1)
    val events = EngineEvents { st -> if (st.phase == Phase.CLOSED) latch.countDown() }
    val media = EngineMedia(validResult = true)
    val engine = makeOmniEngine(media, events)
    val socket = FakeSocket()
    injectSocket(engine, socket)
    injectState(engine, Stats(phase = Phase.INITIALIZING))
    try {
        val captured = Frame(byteArrayOf(1, 2, 3), 4, 5) { throw IllegalStateException("window_changed") }
        media.captureFrame = captured
        engine.onMessage(socket, JSONObject().put("type", "session.created").toString())
        val unit = media.unit ?: error("media.start unit callback missing")
        unit(ShortArray(16000))
        must(latch.await(3, TimeUnit.SECONDS), "capture_failed published")
        same(socket.sent.size, 0, "throwing frame not sent")
        same(engine.stats().terminal, "capture_failed", "capture_failed terminal")
        same(socket.cancelCount, 1, "socket cancelled on capture_failed")
        must(media.closeCount >= 1, "media closed")
        must(captured.jpeg.all { it == 0.toByte() }, "frame buffer zeroed on capture failure")
    } finally {
        engine.stop("test_cleanup")
    }
}

private fun testEngineCaptureDenied() = test("omni engine: null capture stops with capture_denied") {
    val latch = CountDownLatch(1)
    val events = EngineEvents { st -> if (st.phase == Phase.CLOSED) latch.countDown() }
    val media = EngineMedia(validResult = true, captureFrame = null)
    val engine = makeOmniEngine(media, events)
    val socket = FakeSocket()
    injectSocket(engine, socket)
    injectState(engine, Stats(phase = Phase.INITIALIZING))
    try {
        media.captureFrame = Frame(byteArrayOf(1, 2, 3), 4, 5) { true }
        engine.onMessage(socket, JSONObject().put("type", "session.created").toString())
        val unit = media.unit ?: error("media.start unit callback missing")
        media.captureFrame = null
        unit(ShortArray(16000))
        must(latch.await(3, TimeUnit.SECONDS), "capture_denied published")
        same(socket.sent.size, 0, "null capture sends nothing")
        same(engine.stats().terminal, "capture_denied", "capture_denied terminal")
        same(socket.cancelCount, 1, "socket cancelled on capture_denied")
    } finally {
        engine.stop("test_cleanup")
    }
}

private fun testEngineDisconnect() = test("omni engine: socket failure reports disconnected terminal") {
    val events = EngineEvents()
    val media = EngineMedia(validResult = true)
    val (engine, socket) = liveEngine(media, events)
    engine.onFailure(socket, java.io.IOException("synthetic"), null)
    val stats = engine.stats()
    same(stats.phase, Phase.CLOSED, "closed on failure")
    same(stats.terminal, "disconnected", "disconnected terminal")
    same(socket.cancelCount, 1, "socket cancelled")
    must(events.states.any { it.terminal == "disconnected" }, "disconnected published")
}

fun main() {
    testOrdinaryFirstLock()
    testSecondSwitchInFlight()
    testConsecutiveSwitches()
    testWrongPackageArrival()
    testMalformedRejections()
    testLaunchException()
    testTimeoutAndLateReceipt()
    testPauseDuringSwitch()
    testUnknownHandoff()
    testSkydivePolicy()
    testSkyNavigation()
    testListenerStateMapping()
    testListenerToolStalePage()
    testRoutedWindowValidity()
    testEngineAppendBaseline()
    testEngineScopeLostOnProofFalse()
    testEngineInLockCheck()
    testEngineCapturePath()
    testEngineCaptureThrows()
    testEngineCaptureDenied()
    testEngineDisconnect()
    println("Kotlin tests: " + passed + " passed, " + failed.size + " failed")
    if (failed.isNotEmpty()) println("Failed: " + failed.joinToString("; "))
    exitProcess(if (failed.isEmpty()) 0 else 1)
}
