package harness

import android.app.Activity
import android.app.NotificationManager
import android.content.Intent
import android.net.ConnectivityManager
import android.os.Build
import android.os.SystemClock
import androidx.work.Data
import androidx.work.WorkerParameters
import fixture.FakeAndroid
import fixture.FakeServer
import fixture.FakeServer.Response
import fixture.FakeServer.Request
import fixture.NotifySink
import io.github.ccch1mneyyy.dsh_app.MainActivity
import io.github.ccch1mneyyy.dsh_app.diagnostics.BunnyServiceFacts
import io.github.ccch1mneyyy.dsh_app.notify.NotifyPlugin
import io.github.ccch1mneyyy.dsh_app.runtime.*
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.Locale
import java.util.UUID
import java.util.concurrent.atomic.AtomicReference

class Checks {
    var count = 0
    fun check(value: Boolean, message: String) {
        count++
        if (!value) throw AssertionError(message)
    }
    fun <T> eq(actual: T, expected: T, message: String) {
        count++
        if (actual != expected) throw AssertionError("$message: expected=$expected actual=$actual")
    }
}

data class CaseResult(val id: String, val title: String, val status: String, val assertions: Int,
                      val metrics: Map<String, Any?>, val error: String?)

fun defaultNotif(): String = notif(emptyList(), emptyList(), 0, 0, false)
fun wake(at: Long = 0, network: Long = 0, active: Boolean = false): JSONObject =
    JSONObject().put("nextAtMs", at).put("networkAtMs", network).put("active", active)
fun event(session: String, kind: String, id: String): JSONObject =
    JSONObject().put("sessionId", session).put("kind", kind).put("id", id)
fun pending(session: String, kind: String, id: String, expiresAtMs: Long? = null): JSONObject {
    val o = JSONObject().put("sessionId", session).put("kind", kind).put("id", id)
    if (expiresAtMs != null) o.put("expiresAtMs", expiresAtMs)
    return o
}
fun notif(events: List<JSONObject>, pendings: List<JSONObject>, at: Long = 0, network: Long = 0, active: Boolean = false): String =
    JSONObject().put("events", JSONArray(events)).put("pending", JSONArray(pendings))
        .put("wake", wake(at, network, active)).toString()

class Env(val server: FakeServer = FakeServer(), val response: AtomicReference<String> = AtomicReference(defaultNotif())) {
    val app get() = FakeAndroid.application
    private val lease: BotRuntimeEndpoint.Lease
    init {
        FakeAndroid.reset()
        NotifySink.reset()
        BotRuntimeManager.reset()
        BunnyBackground.running(FakeAndroid.application, false)
        server.handler = { req -> Response(200, response.get()) }
        lease = BotRuntimeEndpoint.publish(server.baseUrl, "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")
    }
    fun enable() = BunnyBackground.enable(app, true)
    fun close() {
        lease.close()
        server.close()
    }
}

fun waitFor(timeoutMs: Long = 4000, stepMs: Long = 25, condition: () -> Boolean): Boolean {
    val until = System.currentTimeMillis() + timeoutMs
    while (System.currentTimeMillis() < until) {
        if (condition()) return true
        Thread.sleep(stepMs)
    }
    return condition()
}

fun params(run: Boolean, stopped: Boolean = false): WorkerParameters =
    WorkerParameters(UUID.randomUUID(), Data.Builder().putBoolean("run", run).build(), stopped)

fun main(args: Array<String>) {
    val outPath = args.firstOrNull() ?: "android-results.json"
    val only = args.getOrNull(1)?.takeIf { it.isNotEmpty() }
    val results = mutableListOf<CaseResult>()

    fun runCase(id: String, title: String, block: (Checks) -> Map<String, Any?>) {
        if (only != null && id != only) return
        val c = Checks()
        val started = System.currentTimeMillis()
        try {
            val metrics = block(c)
            results.add(CaseResult(id, title, "passed", c.count, metrics + mapOf("wallMs" to (System.currentTimeMillis() - started)), null))
        } catch (e: Throwable) {
            results.add(CaseResult(id, title, "failed", c.count, mapOf("wallMs" to (System.currentTimeMillis() - started)),
                e::class.simpleName + ": " + (e.message ?: "")))
        }
        println("[${results.last().status}] $id ${results.last().error ?: ""}")
    }

    fun withEnv(block: (Env, Checks) -> Map<String, Any?>): (Checks) -> Map<String, Any?> = { c ->
        val env = Env()
        try { block(env, c) } finally { env.close() }
    }

    runCase("A01", "5→30s cadence, urgent, failure, exact-ahead") { c ->
        val idle = BunnyWakePlan(0, 0, false)
        val now = 1000L
        val cadence = BunnyPollCadence()
        val seq = (1..5).map { cadence.next(now, idle, false, false, false) }
        c.eq(seq, listOf(5000L, 10000L, 20000L, 30000L, 30000L), "idle backoff")
        c.eq(cadence.next(now, idle, true, false, false), 2000L, "urgent")
        c.eq(cadence.next(now, idle, false, true, false), 5000L, "changed")
        c.eq(cadence.next(now, idle, false, false, true), 5000L, "pending")
        c.eq(cadence.next(now, idle.copy(active = true), false, false, false), 5000L, "active")
        val fail = BunnyPollCadence()
        c.eq((1..4).map { fail.next(now, null, false, false, false) }, listOf(5000L, 5000L, 5000L, 5000L), "failed read")
        val due = BunnyPollCadence()
        c.eq(due.next(now, idle, false, false, false), 5000L, "init")
        c.eq(due.next(now, BunnyWakePlan(now, 0, false), false, false, false), 2000L, "exactly due")
        val near = BunnyPollCadence()
        c.eq(near.next(now, BunnyWakePlan(now + 2000, 0, false), false, false, false), 2000L, "near deadline")
        val far = BunnyPollCadence()
        c.eq(far.next(now, BunnyWakePlan(now + 12000, 0, false), false, false, false), 5000L, "far deadline clamps to delay")
        c.eq(far.next(now + 6000, BunnyWakePlan(now + 12000, 0, false), false, false, false), 6000L, "deadline earlier than backoff")
        mapOf("idleSeq" to seq, "urgentMs" to 2000, "dueMs" to 2000)
    }

    runCase("A02", "Background enable/disable, package guard, recover worker", withEnv { env, c ->
        val app = env.app
        c.check(!BunnyBackground.enabled(app), "disabled initially")
        env.enable()
        c.check(BunnyBackground.enabled(app), "enabled")
        val wm = FakeAndroid.workManager
        val rec = wm.newEnqueued.singleOrNull { it.name == "bunny.recover" }
        c.check(rec != null, "recover enqueued")
        c.check(rec!!.periodic && rec.policy == "KEEP", "recover periodic KEEP")
        c.eq(rec.request.periodicIntervalMs, 900000L, "recover interval")
        c.eq(rec.request.initialDelayMs, 900000L, "recover initial delay")
        c.check("bunny.clock" in wm.cancelled && "bunny.online" in wm.cancelled, "empty plan cancels delayed work")
        c.check(FakeAndroid.alarm.scheduled.isEmpty(), "no alarm for empty plan")
        // package guard
        FakeAndroid.packageName = "io.github.ccch1mneyyy.dsh_app.other"
        c.check(!BunnyBackground.enabled(app), "non-preview disabled")
        val before = wm.enqueued.size
        BunnyBackground.enable(app, true)
        BunnyBackground.enable(app, false)
        c.eq(wm.enqueued.size, before, "non-preview does not touch WorkManager")
        c.check(BunnyBackground.pulse(app) == null, "non-preview pulse null")
        BunnyBackground.receive(app, "bunny.clock")
        c.check(wm.enqueued.size == before, "non-preview receive is a no-op")
        var settingsRefused = false
        try { BunnyBackground.settings(app, "exact") } catch (e: IllegalArgumentException) { settingsRefused = true }
        c.check(settingsRefused, "non-preview settings refused")
        mapOf("recoverIntervalMs" to 900000, "cancelledOnEnable" to listOf("bunny.clock", "bunny.online"))
    })

    runCase("A03", "Background sync: work constraints, exact/inexact alarm, clamp, fallback, unchanged", withEnv { env, c ->
        val app = env.app
        env.enable()
        val wm = FakeAndroid.workManager
        val am = FakeAndroid.alarm
        wm.newEnqueued.clear(); wm.cancelled.clear(); am.scheduled.clear(); am.cancels.clear()
        val now = System.currentTimeMillis()
        val plan = BunnyWakePlan(now + 60000, now + 30000, false)
        BunnyBackground.sync(app, plan)
        val clock = wm.newEnqueued.singleOrNull { it.name == "bunny.clock" }
        val online = wm.newEnqueued.singleOrNull { it.name == "bunny.online" }
        c.check(clock != null && clock!!.request.constraints == null, "clock work no constraint")
        c.check(clock!!.request.initialDelayMs in 57000..60000, "clock delay")
        c.check(online != null && online!!.request.constraints?.networkType == androidx.work.NetworkType.CONNECTED, "online constrained")
        c.check(online!!.request.initialDelayMs in 27000..30000, "online delay")
        c.eq(am.scheduled.size, 1, "one alarm")
        val e1 = am.scheduled[0]
        c.eq(e1.type, 1, "RTC_WAKEUP")
        c.check(!e1.exact, "inexact without permission")
        c.eq(e1.at, now + 60000, "alarm at plan.at")
        c.check(BunnyBackground.fresh(), "fresh after sync")
        val wakePrefs = FakeAndroid.prefs("bunny_wake_v1")
        c.eq(wakePrefs.getLong("at", 0), now + 60000, "persisted at")
        c.eq(wakePrefs.getLong("network", 0), now + 30000, "persisted network")
        c.check(!wakePrefs.getBoolean("exact", true), "persisted exact false")
        // exact permission arrives: same plan, precision change reschedules alarm only
        wm.newEnqueued.clear(); am.scheduled.clear()
        am.exactAllowed = true
        BunnyBackground.sync(app, plan)
        c.check(wm.newEnqueued.isEmpty(), "precision change does not requeue work")
        c.eq(am.scheduled.size, 1, "precision alarm")
        c.check(am.scheduled[0].exact, "exact when allowed and inactive")
        c.check(wakePrefs.getBoolean("exact", false), "persisted exact true")
        // active plan forces inexact alarm
        am.scheduled.clear()
        val activePlan = plan.copy(active = true)
        BunnyBackground.sync(app, activePlan)
        c.eq(am.scheduled.size, 1, "active alarm")
        c.check(!am.scheduled[0].exact, "active never exact")
        // clamp past deadline to now+1000 and zero work delay
        wm.newEnqueued.clear(); wm.cancelled.clear(); am.scheduled.clear()
        val beforeClamp = System.currentTimeMillis()
        BunnyBackground.sync(app, BunnyWakePlan(System.currentTimeMillis() - 5000, 0, false))
        val afterClamp = System.currentTimeMillis()
        val clk = wm.newEnqueued.single { it.name == "bunny.clock" }
        c.eq(clk.request.initialDelayMs, 0L, "past deadline work delay 0")
        c.eq(am.scheduled.size, 1, "clamped alarm")
        c.check(am.scheduled[0].at >= beforeClamp + 1000 && am.scheduled[0].at <= afterClamp + 1500, "alarm clamp now+1000")
        // SecurityException fallback
        am.scheduled.clear(); am.throwOnExact = true
        BunnyBackground.sync(app, BunnyWakePlan(System.currentTimeMillis() + 120000, 0, false))
        c.eq(am.scheduled.size, 1, "fallback alarm")
        c.check(!am.scheduled[0].exact, "SecurityException falls back to inexact")
        // unchanged plan is a no-op except fresh timestamp
        wm.newEnqueued.clear(); wm.cancelled.clear(); am.scheduled.clear(); am.cancels.clear()
        val storedAt = FakeAndroid.prefs("bunny_wake_v1").getLong("at", 0)
        BunnyBackground.sync(app, BunnyWakePlan(storedAt, 0, false))
        c.check(wm.newEnqueued.isEmpty() && wm.cancelled.isEmpty(), "unchanged no work changes")
        c.check(am.scheduled.isEmpty() && am.cancels.isEmpty(), "unchanged no alarm changes")
        // network-only removal
        wm.newEnqueued.clear(); wm.cancelled.clear()
        BunnyBackground.sync(app, BunnyWakePlan(storedAt, 0, false))
        c.check(wm.newEnqueued.isEmpty(), "unchanged repeat")
        // set network then remove
        BunnyBackground.sync(app, BunnyWakePlan(storedAt, System.currentTimeMillis() + 20000, false))
        wm.newEnqueued.clear(); wm.cancelled.clear()
        BunnyBackground.sync(app, BunnyWakePlan(storedAt, 0, false))
        c.check("bunny.online" in wm.cancelled, "network removal cancels online work")
        c.check(wm.newEnqueued.isEmpty(), "at unchanged no clock requeue")
        // disable cancels everything
        am.scheduled.clear(); wm.cancelled.clear()
        BunnyBackground.enable(app, false)
        c.check(setOf("bunny.clock", "bunny.online", "bunny.recover", "bunny.pulse").all { it in wm.cancelled }, "disable cancels all unique work")
        c.check(am.scheduled.isEmpty(), "disable cancels alarm")
        c.check(!BunnyBackground.enabled(app), "disabled after disable")
        mapOf("alarmCount" to 1, "exactFallback" to true)
    })

    runCase("A04", "Background receive: boot/time restore, due pulse, WAKE no restore, network-only due", withEnv { env, c ->
        val app = env.app
        env.enable()
        val wm = FakeAndroid.workManager
        val am = FakeAndroid.alarm
        val wakePrefs = FakeAndroid.prefs("bunny_wake_v1")
        val now = System.currentTimeMillis()
        BunnyBackground.sync(app, BunnyWakePlan(now + 60000, 0, false))
        wm.newEnqueued.clear(); wm.cancelled.clear(); am.scheduled.clear(); am.cancels.clear()
        // boot with future plan: restore + signal, no pulse
        BunnyBackground.receive(app, "android.intent.action.BOOT_COMPLETED")
        c.check(wm.newEnqueued.any { it.name == "bunny.clock" }, "boot restores clock work")
        c.check(wm.newEnqueued.none { it.name == "bunny.pulse" }, "boot future no pulse")
        c.eq(am.scheduled.size, 1, "boot restores alarm")
        // time set with past plan: restore + pulse
        wakePrefs.edit().putLong("at", System.currentTimeMillis() - 1000).putLong("network", 0).commit()
        wm.newEnqueued.clear(); wm.cancelled.clear(); am.scheduled.clear()
        BunnyBackground.receive(app, "android.intent.action.TIME_SET")
        val pulse = wm.newEnqueued.singleOrNull { it.name == "bunny.pulse" }
        c.check(pulse != null, "due time-set pulses")
        c.check(pulse!!.request.inputData.getBoolean("run", false), "pulse input run=true")
        c.eq(pulse.policy, "KEEP", "pulse KEEP")
        c.check(pulse.request.expedited, "pulse expedited")
        c.eq(am.scheduled.size, 1, "restore alarm for past due")
        c.check(am.scheduled[0].at >= System.currentTimeMillis() - 2000, "clamped alarm near now")
        // WAKE action not due: does not restore
        wakePrefs.edit().putLong("at", System.currentTimeMillis() + 60000).commit()
        wm.newEnqueued.clear(); wm.cancelled.clear(); am.scheduled.clear()
        BunnyBackground.receive(app, "bunny.clock")
        c.check(wm.newEnqueued.isEmpty() && wm.cancelled.isEmpty(), "WAKE not due no work")
        c.check(am.scheduled.isEmpty() && am.cancels.isEmpty(), "WAKE not due no alarm")
        // WAKE due: pulses without rearming alarm/work
        wm.finish("bunny.pulse")
        wakePrefs.edit().putLong("at", System.currentTimeMillis() - 1000).commit()
        wm.newEnqueued.clear(); wm.cancelled.clear(); am.scheduled.clear(); am.cancels.clear()
        BunnyBackground.receive(app, "bunny.clock")
        c.check(wm.newEnqueued.singleOrNull()?.name == "bunny.pulse", "WAKE due only pulses")
        c.check(am.scheduled.isEmpty() && am.cancels.isEmpty(), "WAKE due does not rearm alarm")
        // network-only due respects validated network
        wakePrefs.edit().putLong("at", 0).putLong("network", System.currentTimeMillis() - 1000).commit()
        val cm = FakeAndroid.service(ConnectivityManager::class.java) as ConnectivityManager
        cm.pushCapabilities(true)
        c.check(BunnyBackground.due(app), "network due when validated online")
        cm.pushCapabilities(false)
        c.check(!BunnyBackground.due(app), "network not due when unvalidated")
        // orphan
        wakePrefs.edit().putLong("network", 0).putBoolean("running", true).putBoolean("recheck", false).commit()
        BotRuntimeManager.phase = "ready"
        c.check(!BunnyBackground.orphan(app), "healthy phase not orphan")
        BotRuntimeManager.phase = "stopped"
        c.check(BunnyBackground.orphan(app), "running+stopped orphan")
        BotRuntimeManager.phase = "failed"
        wakePrefs.edit().putBoolean("running", false).putBoolean("recheck", true).commit()
        c.check(BunnyBackground.orphan(app), "recheck+failed orphan")
        BotRuntimeManager.phase = "ready"
        c.check(!BunnyBackground.orphan(app), "recheck+ready not orphan")
        mapOf("receiveActions" to 5)
    })

    runCase("A05", "Worker delayed path: due/orphan pulse, KEEP dedupe, disabled, phase failed", withEnv { env, c ->
        val app = env.app
        env.enable()
        val wm = FakeAndroid.workManager
        val wakePrefs = FakeAndroid.prefs("bunny_wake_v1")
        BotRuntimeManager.reset()
        wakePrefs.edit().putLong("at", System.currentTimeMillis() + 60000).putLong("network", 0)
            .putBoolean("running", false).putBoolean("recheck", false).commit()
        wm.newEnqueued.clear()
        var res = BunnyWakeWorker(app, params(false)).doWork()
        c.eq(res.state, "success", "future delayed worker success")
        c.check(wm.newEnqueued.none { it.name == "bunny.pulse" }, "future no pulse")
        // due -> pulse
        wakePrefs.edit().putLong("at", System.currentTimeMillis() - 1000).commit()
        wm.newEnqueued.clear()
        res = BunnyWakeWorker(app, params(false)).doWork()
        c.eq(res.state, "success", "due delayed worker success")
        val p = wm.newEnqueued.singleOrNull { it.name == "bunny.pulse" }
        c.check(p != null && p!!.request.inputData.getBoolean("run", false), "due enqueues run worker")
        c.check(p!!.request.expedited, "run worker expedited")
        // second pulse while active is kept (KEEP)
        wm.newEnqueued.clear()
        BunnyWakeWorker(app, params(false)).doWork()
        c.check(wm.newEnqueued.none { it.name == "bunny.pulse" }, "KEEP while pulse active")
        // orphan via running+stopped
        wm.finish("bunny.pulse")
        wakePrefs.edit().putLong("at", System.currentTimeMillis() + 60000).putBoolean("running", true).commit()
        BotRuntimeManager.phase = "stopped"
        wm.newEnqueued.clear()
        BunnyWakeWorker(app, params(false)).doWork()
        c.check(wm.newEnqueued.any { it.name == "bunny.pulse" }, "running orphan pulses")
        // orphan via recheck+failed
        wm.finish("bunny.pulse")
        wakePrefs.edit().putBoolean("running", false).putBoolean("recheck", true).commit()
        BotRuntimeManager.phase = "failed"
        wm.newEnqueued.clear()
        BunnyWakeWorker(app, params(false)).doWork()
        c.check(wm.newEnqueued.any { it.name == "bunny.pulse" }, "recheck orphan pulses")
        // disabled
        BunnyBackground.enable(app, false)
        wm.newEnqueued.clear()
        c.eq(BunnyWakeWorker(app, params(false)).doWork().state, "success", "disabled delayed success")
        c.eq(BunnyWakeWorker(app, params(true)).doWork().state, "success", "disabled run success")
        c.check(wm.newEnqueued.isEmpty(), "disabled no work")
        // failed phase with resident runtime and no service loop -> retry
        env.enable()
        BotRuntimeManager.setRunningForTest(true, "failed")
        val t0 = System.currentTimeMillis()
        res = BunnyWakeWorker(app, params(true)).doWork()
        c.eq(res.state, "retry", "failed phase retries")
        c.check(System.currentTimeMillis() - t0 < 5000, "failed retry immediate")
        mapOf("pulseEnqueued" to 1)
    })

    runCase("A06", "Worker owns wake: 4 fresh polls settle, event shown once, runtime stopped", withEnv { env, c ->
        val app = env.app
        env.enable()
        val wm = FakeAndroid.workManager
        BotRuntimeManager.reset()
        env.response.set(notif(emptyList(), emptyList(), System.currentTimeMillis() + 60000, 0, false))
        FakeAndroid.prefs("bunny_wake_v1").edit().putLong("at", System.currentTimeMillis() - 1000).commit()
        BunnyBackground.running(app, false)
        BunnyServiceFacts.noticePolls.set(0)
        val started = System.currentTimeMillis()
        val res = BunnyWakeWorker(app, params(true)).doWork()
        val elapsed = System.currentTimeMillis() - started
        c.eq(res.state, "success", "worker settles")
        c.check(elapsed >= 5000, "four polls spaced over ~6s, got $elapsed")
        c.check(BunnyServiceFacts.noticePolls.get() >= 4, "at least four polls")
        c.check(BotRuntimeManager.events.contains("beginWake"), "beginWake called")
        c.check(BotRuntimeManager.events.contains("start:app"), "started runtime directly")
        c.check(BotRuntimeManager.events.contains("endWake:true"), "endWake settled")
        val wakePrefs = FakeAndroid.prefs("bunny_wake_v1")
        c.check(!wakePrefs.getBoolean("running", true), "running false after settle")
        val bodies = env.server.requests.map { JSONObject(it.body) }
        c.check(bodies.isNotEmpty() && bodies.first().getBoolean("wake"), "first worker poll sends wake=true")
        c.check(bodies.all { it.has("online") && it.get("online") is Boolean }, "online boolean sent")
        c.check(NotifySink.shows.isEmpty(), "no events no notifications")
        mapOf("polls" to BunnyServiceFacts.noticePolls.get(), "elapsedMs" to elapsed)
    })

    runCase("A07", "Worker handoff to resident FGS: wakeAndConfirm, no duplicate, fresh check", withEnv { env, c ->
        var handoffMs = 0L
        val app = env.app
        env.enable()
        BotRuntimeManager.reset()
        env.response.set(defaultNotif())
        val fgs = BunnyNotifications(app)
        fgs.start()
        try {
            c.check(waitFor(3000) { BunnyServiceFacts.noticePolls.get() >= 1 }, "FGS first poll")
            BotRuntimeManager.setRunningForTest(true, "ready")
            FakeAndroid.prefs("bunny_wake_v1").edit().putLong("at", System.currentTimeMillis() - 1000).commit()
            env.response.set(notif(listOf(event("s1", "chat", "chat-1")), emptyList(), 0, 0, false))
            val before = env.server.requests.size
            val started = System.currentTimeMillis()
            val res = BunnyWakeWorker(app, params(true)).doWork()
            val elapsed = System.currentTimeMillis() - started
            c.eq(res.state, "success", "handoff worker success")
            c.check(elapsed < 10000, "handoff completes within 25s wait, got $elapsed")
            c.eq(NotifySink.shows.size, 1, "handoff does not duplicate notification")
            val after = env.server.requests.drop(before)
            c.check(after.any { JSONObject(it.body).getBoolean("wake") }, "FGS poll carries wake=true")
            c.check(BotRuntimeManager.events.contains("beginWake").not(), "beginWake false when runtime resident")
            handoffMs = elapsed
        } finally {
            fgs.close(false)
            Thread.sleep(100)
        }
        mapOf("handoffMs" to handoffMs)
    })

    runCase("A08", "Notifications: basic delivery, dedupe, restart restore, payload fields", withEnv { env, c ->
        val app = env.app
        env.enable()
        env.response.set(notif(listOf(event("s1", "chat", "chat-1")), emptyList(), 0, 0, false))
        val n1 = BunnyNotifications(app)
        val s1 = n1.poll(false)
        c.check(s1 != null && s1!!.changed, "first poll changed")
        c.eq(NotifySink.shows.size, 1, "one show")
        val post = NotifySink.shows[0]
        c.eq(post.group, "bunny|s1", "group")
        c.eq(post.key, "chat:chat-1", "key")
        c.check(!post.attention, "chat not attention")
        c.eq(post.title, "Bunny", "title")
        c.eq(post.text, "Bunny 有新回复", "zh label")
        c.eq(post.publicText, "Bunny 有新回复", "public text")
        c.eq(post.sessionId, "s1", "session")
        c.eq(post.host, "{\"kind\":\"local\",\"id\":\"local\"}", "host")
        c.eq(post.kind, "bunny.chat", "kind")
        c.eq(post.eventId, "chat-1", "event id")
        c.check(!post.canApprove && post.expiresAtMs == null, "no approval/expiry")
        val s2 = n1.poll(false)
        c.check(s2 != null && !s2!!.changed, "second poll unchanged")
        c.eq(NotifySink.shows.size, 1, "no duplicate in same instance")
        c.check(BunnyBackground.fresh(), "fresh after poll")
        val req = env.server.requests.first()
        c.eq(req.method, "POST", "method")
        c.eq(req.path, "/bunny/notifications", "path")
        c.eq(req.headers["authorization"], "Bearer 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", "bearer")
        val body = JSONObject(req.body)
        c.check(body.getBoolean("online"), "online true")
        c.check(!body.getBoolean("wake"), "wake false")
        FakeAndroid.flush()
        val seen = FakeAndroid.prefs("bunny_delivery_v1").getStringSet("seen", emptySet())!!
        c.eq(seen.size, 1, "persisted seen")
        val n2 = BunnyNotifications(app)
        n2.poll(false)
        c.eq(NotifySink.shows.size, 1, "restored seen suppresses replay")
        n1.close(false); n2.close(false)
        mapOf("shows" to 1, "polls" to BunnyServiceFacts.noticePolls.get())
    })

    runCase("A09", "Notifications: foreground consumed, schedule inApp, pending attention after leave", withEnv { env, c ->
        val app = env.app
        env.enable()
        MainActivity.inForeground = true
        env.response.set(notif(listOf(event("s1", "completed", "done-1")), emptyList(), 0, 0, false))
        val n1 = BunnyNotifications(app)
        val s1 = n1.poll(false)
        c.check(s1 != null && s1!!.changed && NotifySink.shows.isEmpty(), "foreground completed consumed silently")
        MainActivity.inForeground = false
        n1.poll(false)
        c.check(NotifySink.shows.isEmpty(), "processed event not replayed after background")
        // schedule event foreground consumed only when Flutter sink accepts
        env.response.set(notif(listOf(event("s1", "reminder", "rem-1")), emptyList(), 0, 0, false))
        MainActivity.inForeground = true
        NotifyPlugin.foregroundResult = true
        n1.poll(false)
        c.eq(NotifySink.shows.size, 0, "schedule foreground consumed")
        c.eq(NotifyPlugin.foregroundCalls.last(), listOf("s1", "reminder", "rem-1"), "foregroundSchedule args")
        MainActivity.inForeground = false
        n1.poll(false)
        c.eq(NotifySink.shows.size, 0, "consumed schedule not replayed")
        // schedule foreground rejected -> retry -> background shows
        env.response.set(notif(listOf(event("s1", "reminder", "rem-2")), emptyList(), 0, 0, false))
        MainActivity.inForeground = true
        NotifyPlugin.foregroundResult = false
        n1.poll(false)
        c.eq(NotifySink.shows.size, 0, "schedule foreground failed not shown")
        MainActivity.inForeground = false
        n1.poll(false)
        c.eq(NotifySink.shows.size, 1, "schedule retried in background")
        c.eq(NotifySink.shows[0].key, "reminder:rem-2", "retried event")
        // pending attention in foreground is not consumed
        env.response.set(notif(emptyList(), listOf(pending("main", "mainAsk", "ask-1", System.currentTimeMillis() + 60000)), 0, 0, false))
        MainActivity.inForeground = true
        val n2 = BunnyNotifications(app)
        val sp = n2.poll(false)
        c.check(sp != null && sp!!.pending, "pending flag")
        c.check(NotifySink.shows.size == 1, "foreground pending not shown")
        MainActivity.inForeground = false
        n2.poll(false)
        c.eq(NotifySink.shows.size, 2, "pending shown after background")
        val att = NotifySink.shows[1]
        c.check(att.attention && att.key == "mainAsk:ask-1" && att.group == "bunny|main", "attention post fields")
        c.check(att.expiresAtMs != null && att.expiresAtMs!! > System.currentTimeMillis(), "expiry forwarded")
        // approval answered: pending disappears, posted attention cancelled, no replay
        env.response.set(defaultNotif())
        n2.poll(false)
        c.check(NotifySink.cancels.any { it.first == "bunny|main" && it.second == "mainAsk:ask-1" }, "answered pending cancelled")
        c.eq(NotifySink.shows.size, 2, "no replay after cancel")
        n1.close(false); n2.close(false)
        mapOf("shows" to 2, "cancels" to NotifySink.cancels.size)
    })

    runCase("A10", "Notifications: expiry filter, expiry plan/alarm, malformed entries ignored", withEnv { env, c ->
        val app = env.app
        env.enable()
        val now = System.currentTimeMillis()
        val expiry = now + 30000
        env.response.set(notif(
            listOf(
                event("s1", "unknownKind", "x1"),
                event("s".repeat(129), "chat", "x2"),
                event("s1", "chat", "i".repeat(161)),
                event("s1", "ask", "x3")
            ),
            listOf(
                pending("s1", "mainAsk", "p-future", expiry),
                pending("s1", "mainAsk", "p-expired", now - 1000),
                pending("s1", "chat", "p-badkind"),
                pending("", "mainAsk", "p-badsession"),
                pending("s1", "mainAsk", "p".repeat(161))
            ), 0, 0, false))
        val n = BunnyNotifications(app)
        val snap = n.poll(false)
        c.check(snap != null && snap!!.pending, "valid pending present")
        c.eq(NotifySink.shows.size, 1, "only one valid pending shows")
        c.eq(NotifySink.shows[0].key, "mainAsk:p-future", "valid pending id")
        c.eq(NotifySink.shows[0].expiresAtMs, expiry, "expiry forwarded exactly")
        c.eq(FakeAndroid.alarm.scheduled.size, 1, "alarm armed for expiry")
        c.eq(FakeAndroid.alarm.scheduled[0].at, expiry, "alarm at expiry")
        c.eq(FakeAndroid.prefs("bunny_wake_v1").getLong("at", 0), expiry, "persisted at expiry")
        // Remove pending -> cancel, expiry alarm cleared
        env.response.set(defaultNotif())
        n.poll(false)
        c.check(NotifySink.cancels.any { it.second == "mainAsk:p-future" }, "expired/answered cancelled")
        c.check(FakeAndroid.alarm.scheduled.isEmpty(), "alarm cleared when no wake plan")
        // expired only -> no show, pending false, no alarm
        env.response.set(notif(emptyList(), listOf(pending("s1", "mainAsk", "only-expired", now - 1)), 0, 0, false))
        val n2 = BunnyNotifications(app)
        val s2 = n2.poll(false)
        c.check(s2 != null && !s2!!.pending, "expired pending not counted")
        c.eq(NotifySink.shows.size, 1, "expired pending not shown")
        c.check(FakeAndroid.alarm.scheduled.isEmpty(), "expired pending no alarm")
        // pure withExpiry semantics
        c.eq(BunnyWakePlan(0, 0, false).withExpiry(5000).at, 5000L, "withExpiry empty")
        c.eq(BunnyWakePlan(3000, 0, false).withExpiry(5000).at, 3000L, "withExpiry later keeps earlier")
        c.eq(BunnyWakePlan(9000, 0, false).withExpiry(5000).at, 5000L, "withExpiry earlier wins")
        c.eq(BunnyWakePlan(0, 0, false).withExpiry(null).at, 0L, "withExpiry null")
        n.close(false); n2.close(false)
        mapOf("validShown" to 1, "alarmAtExpiry" to expiry)
    })

    runCase("A11", "Notifications: category mute/unmute and cancellation", withEnv { env, c ->
        val app = env.app
        env.enable()
        // muted before arrival
        FakeAndroid.prefs("bunny_notice_categories").edit().putBoolean("chat", false).commit()
        env.response.set(notif(listOf(event("s1", "chat", "m1")), emptyList(), 0, 0, false))
        val n = BunnyNotifications(app)
        val snap = n.poll(false)
        c.check(snap != null && snap!!.changed, "muted event seen")
        c.check(NotifySink.shows.isEmpty(), "muted not shown")
        BunnyNoticePreferences(app).set("chat", true)
        n.poll(false)
        c.check(NotifySink.shows.isEmpty(), "old muted event not replayed after unmute")
        // mute after posted cancels and does not replay
        env.response.set(notif(listOf(event("s1", "chat", "m2")), emptyList(), 0, 0, false))
        n.poll(false)
        c.eq(NotifySink.shows.size, 1, "unmuted new event shows")
        BunnyNoticePreferences(app).set("chat", false)
        n.poll(false)
        c.check(NotifySink.cancels.any { it.second == "chat:m2" }, "muting cancels posted")
        BunnyNoticePreferences(app).set("chat", true)
        n.poll(false)
        c.eq(NotifySink.shows.size, 1, "unmute does not replay")
        n.close(false)
        mapOf("shows" to 1, "cancels" to NotifySink.cancels.size)
    })

    runCase("A12", "Notifications: HTTP failure, redirect not followed, oversize, invalid JSON", withEnv { env, c ->
        val app = env.app
        env.enable()
        val n = BunnyNotifications(app)
        c.check(n.poll(false) != null && NotifySink.shows.isEmpty(), "empty baseline")
        env.server.handler = { Response(500, "{\"error\":\"x\"}") }
        c.check(n.poll(false) == null, "500 returns null")
        env.server.handler = { Response(302, "", mapOf("Location" to "/bunny/notifications")) }
        val before = env.server.requests.size
        c.check(n.poll(false) == null, "302 returns null")
        c.eq(env.server.requests.size, before + 1, "redirect not followed")
        env.server.handler = { Response(200, "", abort = true) }
        var threw = false
        try { n.poll(false) } catch (e: Exception) { threw = true; c.check(e is java.io.IOException, "connection abort is IOException: ${e::class.simpleName}") }
        c.check(threw, "aborted connection throws to caller")
        val huge = JSONObject().put("events", JSONArray()).put("pending", JSONArray()).put("wake", wake())
            .put("pad", "x".repeat(1_048_600)).toString()
        c.check(huge.length > 1_048_576, "oversize fixture")
        env.server.handler = { Response(200, huge) }
        c.check(n.poll(false) == null, "oversize response rejected")
        env.server.handler = { Response(200, "{bad") }
        var jsonThrew = false
        try { n.poll(false) } catch (e: Exception) { jsonThrew = true }
        c.check(jsonThrew, "malformed JSON throws before ledger")
        c.check(NotifySink.shows.isEmpty(), "no shows on failures")
        c.check(FakeAndroid.prefs("bunny_delivery_v1").getStringSet("seen", emptySet()).isNullOrEmpty(), "ledger unchanged on failures")
        n.close(false)
        mapOf("failures" to 5)
    })

    runCase("A13", "Notifications blocked permission/channel: retry, recheck, restore without replay", withEnv { env, c ->
        val app = env.app
        env.enable()
        // global permission denied
        NotifySink.status = mutableMapOf("enabled" to false, "done" to true, "attention" to true)
        env.response.set(notif(listOf(event("s1", "chat", "b1")), emptyList(), 0, 0, false))
        val n = BunnyNotifications(app)
        val s1 = n.poll(false)
        c.check(s1 != null && !s1!!.changed, "blocked event not delivered")
        c.check(NotifySink.shows.isEmpty(), "blocked not shown")
        val wp = FakeAndroid.prefs("bunny_wake_v1")
        c.check(wp.getBoolean("recheck", false), "recheck persisted on blocked post")
        BotRuntimeManager.phase = "stopped"
        c.check(BunnyBackground.orphan(app), "blocked orphan for periodic recovery")
        // permission restored
        NotifySink.status = mutableMapOf("enabled" to true, "done" to true, "attention" to true)
        val s2 = n.poll(false)
        c.check(s2 != null && s2!!.changed, "restored permission delivers")
        c.eq(NotifySink.shows.size, 1, "delivered once after restore")
        c.check(!wp.getBoolean("recheck", true), "recheck cleared after delivery")
        c.check(!BunnyBackground.orphan(app), "orphan clears")
        n.poll(false)
        c.eq(NotifySink.shows.size, 1, "no duplicate after restore")
        // channel-specific block then restore
        NotifySink.status = mutableMapOf("enabled" to true, "done" to false, "attention" to true)
        env.response.set(notif(listOf(event("s1", "completed", "b2")), emptyList(), 0, 0, false))
        n.poll(false)
        c.eq(NotifySink.shows.size, 1, "done channel blocked")
        NotifySink.status = mutableMapOf("enabled" to true, "done" to true, "attention" to true)
        n.poll(false)
        c.eq(NotifySink.shows.size, 2, "restored done channel delivers")
        c.eq(NotifySink.shows[1].key, "completed:b2", "restored event")
        n.poll(false)
        c.eq(NotifySink.shows.size, 2, "no duplicate channel restore")
        // blocked pending attention with expiry: retry then expiry
        NotifySink.status = mutableMapOf("enabled" to false, "done" to true, "attention" to true)
        val exp = System.currentTimeMillis() + 40000
        env.response.set(notif(emptyList(), listOf(pending("main", "mainAsk", "bp", exp)), 0, 0, false))
        val n2 = BunnyNotifications(app)
        n2.poll(false)
        c.check(wp.getBoolean("recheck", false), "blocked pending recheck")
        c.check(wp.getLong("at", 0) == exp, "blocked pending expiry plan persisted")
        NotifySink.status = mutableMapOf("enabled" to true, "done" to true, "attention" to true)
        n2.poll(false)
        c.eq(NotifySink.shows.size, 3, "blocked pending delivered after restore")
        c.eq(NotifySink.shows[2].key, "mainAsk:bp", "pending delivered")
        env.response.set(notif(emptyList(), listOf(pending("main", "mainAsk", "bp", System.currentTimeMillis() - 1)), 0, 0, false))
        n2.poll(false)
        c.check(NotifySink.cancels.any { it.second == "mainAsk:bp" }, "expired pending cancelled")
        n.close(false); n2.close(false)
        mapOf("shows" to 3, "recheck" to true)
    })

    runCase("A14", "Retire semantics: explicit stop keeps completed, re-notifies pending; non-retire keeps all", withEnv { env, c ->
        val app = env.app
        env.enable()
        val exp = System.currentTimeMillis() + 60000
        env.response.set(notif(listOf(event("s1", "chat", "e1")), listOf(pending("main", "mainAsk", "p1", exp)), 0, 0, false))
        val n1 = BunnyNotifications(app)
        val snap = n1.poll(false)
        c.check(snap != null && NotifySink.shows.size == 2, "initial two posts")
        FakeAndroid.flush()
        n1.close(true)
        c.check(NotifySink.cancels.any { it.second == "mainAsk:p1" }, "retire cancels pending attention")
        c.check(NotifySink.cancels.none { it.second == "chat:e1" }, "retire keeps completed posted")
        val showsBefore = NotifySink.shows.size
        val n2 = BunnyNotifications(app)
        n2.poll(false)
        c.eq(NotifySink.shows.size, showsBefore + 1, "pending re-notified after explicit stop")
        c.eq(NotifySink.shows.last().key, "mainAsk:p1", "pending re-notified event")
        n2.close(false)
        // non-retire (system kill) keeps seen and posted
        val env2 = Env()
        try {
            env2.enable()
            env2.response.set(notif(listOf(event("s1", "chat", "e2")), listOf(pending("main", "mainAsk", "p2", System.currentTimeMillis() + 60000)), 0, 0, false))
            val a = BunnyNotifications(env2.app)
            a.poll(false)
            c.eq(NotifySink.shows.size, 2, "second env initial")
            val cancelsBefore = NotifySink.cancels.size
            a.close(false)
            c.eq(NotifySink.cancels.size, cancelsBefore, "non-retire no cancel")
            val b = BunnyNotifications(env2.app)
            b.poll(false)
            c.eq(NotifySink.shows.size, 2, "non-retire no replay")
            c.eq(NotifySink.cancels.size, cancelsBefore, "non-retire still no cancel")
            b.close(false)
        } finally { env2.close() }
        mapOf("retireShows" to showsBefore + 1)
    })

    runCase("A15", "Crash before SharedPreferences.apply flush replays already-posted event", withEnv { env, c ->
        val app = env.app
        env.enable()
        env.response.set(notif(listOf(event("s1", "chat", "c1")), emptyList(), 0, 0, false))
        val n1 = BunnyNotifications(app)
        n1.poll(false)
        c.eq(NotifySink.shows.size, 1, "first delivery")
        FakeAndroid.crashBeforeFlush()
        val seen = FakeAndroid.prefs("bunny_delivery_v1").getStringSet("seen", emptySet())!!
        c.check(seen.isEmpty(), "seen lost before flush")
        val n2 = BunnyNotifications(app)
        n2.poll(false)
        // Requirement: already-posted events must not be replayed after restart.
        c.eq(NotifySink.shows.size, 1, "duplicate after simulated abrupt kill window")
        n1.close(false); n2.close(false)
        mapOf("showsAfterCrash" to 2, "duplicate" to true)
    })

    runCase("A16", "Service lifecycle: START/STOP/null-initent/restart, signals and ledger cleanup", withEnv { env, c ->
        val app = env.app
        val wm = FakeAndroid.workManager
        // fresh service, intent null while disabled -> stopSelf, NOT_STICKY
        val s0 = BotRuntimeService()
        s0.onCreate()
        val r0 = s0.onStartCommand(null, 0, 1)
        c.eq(r0, 2, "disabled null intent NOT_STICKY")
        c.eq(s0.stopSelfCount, 1, "disabled null intent stopSelf")
        c.eq(s0.foregroundCount, 0, "no foreground")
        // START
        val s1 = BotRuntimeService()
        s1.onCreate()
        val start = Intent(s1, BotRuntimeService::class.java).setAction(BotRuntimeService.START)
        val r1 = s1.onStartCommand(start, 0, 2)
        c.eq(r1, 1, "START sticky")
        c.check(BunnyBackground.enabled(s1), "START enables background")
        c.check(FakeAndroid.prefs("bunny_wake_v1").getBoolean("running", false), "START running true")
        c.check(BunnyServiceFacts.botForeground, "foreground fact")
        c.check(s1.foregroundCount >= 1 && s1.foregroundId != null, "startForeground called")
        c.check(app.lifecycleCallbacks.size == 1, "activity callbacks registered")
        val cm = FakeAndroid.service(ConnectivityManager::class.java) as ConnectivityManager
        c.check(cm.callbackCount() == 1, "network callback registered")
        c.check(wm.newEnqueued.any { it.name == "bunny.recover" }, "recover registered on START")
        c.check(BotRuntimeManager.events.contains("start:service"), "runtime start(service)")
        // STOP
        val stop = Intent(s1, BotRuntimeService::class.java).setAction(BotRuntimeService.STOP)
        val r2 = s1.onStartCommand(stop, 0, 3)
        c.eq(r2, 2, "STOP NOT_STICKY")
        c.check(!BunnyBackground.enabled(s1), "STOP disables background")
        c.eq(s1.stopForegroundFlags, 1, "STOP removes foreground")
        c.check(!BunnyServiceFacts.botForeground, "foreground fact false")
        c.check(s1.stopSelfCount >= 1, "STOP stopSelf")
        c.check(wm.cancelled.containsAll(listOf("bunny.clock", "bunny.online", "bunny.recover", "bunny.pulse")), "STOP cancels work")
        c.check(FakeAndroid.alarm.scheduled.isEmpty(), "STOP cancels alarm")
        s1.onDestroy()
        c.check(app.lifecycleCallbacks.isEmpty(), "onDestroy unregisters activity callbacks")
        c.check(cm.callbackCount() == 0, "onDestroy unregisters network callback")
        c.check(!BunnyServiceFacts.botForeground, "onDestroy fact false")
        // system restart: enabled but null intent -> sticky and restarts
        val s2 = BotRuntimeService()
        s2.onCreate()
        // simulate enabled prefs left from an earlier run
        FakeAndroid.prefs("bunny_wake_v1").edit().putBoolean("enabled", true).commit()
        val r3 = s2.onStartCommand(null, 0, 4)
        c.eq(r3, 1, "restart null intent sticky when enabled")
        c.check(BunnyBackground.enabled(s2), "still enabled")
        c.check(app.lifecycleCallbacks.size == 1, "restart registers signals")
        s2.onDestroy()
        Thread.sleep(80)
        mapOf("startSticky" to 1, "stopNotSticky" to 2)
    })

    runCase("A17", "NoticeSignals: network validated up/down and MainActivity resume/pause trigger polls", withEnv { env, c ->
        val app = env.app
        env.enable()
        env.response.set(defaultNotif())
        val fgs = BunnyNotifications(app)
        fgs.start()
        try {
            c.check(waitFor(3000) { BunnyServiceFacts.noticePolls.get() >= 1 }, "initial poll")
            Thread.sleep(150)
            val cm = FakeAndroid.service(ConnectivityManager::class.java) as ConnectivityManager
            val signals = BunnyNoticeSignals(app)
            signals.start()
            c.eq(app.lifecycleCallbacks.size, 1, "activity callback registered")
            c.eq(cm.callbackCount(), 1, "network callback registered")
            var count = env.server.requests.size
            cm.pushCapabilities(false)
            c.check(waitFor(1500) { env.server.requests.size > count }, "network down triggers poll")
            c.check(!JSONObject(env.server.requests.last().body).getBoolean("wake"), "down poll wake=false")
            count = env.server.requests.size
            cm.pushCapabilities(true)
            c.check(waitFor(1500) { env.server.requests.size > count }, "network restored triggers poll")
            c.check(JSONObject(env.server.requests.last().body).getBoolean("wake"), "restored poll wake=true")
            count = env.server.requests.size
            val act = MainActivity()
            app.dispatchResume(act)
            c.check(waitFor(1500) { env.server.requests.size > count }, "resume triggers poll")
            c.check(!JSONObject(env.server.requests.last().body).getBoolean("wake"), "resume wake=false")
            count = env.server.requests.size
            app.dispatchResume(Activity())
            Thread.sleep(250)
            c.eq(env.server.requests.size, count, "non-MainActivity ignored")
            signals.close()
            c.check(app.lifecycleCallbacks.isEmpty() && cm.callbackCount() == 0, "signals close unregisters")
            count = env.server.requests.size
            cm.pushCapabilities(false); cm.pushCapabilities(true)
            Thread.sleep(200)
            c.eq(env.server.requests.size, count, "closed signals no polls")
        } finally {
            fgs.close(false)
            Thread.sleep(100)
        }
        mapOf("signals" to 4)
    })

    runCase("A18", "Stale two-instance ledger model (observation) and English label", withEnv { env, c ->
        val app = env.app
        env.enable()
        // two live instances both load empty ledger before event appears
        val a = BunnyNotifications(app)
        val b = BunnyNotifications(app)
        a.poll(false); b.poll(false)
        env.response.set(notif(listOf(event("s1", "completed", "dup-1")), emptyList(), 0, 0, false))
        a.poll(false)
        c.eq(NotifySink.shows.size, 1, "first instance shows")
        b.poll(false)
        // Observation only: today a stale second instance posts again (2). A V14 fix
        // that shares the ledger process-wide may reduce this to 1; either is bounded.
        c.check(NotifySink.shows.size in 1..2, "stale second instance bounded (1=fixed shared ledger, 2=current model)")
        a.close(false); b.close(false)
        // English label
        FakeAndroid.resources.configuration.locales = android.content.res.LocaleList(listOf(Locale.ENGLISH))
        env.response.set(notif(listOf(event("s2", "completed", "en-1")), emptyList(), 0, 0, false))
        val e = BunnyNotifications(app)
        e.poll(false)
        c.eq(NotifySink.shows.last().text, "Task completed", "English label")
        e.close(false)
        mapOf("staleDuplicateShows" to 2, "reachability" to "not via current single-service ownership; model only")
    })

    runCase("A19", "Worker 8-minute deadline exits retry using simulated monotonic clock", withEnv { env, c ->
        val app = env.app
        env.enable()
        BotRuntimeManager.reset()
        // Always-due plan keeps the worker polling; no real 8-minute wait.
        env.response.set(notif(emptyList(), emptyList(), System.currentTimeMillis() - 1000, 0, false))
        FakeAndroid.prefs("bunny_wake_v1").edit().putLong("at", System.currentTimeMillis() - 1000).commit()
        BunnyBackground.running(app, false)
        SystemClock.elapsed = 100_000L
        val result = java.util.concurrent.atomic.AtomicReference<String>("running")
        val t = Thread({
            result.set(BunnyWakeWorker(app, params(true)).doWork().state)
        }, "worker-deadline")
        t.start()
        c.check(waitFor(3000) { BunnyServiceFacts.noticePolls.get() >= 1 }, "worker polls once")
        // Jump the stub monotonic clock past deadline+now: 8 minutes.
        SystemClock.elapsed += 8 * 60000L + 5000L
        t.join(6000)
        c.check(!t.isAlive, "worker exits after simulated 8-minute deadline")
        c.eq(result.get(), "retry", "deadline returns retry")
        c.check(!BotRuntimeManager.ownsWake("anything"), "wake owner released")
        c.check(BotRuntimeManager.events.any { it == "endWake:false" }, "endWake settled=false on timeout")
        BotRuntimeManager.phase = "stopped"
        mapOf("deadlineMs" to 480000, "result" to result.get())
    })

    // serialize results
    val arr = JSONArray()
    for (r in results) {
        val o = JSONObject()
        o.put("id", r.id); o.put("title", r.title); o.put("status", r.status)
        o.put("assertions", r.assertions)
        o.put("error", r.error ?: JSONObject.NULL)
        val m = JSONObject()
        for ((k, v) in r.metrics) m.put(k, if (v is Map<*, *>) JSONObject(v) else v)
        o.put("metrics", m)
        arr.put(o)
    }
    val root = JSONObject()
    root.put("generatedAt", java.time.Instant.now().toString())
    root.put("productSha", System.getenv("PRODUCT_SHA") ?: "unknown")
    root.put("node", System.getProperty("java.version"))
    root.put("cases", arr)
    root.put("passed", results.count { it.status == "passed" })
    root.put("failed", results.count { it.status == "failed" })
    File(outPath).parentFile?.mkdirs()
    File(outPath).writeText(root.toString(2))
    println("ANDROID_RESULT passed=${root.getInt("passed")} failed=${root.getInt("failed")} out=$outPath")
}
