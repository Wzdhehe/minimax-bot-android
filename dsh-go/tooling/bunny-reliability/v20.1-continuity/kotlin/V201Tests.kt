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
        val trace = t.stackTrace.take(5).joinToString(" <- ") { it.methodName + ":" + it.lineNumber }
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
    var unknownResult = false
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

private class LivePort(
    val channel: MethodChannel,
    val session: SkydiveBridge.Session,
    val ticket: DuplexService.Ticket,
    val phases: MutableList<DuplexPhase>,
    val reviews: MutableList<Map<*, *>>,
    val port: DuplexPort,
    val portId: String,
    val connection: FakeConnection,
    val events: Events,
    val openBox: ReplyBox,
)

private fun portDispatch(fx: LivePort, method: String, payload: Map<String, Any?>): ReplyBox {
    val box = ReplyBox()
    DuplexLink.dispatch(
        fx.channel,
        mapOf("method" to method, "payload" to payload, "attempt" to fx.portId),
        box,
    )
    return box
}

private fun awaitMain() {
    var tries = 0
    while (FakeRuntime.pending() == 0 && tries++ < 500) Thread.sleep(2)
    must(FakeRuntime.pending() > 0, "expected a posted main-thread task")
    FakeRuntime.drain()
}

private fun newLivePort(duplex: Boolean = true, app: String = "a.app"): LivePort {
    resetWorld()
    val s = makeSession(app = app, window = 10, duplex = duplex)
    must(s.fence.render(s.id, "run1", 0), "fence render")
    val ch = newChannel()
    val policy = TestPolicy(s)
    policy.allowed.addAll(listOf("a.app", "b.app", "c.app"))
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
    var connection: FakeConnection? = null
    var captured: Events? = null
    ticket.onBegin = { _, _, _, ev ->
        val c = FakeConnection()
        connection = c
        captured = ev
        c
    }
    val port = DuplexRuntime.create!!(req)
    val portId = getField(port, "id") as String
    port.start(false)
    val openBox = ReplyBox()
    val openPayload = mapOf(
        "sessionId" to s.id,
        "runId" to s.fence.run,
        "init" to mapOf(
            "payload" to mapOf(
                "system" to mapOf(
                    "segments" to listOf(mapOf("type" to "text", "text" to "synthetic")),
                    "tools" to emptyList<Any>(),
                ),
            ),
        ),
    )
    DuplexLink.dispatch(
        ch,
        mapOf("method" to "open", "payload" to openPayload, "attempt" to portId),
        openBox,
    )
    awaitMain()
    val events = requireNotNull(captured)
    events.state(Stats(phase = Phase.LIVE))
    must(FakeRuntime.pending() > 0, "LIVE open answer posted")
    FakeRuntime.drain()
    val fx = LivePort(ch, s, ticket, phases, reviews, port, portId, requireNotNull(connection), events, openBox)
    val opened = answerMap(openBox)
    same(opened["value"], true, "open acknowledged")
    return fx
}

private fun screenOf(s: SkydiveBridge.Session): Map<String, Any> = mapOf(
    "targetId" to s.targetId,
    "app" to s.target,
    "foreground" to s.target,
    "version" to s.page,
    "pageId" to s.page.toString() + ":" + s.service.rootWindowId,
    "rotation" to 0,
)

private fun gestureCommand(tag: String = "Alpha") = mapOf(
    "kind" to "gesture",
    "op" to "tap",
    "params" to mapOf(
        "app" to "a.app",
        "mode" to "act",
        "steps" to listOf(mapOf("op" to "tap", "target" to tag)),
    ),
    "question" to "synthetic gesture question",
)

private class GestureFlow(
    val approveBox: ReplyBox,
    val grantBox: ReplyBox,
    val gestureBox: ReplyBox,
    val action: Runnable,
    var serviceReply: ((Map<String, Any>) -> Unit)?,
    var serviceValid: (() -> Boolean)?,
)

private fun beginGesture(fx: LivePort, cmd: String, grantId: String, tag: String = "Alpha"): GestureFlow {
    val command = gestureCommand(tag)
    val approvePayload = mutableMapOf<String, Any?>(
        "sessionId" to fx.session.id,
        "runId" to fx.session.fence.run,
        "commandId" to cmd,
        "remainingMs" to 15000L,
        "frame" to screenOf(fx.session),
        "batch" to listOf(command),
    )
    val approveBox = portDispatch(fx, "approve", approvePayload)
    must(approveBox.answers.isEmpty(), "approve waits for user")
    must(fx.reviews.isNotEmpty(), "review requested")
    fx.port.answer(cmd, true)
    val approved = answerMap(approveBox)
    same(approved["value"], true, "approved")
    val grantPayload = mapOf(
        "sessionId" to fx.session.id,
        "runId" to fx.session.fence.run,
        "commandId" to cmd,
        "id" to grantId,
        "index" to 1,
        "frame" to screenOf(fx.session),
        "command" to command,
    )
    val grantBox = portDispatch(fx, "grant", grantPayload)
    same(answerMap(grantBox)["value"], true, "granted")
    var serviceReply: ((Map<String, Any>) -> Unit)? = null
    var serviceValid: (() -> Boolean)? = null
    fx.session.service.gestureHandler = { _, _, valid, reply ->
        serviceValid = valid
        serviceReply = reply
    }
    val gestureBox = ReplyBox()
    DuplexLink.dispatch(
        fx.channel,
        mapOf(
            "method" to "gesture",
            "attempt" to fx.portId,
            "payload" to mapOf(
                "sessionId" to fx.session.id,
                "runId" to fx.session.fence.run,
                "id" to grantId,
                "frame" to screenOf(fx.session),
                "params" to (command["params"] as Map<*, *>),
            ),
        ),
        gestureBox,
    )
    must(gestureBox.answers.isEmpty(), "gesture waits for receipt")
    must(fx.session.service.gestureCalls.isNotEmpty(), "gesture dispatched")
    val action = getField(fx.port, "action") as? Runnable ?: error("DuplexAction missing")
    return GestureFlow(approveBox, grantBox, gestureBox, action, serviceReply, serviceValid)
}

private fun testK01FirstLock() = test("V20.1-K01 ordinary: first switch lock, single flight, no replay") {
    resetWorld()
    val s = makeSession()
    val ch = newChannel()
    val policy = TestPolicy(s)
    policy.allowed.addAll(listOf("a.app", "b.app"))
    SkyNavigation.policy = policy
    must(s.fence.render(s.id, "run1", 0), "render")
    must(s.fence.pending() == false, "no pending before offer")
    val cap = answerMap(dispatch(ch, "skyCapabilities", switchPayload(s, "c0", "b.app", "r2")))
    same(cap["navigation"], true, "capabilities")
    val stale = answerMap(dispatch(ch, "skySwitch", switchPayload(s, "cmd1", "b.app", "r2")))
    same(stale["status"], "stale", "no approval means stale")
    offer(s, "cmd1", "b.app", "wrong-next")
    same(answerMap(dispatch(ch, "skySwitch", switchPayload(s, "cmd1", "b.app", "r2")))["status"], "stale", "wrong next run")
    offer(s, "cmd1", "b.app", "r2")
    BunnyPhoneHost.busyFlag = true
    same(answerMap(dispatch(ch, "skySwitch", switchPayload(s, "cmd1", "b.app", "r2")))["status"], "stale", "busy host")
    same(policy.launches, 0, "busy does not launch")
    BunnyPhoneHost.busyFlag = false
    val pl = switchPayload(s, "cmd1", "b.app", "r2")
    val ok = answerMap(dispatch(ch, "skySwitch", pl))
    same(ok["status"], "stopped", "valid switch")
    same(policy.launches, 1, "single launch")
    val arrival = ok["arrival"] as Map<*, *>
    same(arrival["ready"], true, "arrival ready")
    same(arrival["app"], "b.app", "arrival app")
    val bId = s.targetId
    val replay = answerMap(dispatch(ch, "skySwitch", pl))
    same(replay["failed"], true, "replayed payload rejected")
    same(policy.launches, 1, "no second launch")
    same(s.target, "b.app", "target kept")
    must(bId.isNotEmpty(), "new identity")
}

private fun testK02InFlight() = test("V20.1-K02 ordinary: second switch while first execution in flight") {
    resetWorld()
    val s = makeSession()
    val ch = newChannel()
    val policy = TestPolicy(s)
    policy.allowed.addAll(listOf("a.app", "b.app", "c.app"))
    SkyNavigation.policy = policy
    policy.mode = "defer"
    must(s.fence.render(s.id, "run1", 0), "render")
    offer(s, "cmd1", "b.app", "r2")
    val pl1 = switchPayload(s, "cmd1", "b.app", "r2")
    val first = dispatch(ch, "skySwitch", pl1)
    same(first.answers.size, 0, "first waits")
    val dup = answerMap(dispatch(ch, "skySwitch", pl1))
    same(dup["failed"], true, "duplicate in-flight rejects")
    offer(s, "cmd2", "c.app", "r3")
    val second = answerMap(dispatch(ch, "skySwitch", switchPayload(s, "cmd2", "c.app", "r3")))
    same(second["status"], "stale", "second command stale while next run pending")
    same(policy.launches, 1, "one launch only")
    policy.deliver(foreground = true, ok = true)
    val done = answerMap(first)
    same(done["status"], "stopped", "first completes")
    same(policy.launches, 1, "still one launch")
}

private fun testK03Consecutive() = test("V20.1-K03 ordinary: consecutive A-B-C-A rotates identity and rejects stale snapshots") {
    resetWorld()
    val s = makeSession()
    val ch = newChannel()
    val policy = TestPolicy(s)
    policy.allowed.addAll(listOf("a.app", "b.app", "c.app"))
    SkyNavigation.policy = policy
    must(s.fence.render(s.id, "run1", 0), "render")
    val original = s.targetId
    offer(s, "cmd1", "b.app", "r2")
    val pl1 = switchPayload(s, "cmd1", "b.app", "r2")
    same(answerMap(dispatch(ch, "skySwitch", pl1))["status"], "stopped", "A to B")
    val idB = s.targetId
    must(idB != original, "B new identity")
    must(s.fence.render(s.id, "r2", 1), "render r2")
    offer(s, "cmd2", "c.app", "r3")
    val pl2 = switchPayload(s, "cmd2", "c.app", "r3")
    same(answerMap(dispatch(ch, "skySwitch", pl2))["status"], "stopped", "B to C")
    val idC = s.targetId
    must(idC != idB && idC != original, "C new identity")
    must(s.fence.render(s.id, "r3", 2), "render r3")
    offer(s, "cmd3", "a.app", "r4")
    val pl3 = switchPayload(s, "cmd3", "a.app", "r4")
    same(answerMap(dispatch(ch, "skySwitch", pl3))["status"], "stopped", "C to A")
    same(s.target, "a.app", "returned to A")
    must(s.targetId != original && s.targetId != idC, "return A new identity")
    same(policy.launches, 3, "three launches")
    same(answerMap(dispatch(ch, "skySwitch", pl1))["failed"], true, "old snapshot 1 rejected")
    same(answerMap(dispatch(ch, "skySwitch", pl2))["failed"], true, "old snapshot 2 rejected")
    same(policy.launches, 3, "no stale replay")
}

private fun testK04Rejections() = test("V20.1-K04 ordinary: wrong package, malformed, same-package and busy reject without side effects") {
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
        same(res["status"], "stale", name + " stale")
        same(policy.launches, 0, name + " no launch")
        must(!s.fence.pending(), name + " no pending")
        same(s.target, "a.app", name + " target unchanged")
    }
    val good = answerMap(dispatch(ch, "skySwitch", switchPayload(s, "cmd1", "b.app", "r2")))
    same(good["status"], "stopped", "valid request works")
    same(policy.launches, 1, "only valid launches")
}

private fun testK05LaunchException() = test("V20.1-K05 ordinary: launch exception yields unknown and never replays") {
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
    same(ans["status"], "unknown", "exception unknown")
    same(ans["arrival"], null, "no arrival")
    same(policy.launches, 1, "one attempt")
    must(!s.fence.executing(), "fence released")
    same(s.target, "a.app", "target unchanged")
}

private fun testK06TimeoutLate() = test("V20.1-K06 ordinary: timeout returns unknown once, late receipt never replays") {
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
    same(ans["status"], "unknown", "timeout unknown")
    same(ans["arrival"], null, "timeout no arrival")
    must(!s.fence.executing(), "fence released")
    policy.deliver(foreground = true, ok = true)
    same(box.answers.size, 1, "late receipt adds no reply")
    same(s.target, "b.app", "late arrival reflected in foreground")
    val retry = answerMap(dispatch(ch, "skySwitch", switchPayload(s, "cmd2", "a.app", "r3")))
    must(retry["failed"] == true || retry["status"] == "stale", "retry needs fresh render/offer")
    same(policy.launches, 1, "no replay")
}

private fun testK07PauseSwitch() = test("V20.1-K07 ordinary: pause during switch returns unknown; resume needs fresh observation") {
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
    same(s.pause(), "unknown", "pause while busy unknown")
    must(s.paused, "paused")
    same(s.pauseEvents.last(), false, "fence pause reports busy")
    policy.deliver(foreground = true, ok = true)
    same(answerMap(box)["status"], "unknown", "paused switch unknown")
    must(s.paused, "still paused")
    same(answerMap(dispatch(ch, "skyCapabilities", switchPayload(s, "c9", "b.app", "r2")))["failed"], true, "paused rejects capabilities")
    must(!s.resume(), "resume blocked while next run unrendered")
    must(s.fence.render(s.id, "r2", 1), "render next run")
    must(s.resume(), "resume after fresh render")
    same(answerMap(dispatch(ch, "skyCapabilities", switchPayload(s, "c9", "a.app", "r3")))["navigation"], true, "fresh observation works")
}

private fun testK08UnknownHandoff() = test("V20.1-K08 ordinary: busy fence handoff unknown, pauses and rejects late grant") {
    resetWorld()
    val s = makeSession()
    must(s.fence.render(s.id, "run1", 0), "render")
    offer(s, "cmd2", "b.app", "r2")
    val payload = switchPayload(s, "cmd2", "b.app", "r2")
    must(s.fence.begin(), "hold fence")
    same(s.handoff(payload, "cmd2"), "unknown", "busy handoff unknown")
    must(s.paused, "paused")
    must(s.fence.pending(), "handoff pending")
    must(!s.fence.executing(), "paused fence cannot execute")
    must(!s.fence.activate("cmd2"), "late activation rejected")
    same(s.handoff(payload, "cmd2"), "unknown", "duplicate handoff inert")
    s.fence.end()
    must(!s.fence.resume(), "resume refused while next run pending")
    must(s.fence.render(s.id, "r2", 1), "render r2")
    must(s.fence.resume(), "fence resume after render")
    must(s.resume(), "session resumes after render")
}

private fun testK09PolicyNavDraft() = test("V20.1-K09 policy/navigation/draft invariants") {
    var invalid = 0
    val p = SkydivePolicy { invalid++ }
    must(p.switch("a.app", 10, true), "initial A")
    val first = p.current!!
    must(p.switch("a.app", 10, true) == false, "identical window event is no-op")
    same(invalid, 0, "identical event does not invalidate")
    must(p.switch("a.app", 11, true), "same-app window change")
    val second = p.current!!
    same(second.id, first.id, "same-app window change preserves targetId")
    must(second !== first, "page object fresh")
    same(invalid, 1, "invalidate once for page change")
    must(p.switch("b.app", 12, true), "switch B")
    must(p.current!!.id != first.id, "B new id")
    must(p.switch("a.app", 13, true), "return A")
    must(p.current!!.id != first.id && p.current!!.id != second.id, "return A new id")
    p.close()
    must(!p.switch("a.app", 14, true), "closed policy rejects")

    resetWorld()
    val s = makeSession()
    val policy = TestPolicy(s)
    policy.allowed.addAll(listOf("a.app", "b.app"))
    SkyNavigation.policy = policy
    must(SkyNavigation.permits(policy, s, "b.app"), "allowed permits")
    must(!SkyNavigation.permits(policy, s, "bad app"), "space rejects")
    must(!SkyNavigation.permits(policy, s, "c.app"), "not allowed rejects")
    must(!SkyNavigation.permits(policy, s, "a." + "b".repeat(119)), "overlong rejects")
    must(SkyNavigation.safe(s, policy), "safe when valid")
    s.service.safeResume = false
    must(!SkyNavigation.safe(s, policy), "safeResume false blocks")
    s.service.safeResume = true
    SkyNavigation.policy = null
    must(!SkyNavigation.safe(s, policy), "uninstalled policy rejects")

    val draft = SkyDraft()
    same(draft.pending, null, "draft initial empty")
    val a = draft.begin()
    must(a != null, "first submit id")
    same(draft.pending, a, "pending id stored")
    same(draft.begin(), null, "identical edit version not resubmitted")
    same(draft.settle(a!!, false), SkyDraft.Result.KEEP, "rejected keeps text")
    same(draft.pending, null, "pending cleared after ack")
    val b = draft.begin()!!
    draft.edited()
    same(draft.settle(b, true), SkyDraft.Result.IGNORE, "edited draft ack ignored")
    val c = draft.begin()!!
    must(c != b, "edited content gets new id")
    same(draft.begin(), null, "same edited version blocked")
    same(draft.settle(b, true), SkyDraft.Result.IGNORE, "stale ack ignored")
    same(draft.settle(c, true), SkyDraft.Result.CLEAR, "accepted same version clears")
    draft.edited()
    same(draft.settle(a, true), SkyDraft.Result.IGNORE, "very old ack ignored")
}

private fun testK10ControlsPhase() = test("V20.1-K10 duplex controls: terminal phase preserved by state, CLOSED overwrite characterized") {
    var closed = 0
    val port = object : DuplexPort {
        override fun start(generateAudio: Boolean) {}
        override fun microphone(enabled: Boolean) {}
        override fun playback(enabled: Boolean) {}
        override fun answer(command: String, allow: Boolean) {}
        override fun pauseActions(paused: Boolean) {}
        override fun close() { closed++ }
    }
    val controls = DuplexControls(true, { true }, { port })
    must(controls.start(), "controls start")
    same(controls.phase, DuplexPhase.IDLE, "phase stays IDLE until state")
    controls.state(DuplexPhase.OBSERVING)
    same(controls.phase, DuplexPhase.OBSERVING, "observing")
    controls.state(DuplexPhase.TAKEOVER)
    same(controls.phase, DuplexPhase.TAKEOVER, "non-terminal takeover keeps running")
    must(controls.running, "still running on TAKEOVER")
    controls.state(DuplexPhase.NETWORK)
    same(controls.phase, DuplexPhase.NETWORK, "terminal phase recorded")
    must(!controls.running, "terminal closes port")
    same(closed, 1, "port close once")
    // Characterization of DuplexPanel.onPhase: panel close() calls controls.close(),
    // which unconditionally overwrites the recorded terminal classification.
    controls.close()
    same(controls.phase, DuplexPhase.CLOSED, "panel close overwrites terminal phase")
    same(closed, 1, "close idempotent")
    for ((code, expected) in mapOf(
        "http_401" to DuplexPhase.KEY,
        "invalid_api_key" to DuplexPhase.KEY,
        "http_402" to DuplexPhase.BALANCE,
        "http_403" to DuplexPhase.MODEL,
        "permission_denied" to DuplexPhase.MODEL,
        "disconnected" to DuplexPhase.NETWORK,
        "timeout" to DuplexPhase.NETWORK,
        "microphone_failed" to DuplexPhase.MIC,
        "capture_failed" to DuplexPhase.CAPTURE,
        "resolution_changed" to DuplexPhase.CAPTURE,
        "unexpected" to DuplexPhase.ERROR,
    )) {
        same(DuplexPhase.failure(code), expected, "failure map " + code)
        must(expected.terminal, code + " terminal")
    }
    val caption = DuplexCaption()
    same(caption.push("response.spoken.delta", 0, 0, "hello"), "hello", "spoken delta")
    caption.retire(0)
    same(caption.push("response.spoken.delta", 0, 1, " late"), null, "late speech retired")
    same(caption.push("response.spoken.delta", 1, 0, "next"), "next", "new turn accepted")
    same(caption.push("response.spoken.delta", 1, 1, "{secret}"), null, "control/braces rejected")
}

private fun listenerCase(
    terminal: String?,
    configure: ((PortFixture) -> Unit)? = null,
): Pair<DuplexPhase?, Map<*, *>?> {
    resetWorld()
    val fx = newPort()
    try {
        configure?.invoke(fx)
        fx.listener.state(Stats(phase = Phase.CLOSED, terminal = terminal))
        FakeRuntime.drain()
        val lastEvent = fx.channel.calls.lastOrNull { it.first == "event" }?.second as? Map<*, *>
        return fx.phases.lastOrNull() to lastEvent
    } finally {
        runCatching { fx.port.close() }
    }
}

private fun testK11ListenerMapping() = test("V20.1-K11 duplex listener: V20.1 phase mapping, minimal revoke, stale tool result") {
    for ((terminal, expected, reason) in listOf(
        Triple("disconnected", DuplexPhase.RECOVERING, "network_lost"),
        Triple("timeout", DuplexPhase.RECOVERING, "timeout"),
        Triple("context_exhausted", DuplexPhase.RECOVERING, "context_exhausted"),
    )) {
        val (phase, event) = listenerCase(terminal)
        same(phase, expected, terminal + " phase")
        val ev = (event?.get("event") as? Map<*, *>)
        same(ev?.get("type"), "session.closed", terminal + " event type")
        same(ev?.get("reason"), reason, terminal + " reason")
        same(event?.get("sessionId"), "s1", terminal + " scope")
    }
    for (terminal in listOf("scope_lost", "capture_denied", "input_revoked", "screen_off")) {
        val (phase, event) = listenerCase(terminal)
        same(phase, DuplexPhase.RESTRICTED, terminal + " becomes RESTRICTED (V20.1 change)")
        val ev = event?.get("event") as? Map<*, *>
        same(ev?.get("type"), "session.closed", terminal + " revoked event")
        same(ev?.get("reason"), "revoked", terminal + " revoked reason")
        val screen = event?.get("screen") as? Map<*, *>
        same(screen?.get("protected"), true, terminal + " protected flag")
        same(screen?.get("blocked"), false, terminal + " blocked false")
        same(event?.get("allowed"), emptyList<String>(), terminal + " allowed empty")
    }
    for ((terminal, expected) in listOf(
        "capture_failed" to DuplexPhase.CAPTURE,
        "microphone_failed" to DuplexPhase.MIC,
        "focus_lost" to DuplexPhase.MIC,
        "http_401" to DuplexPhase.KEY,
        "http_402" to DuplexPhase.BALANCE,
        "http_403" to DuplexPhase.MODEL,
        "unexpected" to DuplexPhase.ERROR,
    )) {
        val (phase, _) = listenerCase(terminal)
        same(phase, expected, terminal + " mapped")
    }

    // LIVE is announced once; opened reply acknowledged once.
    resetWorld()
    val fx = newPort()
    try {
        val openBox = ReplyBox()
        setField(fx.port, "opening", openBox)
        fx.listener.state(Stats(phase = Phase.LIVE))
        FakeRuntime.drain()
        fx.listener.state(Stats(phase = Phase.LIVE))
        FakeRuntime.drain()
        same(openBox.answers.size, 1, "opening answered once")
        same((openBox.answers.single() as Map<*, *>)["value"], true, "open true")
        same(fx.phases.count { it == DuplexPhase.LISTENING }, 1, "LISTENING once")
    } finally {
        runCatching { fx.port.close() }
    }

    // Tool completion after page or target change returns stale result and no event.
    resetWorld()
    val fx2 = newPort()
    try {
        fx2.listener.tool("call1", "mobile_batch", JSONObject())
        fx2.session.page += 1
        FakeRuntime.drain()
        same(fx2.connection.results.size, 1, "one stale result")
        same(fx2.connection.results[0].first, "call1", "stale id")
        same(fx2.connection.results[0].second, "Screen changed. Observe again.", "stale message")
        must(fx2.channel.calls.none { it.first == "event" }, "no completion event on stale page")
        // Fresh page posts the completion with target envelope.
        fx2.listener.tool("call2", "mobile_batch", JSONObject())
        FakeRuntime.drain()
        val call = fx2.channel.calls.last { it.first == "event" }.second as Map<*, *>
        val ev = call["event"] as Map<*, *>
        same(ev["type"], "response.tool_call.done", "fresh completion type")
        same(ev["tool_call_id"], "call2", "fresh completion id")
        val screen = call["screen"] as Map<*, *>
        same(screen["app"], "a.app", "schedule envelope target")
        same(screen["protected"], false, "schedule envelope protected false")
        same(call["allowed"], listOf("a.app"), "allowed only current app")
    } finally {
        runCatching { fx2.port.close() }
    }

    // Routed window grant survives an allowed target switch and drops after ineligible.
    resetWorld()
    val fx3 = newPort()
    try {
        val grant = methodOf(fx3.port, "routedWindow", Int::class.javaPrimitiveType!!).invoke(fx3.port, 0) as WindowGrant
        must(grant.valid(), "grant valid initially")
        fx3.session.foreground("b.app", 43, true)
        must(fx3.session.valid(), "session valid on B")
        must(grant.valid(), "grant valid after allowed switch")
        fx3.session.foreground("c.app", 44, false)
        must(!grant.valid(), "grant invalid after ineligible page")
    } finally {
        runCatching { fx3.port.close() }
    }
}

private fun testK12ActionPause() = test("V20.1-K12 duplex action in-flight pause converges; late completion cannot unlock next action") {
    val fx = newLivePort()
    val flow = beginGesture(fx, "cmd-g1", "grant-1")
    must(flow.serviceReply != null, "gesture callback captured")
    // Pause while the gesture is in flight: fence reports busy.
    val pausedStatus = fx.session.pause()
    same(pausedStatus, "unknown", "pause during gesture unknown")
    same(fx.session.window.pausedCalls.lastOrNull(), false, "safe point not yet reached")
    fx.port.pauseActions(true)
    must(flow.gestureBox.answers.isEmpty(), "no reply before receipt")
    same(fx.session.fence.executing(), false, "paused fence not executing")
    val oldAction = flow.action
    // Late receipt with unknown result converges the action exactly once.
    flow.serviceReply!!(mapOf("unknown" to true))
    val reply = answerMap(flow.gestureBox)
    same(reply["failed"], true, "paused gesture reply fails closed")
    same(fx.session.window.pausedCalls.lastOrNull(), true, "safe point acknowledged after receipt")
    must(fx.session.window.notices.any { it.contains("结果未知") }, "unknown result notice")
    same(getField(fx.port, "action"), null, "action cleared")
    must(!fx.session.fence.executing(), "fence released")
    // Duplicate/late completion is inert.
    flow.serviceReply!!(mapOf("ok" to true))
    same(flow.gestureBox.answers.size, 1, "duplicate receipt adds no reply")
    same(fx.session.window.notices.count { it.contains("结果未知") }, 1, "no duplicate notice")
    val callsAfterFirst = fx.session.service.gestureCalls.size
    same(callsAfterFirst, 1, "no gesture replay")

    must(fx.session.resume(), "resume after safe point")
    val second = beginGesture(fx, "cmd-g2", "grant-2", "Beta")
    must(fx.session.fence.executing(), "new gesture holds fence")
    // Late timeout runnable / receipt from first action cannot release the new fence.
    oldAction.run()
    flow.serviceReply!!(mapOf("ok" to true))
    must(fx.session.fence.executing(), "old completion did not release new fence")
    same(second.gestureBox.answers.size, 0, "new gesture still pending")
    same(fx.session.service.gestureCalls.size, 2, "second gesture dispatched once")
    second.serviceReply!!(mapOf("ok" to true))
    val done = answerMap(second.gestureBox)
    same(done["value"], mapOf("ok" to true), "second gesture receipt returned")
    must(!fx.session.fence.executing(), "fence released after second gesture")
    fx.port.close()
}

private fun testK13SensitiveRevoke() = test("V20.1-K13 sensitive page stops duplex, minimal revoke and late receipts isolated") {
    val fx = newLivePort()
    // Have an in-flight action so we can prove late receipt isolation.
    val flow = beginGesture(fx, "cmd-s1", "grant-s1")
    val before = fx.channel.calls.size
    fx.session.restricted(SkyAccess.PROTECTED)
    FakeRuntime.drain()
    same(fx.phases.last(), DuplexPhase.RESTRICTED, "restricted phase")
    same(fx.ticket.cancelCount, 1, "lease cancelled")
    val eventCall = fx.channel.calls.last { it.first == "event" }.second as Map<*, *>
    same(eventCall["sessionId"], fx.session.id, "event scope session")
    same(eventCall["runId"], fx.session.fence.run, "event scope run")
    same(eventCall["attempt"], fx.portId, "event attempt")
    same(eventCall["allowed"], emptyList<String>(), "allowed empty")
    val screen = eventCall["screen"] as Map<*, *>
    same(screen["protected"], true, "protected flag")
    same(screen["blocked"], false, "blocked flag")
    same(screen.keys.toSet(), setOf("protected", "blocked"), "no labels or pixels in screen")
    val ev = eventCall["event"] as Map<*, *>
    same(ev["type"], "session.closed", "closed event")
    same(ev["reason"], "revoked", "revoked reason")
    must(fx.channel.calls.last().first == "end", "native end sent")
    // The in-flight action was rejected exactly once and late receipt is ignored.
    val rejected = answerMap(flow.gestureBox)
    same(rejected["failed"], true, "in-flight action failed closed")
    val callsAfter = fx.channel.calls.size
    val resultsBefore = fx.connection.results.size
    val phasesBefore = fx.phases.size
    flow.serviceReply!!(mapOf("ok" to true))
    fx.events.state(Stats(phase = Phase.LIVE))
    fx.events.tool("late", "mobile_batch", JSONObject())
    fx.events.subtitle("late speech")
    fx.events.spokenEnd("turn_eos", "late")
    FakeRuntime.drain()
    same(fx.channel.calls.size, callsAfter, "late listener events produce no channel calls")
    same(fx.connection.results.size, resultsBefore, "late tool adds no result")
    same(fx.phases.size, phasesBefore, "late state adds no phase")
    same(flow.gestureBox.answers.size, 1, "late receipt adds no reply")
    must(fx.connection.muteCalls.contains(true), "audio sink muted for text-only start")
    // Idempotent revoke: second restricted call is inert.
    fx.session.restricted(SkyAccess.BLOCKED)
    same(fx.ticket.cancelCount, 1, "cancel once")
    same(fx.channel.calls.size, callsAfter, "no second revoke payload")

    // Blocked classification through pageChanged(false) when page proof is gone.
    val blocked = newLivePort()
    blocked.session.access.switch(null, -1, false)
    BunnyPhoneHost.blockedApps.add("a.app")
    DuplexLink.pageChanged(blocked.session.id, false)
    FakeRuntime.drain()
    same(blocked.phases.last(), DuplexPhase.RESTRICTED, "blocked phase")
    val blockedEvent = blocked.channel.calls.last { it.first == "event" }.second as Map<*, *>
    val blockedScreen = blockedEvent["screen"] as Map<*, *>
    same(blockedScreen["blocked"], true, "blocked flag true")
    same(blockedScreen["protected"], false, "protected false for blocked")
    // Normal pageChanged(false) with valid page only revalidates and clears approval.
    val normal = newLivePort()
    val phaseCount = normal.phases.size
    DuplexLink.pageChanged(normal.session.id, false)
    FakeRuntime.drain()
    same(normal.phases.size, phaseCount, "safe pageChanged does not revoke")
    same(normal.ticket.cancelCount, 0, "no cancel on revalidation")
    normal.port.close()
}

private fun liveEngine(
    media: EngineMedia = EngineMedia(),
    events: EngineEvents = EngineEvents(),
    generateAudio: Boolean = false,
): Pair<OmniEngine, FakeSocket> {
    val socket = FakeSocket()
    val engine = makeOmniEngine(media, events, generateAudio)
    injectSocket(engine, socket)
    injectState(engine, Stats(phase = Phase.LIVE))
    return engine to socket
}

private fun testK14EngineFramesAudio() = test("V20.1-K14 omni engine: frame proof/stamp/commit, capture switch stops, mute audio isolation") {
    // Legacy frame proof flips after first check: no enqueue, connection stops.
    var proofCalls = 0
    val media1 = EngineMedia(validResult = true)
    val (e1, s1) = liveEngine(media1)
    try {
        val frame = Frame(byteArrayOf(9, 8, 7), 10, 20) {
            proofCalls++
            if (proofCalls == 1) true else throw IllegalStateException("window_changed-after-check")
        }
        invokeAppend(e1, frame)
        same(proofCalls, 2, "legacy proof checked twice")
        same(s1.sent.size, 0, "stale legacy frame not enqueued")
        same(e1.stats().phase, Phase.CLOSED, "closed on proof exception")
        same(e1.stats().terminal, "capture_failed", "proof exception terminal")
        must(media1.closeCount >= 1, "media closed")
    } finally { e1.stop("cleanup") }

    // Scoped stamp changes at claim (right before enqueue): no frame sent, scope_lost.
    val media2 = EngineMedia(validResult = true)
    val (e2, s2) = liveEngine(media2)
    try {
        var stampCalls = 0
        val scoped = Frame(byteArrayOf(1, 2, 3), 10, 20) { true }.scoped {
            stampCalls++
            false
        }
        invokeAppend(e2, scoped)
        same(s2.sent.size, 0, "stale scoped frame not enqueued")
        same(e2.stats().terminal, "scope_lost", "stamp failure scope_lost")
        same(stampCalls, 1, "stamp checked at claim")
        same(s2.cancelCount, 1, "socket cancelled")
    } finally { e2.stop("cleanup") }

    // commit predicate refuses enqueue: no packet, scope_lost; accepts once works.
    val media3 = EngineMedia(validResult = true)
    val (e3, s3) = liveEngine(media3)
    try {
        val refused = Frame(byteArrayOf(1, 2, 3), 10, 20, { _ -> false }, { true })
        invokeAppend(e3, refused)
        same(s3.sent.size, 0, "refused commit not enqueued")
        same(e3.stats().terminal, "scope_lost", "refused commit scope_lost")
    } finally { e3.stop("cleanup") }
    val media3b = EngineMedia(validResult = true)
    val (e3b, s3b) = liveEngine(media3b)
    try {
        val accepted = Frame(byteArrayOf(1, 2, 3), 10, 20, { enqueue -> enqueue(); true }, { true })
        invokeAppend(e3b, accepted)
        same(s3b.sent.size, 1, "accepted commit enqueues once")
        same(e3b.stats().units, 1L, "unit counted")
    } finally { e3b.stop("cleanup") }

    // Capture path: proof false during capture terminates the connection, no send.
    val latch = CountDownLatch(1)
    val events = EngineEvents { st ->
        if (st.phase == Phase.CLOSED && st.terminal == "scope_lost") latch.countDown()
    }
    val media4 = EngineMedia(validResult = true)
    val e4 = makeOmniEngine(media4, events)
    val s4 = FakeSocket()
    injectSocket(e4, s4)
    injectState(e4, Stats(phase = Phase.INITIALIZING))
    try {
        media4.captureFrame = Frame(byteArrayOf(4, 5, 6), 4, 5) { true }.scoped { false }
        e4.onMessage(s4, JSONObject().put("type", "session.created").toString())
        same(e4.stats().phase, Phase.LIVE, "live after session.created")
        val unit = media4.unit ?: error("media unit missing")
        unit(ShortArray(16000))
        must(latch.await(3, TimeUnit.SECONDS), "scope_lost published after capture switch")
        same(s4.sent.size, 0, "capture switch frame never sent")
        same(e4.stats().terminal, "scope_lost", "capture switch terminal")
        same(s4.cancelCount, 1, "socket cancelled on capture switch")
        must(media4.closeCount >= 1, "media closed on capture switch")
    } finally { e4.stop("cleanup") }

    // Capture null stops with capture_denied.
    val latch2 = CountDownLatch(1)
    val events2 = EngineEvents { st -> if (st.phase == Phase.CLOSED) latch2.countDown() }
    val media5 = EngineMedia(validResult = true)
    val e5 = makeOmniEngine(media5, events2)
    val s5 = FakeSocket()
    injectSocket(e5, s5)
    injectState(e5, Stats(phase = Phase.INITIALIZING))
    try {
        media5.captureFrame = Frame(byteArrayOf(1, 2, 3), 4, 5) { true }
        e5.onMessage(s5, JSONObject().put("type", "session.created").toString())
        val unit = media5.unit ?: error("media unit missing")
        media5.captureFrame = null
        unit(ShortArray(16000))
        must(latch2.await(3, TimeUnit.SECONDS), "capture_denied published")
        same(s5.sent.size, 0, "null capture sends nothing")
        same(e5.stats().terminal, "capture_denied", "null capture terminal")
    } finally { e5.stop("cleanup") }

    // Muted microphone epoch replaces audio with silence; even epoch keeps audio.
    val media6 = EngineMedia(validResult = true)
    val (e6, s6) = liveEngine(media6)
    try {
        val original = "QUFBQQ=="
        e6.microphone(false)
        invokeAppend(e6, Frame(byteArrayOf(1, 2, 3), 10, 20) { true }, original, 1L)
        must(s6.sent.size == 1, "odd captured unit sent")
        val silentPacket = JSONObject(s6.sent[0]).getJSONObject("input").getString("audio_base64")
        must(silentPacket != original, "muted epoch audio replaced")
        must(java.util.Base64.getDecoder().decode(silentPacket).all { it == 0.toByte() }, "replacement is silence")
        same(e6.stats().silentUnits, 1L, "silent unit counted")
        e6.microphone(true)
        invokeAppend(e6, Frame(byteArrayOf(4, 5, 6), 10, 20) { true }, original, 2L)
        same(s6.sent.size, 2, "even captured unit sent")
        same(JSONObject(s6.sent[1]).getJSONObject("input").getString("audio_base64"), original, "even epoch audio kept")
    } finally { e6.stop("cleanup") }

    // Playback respects generateAudio=false and mute.
    val media7 = EngineMedia(validResult = true)
    val (e7, s7) = liveEngine(media7, generateAudio = false)
    try {
        val audio = "AAAAAA=="
        e7.onMessage(s7, JSONObject().put("type", "response.spoken.delta")
            .put("steps", org.json.JSONArray().put(JSONObject().put("kind", "text").put("text", "hi")))
            .put("audio", audio).put("sample_rate", 24000).toString())
        same(media7.played, 0, "text-only session never plays audio")
    } finally { e7.stop("cleanup") }
    val media8 = EngineMedia(validResult = true)
    val (e8, s8) = liveEngine(media8, generateAudio = true)
    try {
        val msg = JSONObject().put("type", "response.spoken.delta")
            .put("steps", org.json.JSONArray().put(JSONObject().put("kind", "text").put("text", "hi")))
            .put("audio", "AAAAAA==").put("sample_rate", 24000).toString()
        e8.onMessage(s8, msg)
        same(media8.played, 1, "audio played when enabled")
        e8.mute(true)
        e8.onMessage(s8, msg)
        same(media8.played, 1, "mute stops playback")
        must(media8.muteCalls.contains(true), "media mute forwarded")
    } finally { e8.stop("cleanup") }
}

private fun testK15Idempotence() = test("V20.1-K15 high-frequency duplicate events stay inert") {
    val p = SkydivePolicy { }
    must(p.switch("a.app", 10, true), "initial")
    repeat(100000) { must(!p.switch("a.app", 10, true), "duplicate switch no-op") }
    val pres = SkyPresentation()
    var epoch = 0L
    must(!pres.foreground(++epoch, SkyAccess.AVAILABLE), "unchanged access advances watermark without UI work")
    must(!pres.foreground(epoch, SkyAccess.PROTECTED), "stale epoch ignored even with new access")
    repeat(100000) { must(!pres.foreground(epoch, SkyAccess.AVAILABLE), "stale epoch ignored") }
    must(pres.foreground(++epoch, SkyAccess.PROTECTED), "new restricted epoch advances")
    must(pres.restricted && pres.canResume == false, "restricted presentation cannot resume")
    val fence = SkyFence("s")
    must(fence.render("s", "run", 0), "render")
    repeat(100000) { must(fence.render("s", "run", 0), "same render idempotent") }
    must(fence.begin(), "lock once")
    repeat(1000) { must(!fence.begin(), "lock not reentrant") }
    fence.end()
    must(fence.begin(), "relock after end")
}

fun main() {
    testK01FirstLock()
    testK02InFlight()
    testK03Consecutive()
    testK04Rejections()
    testK05LaunchException()
    testK06TimeoutLate()
    testK07PauseSwitch()
    testK08UnknownHandoff()
    testK09PolicyNavDraft()
    testK10ControlsPhase()
    testK11ListenerMapping()
    testK12ActionPause()
    testK13SensitiveRevoke()
    testK14EngineFramesAudio()
    testK15Idempotence()
    println("V20.1 Kotlin tests: " + passed + " passed, " + failed.size + " failed")
    if (failed.isNotEmpty()) println("Failed: " + failed.joinToString("; "))
    exitProcess(if (failed.isEmpty()) 0 else 1)
}
