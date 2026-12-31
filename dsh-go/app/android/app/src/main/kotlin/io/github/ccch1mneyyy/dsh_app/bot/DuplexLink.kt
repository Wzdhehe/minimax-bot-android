// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import android.app.Activity
import android.os.*
import io.flutter.plugin.common.MethodChannel
import io.github.ccch1mneyyy.dsh_app.bot.duplex.engine.*
import java.util.UUID
import java.util.concurrent.Executors
import org.json.*

private typealias Fields = Map<*, *>
private typealias Reply = MethodChannel.Result
private fun reject(r: Reply) = r.success(mapOf("failed" to true))
private val mainThread by lazy { Handler(Looper.getMainLooper()) }
private val reader = Executors.newSingleThreadExecutor()

/** A visible Android start leases the service. A subsequent overlay click starts billing. */
internal object DuplexLink {
    private var bus: MethodChannel? = null
    private var active: OmniPort? = null
    private var lease: DuplexService.Ticket? = null
    private var window = ""
    fun pageChanged(id: String, restricted: Boolean) {
        active?.takeIf { it.req.sessionId == id }?.pageChanged(restricted)
    }

    fun attach(channel: MethodChannel) {
        bus = channel
        DuplexRuntime.create = { request ->
            check(active == null && prepared(request.sessionId))
            OmniPort(channel, request, requireNotNull(lease)) { active = null }.also { active = it }
        }
    }

    fun detach(channel: MethodChannel) {
        if (bus !== channel) return
        disarm(window)
        bus = null
        DuplexRuntime.create = null
    }

    fun disarm(id: String) {
        if (id != window) return
        window = ""
        active?.close()
        lease?.cancel()
        lease = null
    }

    fun prepared(id: String) = window == id && lease?.ready() == true

    fun prepare(a: Activity, id: String, reply: (Boolean) -> Unit) {
        if (active != null) return reply(false)
        disarm(window)
        window = id
        var answered = false
        fun finish(ok: Boolean) {
            if (!answered) { answered = true; reply(ok) }
        }
        try {
            lease = DuplexService.userStart(a, { finish(window == id) }, {
                finish(false)
                // Expiry or notification stop during recovery has no live engine
                // to publish CLOSED. Retire the waiting port explicitly.
                if (window == id) active?.leaseLost()
            })
        } catch (_: Exception) { finish(false) }
    }

    // Ordinary Skydive shares only the policy adapter, never the media port.
    private fun ordinary(method: String, a: Fields, reply: Reply) {
        val p = SkyNavigation.policy
        if (p == null) {
            if (method == "skyCapabilities") return reply.success(mapOf("navigation" to false))
            return reject(reply)
        }
        val s = p.session(a["sessionId"] as String) ?: return reject(reply)
        check(!SkydiveBridge.duplex && s.profile == null && s.matches(a) && s.ready(forGrant = method == "skyCapabilities") &&
            s.samePage(a) && SkyNavigation.safe(s,p))
        if (method == "skyCapabilities") return reply.success(mapOf("navigation" to true))
        check(method == "skySwitch")
        val cmd = a["commandId"] as String
        val dest = a["destination"] as String
        val remaining = (a["remainingMs"] as Number).toLong()
        val until = SystemClock.elapsedRealtime() + remaining
        if (remaining !in 1L..30000L || dest == s.target || s.offered?.get("destination") != dest ||
            !SkyNavigation.permits(p,s,dest) || BunnyPhoneHost.busy())
            return reply.success(mapOf("commandId" to cmd, "status" to "stale"))
        val status = s.handoff(a,cmd)
        if (status != "stopped") return reply.success(mapOf("commandId" to cmd, "status" to status))
        check(s.fence.activate(cmd))
        navigate(p,s,dest,until,{ s.matches(a) && s.fence.executing() }) { ok ->
            val arrival = if (ok) runCatching { s.proof(a) }.getOrNull() else null
            reply.success(mapOf("commandId" to cmd,"status" to if (arrival?.get("ready")==true) "stopped" else "unknown",
                "arrival" to arrival?.plus("foreground" to dest)))
        }
    }

    fun dispatch(channel: MethodChannel, args: Fields, reply: Reply) {
        if (channel === bus && active == null && args["method"] in listOf("skyCapabilities","skySwitch")) {
            try { ordinary(args["method"] as String,args["payload"] as Fields,reply) }
            catch (_: Exception) { reject(reply) }
            return
        }
        val port = active
        if (channel !== bus || port == null || args["attempt"] != port.id) return reject(reply)
        try {
            port.dispatch(args["method"] as String, args["payload"] as Fields, reply)
        } catch (_: Exception) { reject(reply); port.stopIfUnsafe() }
    }
}

private fun navigate(p: SkyAppPolicy, s: SkydiveBridge.Session, dest: String, deadline: Long,
                     scoped: () -> Boolean, bind: ((() -> Unit) -> Unit)? = null,
                     done: (Boolean) -> Unit) {
    val source = s.targetId
    var finished = false
    lateinit var timeout: Runnable
    fun current() = !finished && !s.paused && scoped() && SystemClock.elapsedRealtime() < deadline &&
        SkyNavigation.permits(p,s,dest)
    check(!s.paused && s.target != dest && SkyNavigation.safe(s,p) && s.fence.begin())
    val completion = s.completion()
    fun finish(result: Boolean) {
        if (finished) return
        val ok = runCatching { result && current() && s.target == dest && s.targetId != source &&
            SkyNavigation.safe(s,p) }.getOrDefault(false)
        finished = true
        mainThread.removeCallbacks(timeout)
        completion.finish()
        done(ok)
    }
    timeout = Runnable { finish(false) }
    bind?.invoke { finish(false) }
    if (!mainThread.postDelayed(timeout, (deadline-SystemClock.elapsedRealtime()).coerceAtLeast(1L)))
        return finish(false)
    try { if (!current()) return finish(false)
        p.switchApp(s.id,source,dest,deadline,::current,::finish) }
    catch (_: Exception) { finish(false) }
}

private class OmniPort(
    val channel: MethodChannel, val req: DuplexRequest,
    val lease: DuplexService.Ticket, val release: () -> Unit,
) : DuplexPort {
    val id = UUID.randomUUID().toString()
    private val owner = requireNotNull(SkydiveBridge.duplexOwner(req.sessionId))
    private val policy = SkyNavigation.policy
    @Volatile private var dead = false
    @Volatile private var generation = 0
    private var session = ""
    private var run = ""
    private var audio = false
    private var sound = false
    private var mic = true
    private var connection: Duplex? = null
    private var opening: Reply? = null
    private var pending: Pair<Fields, Reply>? = null
    private var approved: Fields? = null
    private var deadline = 0L
    private var pendingUntil = 0L
    private var transfer: Fields? = null
    private var transferUntil = 0L
    private var index = 0
    private var turn = 0L
    private var sequence = 0L
    private var caption = ""
    private var gesture: Fields? = null
    private var grantId: String? = null
    private var approvalTimer: Runnable? = null
    private var action: DuplexAction? = null
    private var cancelNavigation: (() -> Unit)? = null
    private var lastApp = owner.target
    private var confirmation: Pair<String, Fields>? = null

    private fun scope() = mapOf("sessionId" to session,"runId" to run)
    private fun safe() = !dead && owner.accessState == SkyAccess.AVAILABLE && req.stillCurrent() &&
        (policy != null || (owner.target == req.target && owner.targetId == req.targetId)) &&
        SkyNavigation.safe(owner,policy)
    fun leaseLost() = fail(DuplexPhase.CLOSED)
    fun stopIfUnsafe() {
        if (!dead && !runCatching { safe() }.getOrDefault(false)) revoke()
    }

    fun pageChanged(restricted: Boolean) {
        if (dead) return
        if (restricted || SkydiveBridge.page() == null) return revoke()
        lastApp = owner.target
        resetApproval()
        stopIfUnsafe()
    }

    // No labels, package name, pixels or tool payload on this path. Closing is
    // synchronous; neither Flutter nor the Node poll loop is a safety fence.
    private fun revoke(state: SkyAccess? = null) {
        if (dead) return
        // Prefer the bridge's exact reason. If the engine loses its grant
        // first, classify only the last known app without reading the new page.
        val denial = state ?: if (runCatching {
            lastApp in BunnyPhoneHost.blocked(owner.service)
        }.getOrDefault(false)) SkyAccess.BLOCKED else SkyAccess.PROTECTED
        runCatching {
            channel.invokeMethod("event", scope() + mapOf("attempt" to id, "screen" to denial.denial(),
                "allowed" to emptyList<String>(),
                "event" to mapOf("type" to "session.closed", "reason" to "revoked")))
        }
        fail(DuplexPhase.RESTRICTED)
    }
    private fun screen(): Map<String,Any> {
        check(safe())
        val root = requireNotNull(owner.service.rootInActiveWindow)
        check(root.packageName?.toString() == owner.target)
        val rotation = owner.service.getSystemService(android.view.WindowManager::class.java)!!.defaultDisplay.rotation * 90
        return mapOf("targetId" to owner.targetId, "app" to owner.target, "foreground" to owner.target,
            "version" to owner.page, "pageId" to "${owner.page}:${root.windowId}", "rotation" to rotation)
    }

    private fun envelope(destination: String? = null): Map<String,Any> {
        val allowed = mutableListOf(owner.target)
        if (policy != null && destination != null && SkyNavigation.permits(policy,owner,destination))
            allowed.add(destination)
        return scope() + mapOf("screen" to (screen() + SkyAccess.AVAILABLE.denial()), "allowed" to allowed)
    }
    private fun destination(command: Any?): String? {
        val params = (command as? Fields)?.get("params") as? Fields ?: return null
        return (params["target"] as? String)?.takeIf { params["op"] == "switch_app" }
    }
    private fun same(frame: Any?): Boolean {
        val map = frame as? Fields ?: return false
        if (map["protected"] == true || map["blocked"] == true) return false
        return screen().all { (k,v) -> k == "foreground" || v.toString() == map[k]?.toString() }
    }
    private fun answer(r: Reply, value: Any, target: String? = null) = r.success(envelope(target) + ("value" to value))
    private fun notify(method: String, fields: Map<String,Any?> = emptyMap()) {
        val token = generation
        val eventRun = run
        fun lost() {
            if (!dead && generation == token && run == eventRun) fail()
        }
        channel.invokeMethod(method, fields + ("attempt" to id), object : Reply {
            override fun success(result: Any?) { if (result != true) lost() }
            override fun error(code: String,message: String?,details: Any?) = lost()
            override fun notImplemented() = lost()
        })
    }
    private fun fail(reason: DuplexPhase = DuplexPhase.ERROR) {
        if (dead) return
        try { req.phase(reason) } finally { close() }
    }
    private fun event(type: String, data: Map<String,Any?>, destination: String? = null) {
        val attrs = if (type == "response.tool_call.done") envelope(destination) else scope()
        notify("event", attrs + ("event" to (data + ("type" to type))))
    }

    override fun start(generateAudio: Boolean) {
        owner.onRevoked = ::revoke
        audio = generateAudio
        sound = audio
        lease.keepAlive = true
        req.phase(DuplexPhase.CONNECTING)
        notify("begin",mapOf("navigation" to (policy != null)))
    }
    override fun microphone(enabled: Boolean) { mic = enabled; lease.microphone(enabled) }
    override fun playback(enabled: Boolean) { sound = enabled; connection?.mute(!enabled) }
    override fun pauseActions(paused: Boolean) {
        resetApproval()
        if (paused) BunnyPhoneHost.haltBatch()
        else req.phase(DuplexPhase.LISTENING)
    }
    override fun close() {
        if (dead) return
        dead = true
        owner.onRevoked = null
        generation++
        release()
        runCatching { cancelNavigation?.invoke() }
        runCatching { action?.finish(null) }
        runCatching { resetApproval() }
        runCatching { opening?.let(::reject) }
        opening = null
        BunnyPhoneHost.haltBatch()
        try { lease.cancel() } finally {
            channel.invokeMethod("end",mapOf("attempt" to id))
        }
    }

    private fun open(a: Fields, r: Reply) {
        check(opening == null && lease.ready() && connection == null)
        session = a["sessionId"] as String
        run = a["runId"] as String
        val system = ((a["init"] as Fields)["payload"] as Fields)["system"] as Fields
        // No browser lease on this channel. Only Android policy may enable navigation.
        val tools = JSONArray()
        for (entry in system["tools"] as List<*>) {
            val tool = JSONObject(entry as Fields)
            val fn = tool.getJSONObject("function")
            when (fn.getString("name")) {
                "browser" -> continue
                "mobile_batch" -> if (policy == null) {
                    fn.put("description",fn.getString("description").replace(Regex("switch_app .*?switching[.] "), ""))
                    val ops = fn.getJSONObject("parameters").getJSONObject("properties")
                        .getJSONObject("steps").getJSONObject("items").getJSONObject("properties").getJSONObject("op")
                    val values = ops.getJSONArray("enum")
                    ops.put("enum",JSONArray((0 until values.length()).map { values.getString(it) }.filter { it != "switch_app" }))
                }
            }
            tools.put(tool)
        }
        val setup = Setup(JSONArray(system["segments"] as List<*>),tools,audio)
        val token = ++generation
        opening = r
        reader.execute {
            val key = runCatching { req.credential() }.getOrNull()
            mainThread.post {
                if (!dead && token == generation) try {
                    if (!safe()) return@post revoke()
                    if (key.isNullOrBlank()) return@post fail(DuplexPhase.KEY)
                    connection = lease.begin(routedWindow(token),setup,key,listener(token))
                    if (!mic) lease.microphone(false)
                    if (!sound) connection?.mute(true)
                } catch (_: Exception) { fail() }
            }
        }
    }

    // Rebind captures, never the socket. A queued frame retains its own
    // revocable target proof until the engine's final enqueue check.
    private fun routedWindow(token: Int) = object : WindowGrant {
        override fun valid() = runCatching { token == generation && safe() &&
            owner.service.canCaptureWindow() && BunnyPhoneHost.service === owner.service }.getOrDefault(false)
        override fun capture(profile: Profile): Frame? {
            if (!valid()) return null
            val page = SkydiveBridge.page() ?: return null
            fun bound() = !dead && !owner.dead && generation == token &&
                SkyNavigation.policy === policy && BunnyPhoneHost.service === owner.service &&
                SkydiveBridge.page() === page
            val grant = owner.service.duplexWindow(page.app) { bound() && valid() }
            val frame = grant.capture(profile) ?: return null
            // Content events may repeat during capture/OCR. The grant compares
            // labels and bounds again after capture. Fence changes after that
            // snapshot without weakening page identity during capture.
            val revision = owner.page
            return frame.scoped { bound() && owner.page == revision }
        }
    }

    private fun listener(token: Int) = object : Events {
        private val announced = java.util.concurrent.atomic.AtomicBoolean()
        fun post(block: () -> Unit) {
            if (dead || generation != token) return
            mainThread.post {
                if (!dead && generation == token) try { block() } catch (_: Exception) { fail() }
            }
        }
        override fun state(value: Stats) {
            if (value.phase == Phase.LIVE) {
                if (!announced.compareAndSet(false, true)) return
                post {
                    val result = opening ?: return@post
                    answer(result,true)
                    opening = null
                    req.phase(DuplexPhase.LISTENING)
                }
            } else if (value.phase == Phase.CLOSED) post {
                if (value.terminal in setOf("scope_lost","capture_denied","input_revoked","screen_off")) revoke()
                else if (opening != null || value.terminal !in setOf("timeout","context_exhausted","disconnected"))
                    fail(DuplexPhase.failure(value.terminal))
                else {
                    req.phase(DuplexPhase.RECOVERING)
                    event("session.closed",mapOf("reason" to if (value.terminal=="disconnected") "network_lost" else value.terminal))
                }
            }
        }
        override fun tool(id: String, name: String, arguments: JSONObject) {
            val source = owner.targetId
            val sourcePage = owner.page
            val args = arguments.toString()
            val step = arguments.optJSONArray("steps")?.optJSONObject(0)
            val dest = if (name=="mobile_batch" && step?.optString("op")=="switch_app") step.optString("target") else null
            post {
                if (owner.targetId != source || owner.page != sourcePage) {
                    connection?.result(id,"Screen changed. Observe again.")
                    return@post
                }
                event("response.tool_call.done", mapOf("tool_call_id" to id,
                "call" to mapOf("name" to name,"arguments" to args)),dest) }
        }
        override fun subtitle(delta: String) = post {
            caption = (caption+delta).takeLast(4096)
            req.spoken("response.spoken.delta",turn,sequence++,delta)
        }
        override fun spokenEnd(reason: String, replacement: String?) = post {
            if (reason=="turn_eos") {
                val text = replacement?.takeIf { it.isNotBlank() } ?: caption
                req.spoken("turn_eos",turn++,sequence,text)
                event("response.spoken.delta",mapOf("steps" to listOf(mapOf("kind" to "text","text" to text.takeLast(320)))))
                sequence = 0
                caption = ""
            }
        }
        override fun metric(kv: Long) = post {
            event("response.unit.committed",mapOf("kv_cache_length" to kv))
        }
    }

    private fun review(cmd: String? = null, question: String = "") {
        req.review(mapOf("sessionId" to owner.id,"runId" to "", "revision" to 0L,
            "approval" to cmd?.let { mapOf("commandId" to it,"op" to "phone_flow","question" to question) }))
    }

    private fun cancelApprovalTimer() {
        approvalTimer?.let(mainThread::removeCallbacks)
        approvalTimer = null
    }

    private fun resetApproval() {
        cancelApprovalTimer()
        pending?.second?.let(::reject)
        pending = null
        approved = null
        transfer = null
        grantId = null
        gesture = null
        confirmation = null
        if (!dead) review()
    }

    override fun answer(command: String, allow: Boolean) {
        val local = confirmation
        if (local != null && command == "confirm-"+local.first) {
            confirmation = null
            review()
            if (allow && !owner.paused && runCatching { same(local.second) }.getOrDefault(false))
                notify("confirm",envelope()+("observation" to local.first))
            return
        }
        val pair = pending ?: return
        val (a,r) = pair
        if (command != a["commandId"]) return
        val dest = destination((a["batch"] as? List<*>)?.singleOrNull())
        val ok = runCatching {
            allow && !owner.paused && pendingUntil > SystemClock.elapsedRealtime() && same(a["frame"]) &&
                (dest == null || (policy != null && SkyNavigation.permits(policy,owner,dest)))
        }.getOrDefault(false)
        cancelApprovalTimer()
        pending = null
        review()
        if (ok && a["batch"] == null) {
            transfer = a
            transferUntil = pendingUntil
        } else if (ok) {
            approved = a
            deadline = pendingUntil
            index = 0
        }
        try { answer(r,ok,dest) } catch (_: Exception) { reject(r); fail() }
    }

    fun dispatch(method: String,a: Fields,r: Reply) {
        if (method == "emergencyStop") { r.success(emptyMap<String,Any>()); fail(); return }
        check(safe())
        if (method == "open") return open(a,r)
        check(a["sessionId"] == session && a["runId"] == run)
        when (method) {
            "stop" -> {
                generation++
                resetApproval()
                BunnyPhoneHost.haltBatch()
                connection?.close()
                connection = null
                caption = ""; turn++; sequence = 0
                answer(r,if (action == null && cancelNavigation == null) "stopped" else "unknown")
            }
            "send" -> {
                val msg = a["message"] as Fields
                val content = msg["content"] as String
                val socket = requireNotNull(connection)
                val sent = when (msg["type"]) {
                    "input.tool_result" -> socket.result(msg["tool_call_id"] as String,content)
                    "input.standalone_event" -> socket.external(msg["event_id"] as String,content)
                    else -> false
                }
                if (sent && !owner.paused && pending == null) {
                    val obj = runCatching { JSONObject(content) }.getOrNull()
                    val observed = obj?.optJSONObject("observed") ?: obj
                    if (observed != null && observed.optBoolean("ok") && observed.optBoolean("confirmation")) {
                        val key = observed.optString("observation")
                        val frame = screen()
                        if (key.isNotBlank() && frame.all { (k,v) -> k == "foreground" || observed.optString(k)==v.toString() }) {
                            confirmation = key to frame
                            review("confirm-"+key,"请核对当前页面和上一步结果，确认后继续未完成的操作。")
                        }
                    }
                }
                answer(r,sent)
            }
            "observe" -> {
                check(same(a["frame"]))
                val token = generation
                val app = owner.target
                val scopeRun = run
                reader.execute {
                    val text = runCatching { check(token == generation && same(a["frame"])); owner.service.duplexLabels(app) }.getOrNull()
                    mainThread.post {
                        try {
                            check(token == generation && scopeRun == run && same(a["frame"]))
                            answer(r,requireNotNull(text))
                        } catch (_: Exception) { reject(r) }
                    }
                }
            }
            "approve" -> {
                if (owner.paused || pending != null) return answer(r,false)
                val frame = a["frame"] ?: screen()
                check(same(frame))
                val cmd = a["commandId"] as String
                val questions = (a["batch"] as? List<*>)?.joinToString("\n") {
                    (it as Fields)["question"] as? String ?: error("question")
                } ?: "任务变更 · ${a["action"]} ${a["goal"] ?: ""}"
                val dest = destination((a["batch"] as? List<*>)?.singleOrNull())
                if (dest != null && (policy == null || !SkyNavigation.permits(policy,owner,dest))) return answer(r,false)
                val ms = (a["remainingMs"] as Number).toLong().coerceAtMost(29000)
                if (ms <= 0L) return answer(r,false)
                pendingUntil = SystemClock.elapsedRealtime()+ms
                pending = (a.entries.associate { it.key to it.value } + ("frame" to frame)) to r
                review(cmd,questions)
                val timer = Runnable {
                    if (pending?.second === r) {
                        approvalTimer = null
                        pending = null
                        review()
                        reject(r)
                    }
                }
                approvalTimer = timer
                if (!mainThread.postDelayed(timer,ms)) timer.run()
            }
            "handoff" -> {
                val proof = requireNotNull(transfer)
                transfer = null
                check(action == null && cancelNavigation == null && !owner.paused && proof["commandId"] == a["commandId"] &&
                    proof["nextRunId"] == a["nextRunId"] && same(proof["frame"]) &&
                    SystemClock.elapsedRealtime()<transferUntil && !BunnyPhoneHost.busy())
                resetApproval()
                run = a["nextRunId"] as String
                answer(r,if (action == null && cancelNavigation == null) "stopped" else "unknown")
            }
            "grant" -> {
                val proof = requireNotNull(approved)
                check(grantId == null)
                val batch = proof["batch"] as List<*>
                val command = a["command"] as Fields
                check(action == null && cancelNavigation == null && !owner.paused && proof["commandId"] == a["commandId"] &&
                    SystemClock.elapsedRealtime()<deadline && same(proof["frame"]) &&
                    (a["index"] as Number).toInt()==index+1 && batch[index] == command)
                index++
                when (command["kind"]) {
                    "phone" -> BunnyPhoneHost.duplexGrant(owner.service,a["id"] as String,command["question"] as String,owner.target)
                    "gesture" -> gesture = a
                    else -> return answer(r,false)
                }
                grantId = a["id"] as String
                answer(r,true,destination(command))
            }
            "gesture" -> {
                val saved = requireNotNull(gesture)
                gesture = null
                check(grantId==a["id"] && saved["id"]==a["id"] && (saved["command"] as Fields)["params"]==a["params"] &&
                    !owner.paused && same(saved["frame"]) && SystemClock.elapsedRealtime()<deadline)
                val dest = destination(saved["command"])
                val token = generation
                val originalRun = run
                if (dest != null) {
                    navigate(requireNotNull(policy),owner,dest,deadline,{
                        !dead && generation == token && originalRun == run && owner.fence.executing()
                    }, { cancelNavigation = it }) { ok ->
                        cancelNavigation = null
                        if (!ok) reject(r)
                        else try { answer(r,mapOf("ok" to true)) } catch (_: Exception) { reject(r) }
                    }
                    return
                }
                val origin = requireNotNull(SkydiveBridge.page())
                val until = deadline
                fun current() = !dead && token == generation && originalRun == run &&
                    !owner.paused && origin === SkydiveBridge.page() &&
                    SystemClock.elapsedRealtime() < until && same(saved["frame"])
                val completion = DuplexAction(owner.fence, mainThread::removeCallbacks, { uncertain ->
                    action = null
                    if (!owner.dead && owner.paused) {
                        owner.window.paused(true)
                        if (uncertain) owner.window.notice("动作结果未知，请核验")
                    }
                }) { result ->
                    if (result == null || !runCatching { current() }.getOrDefault(false)) reject(r)
                    else try { answer(r,result) } catch (_: Exception) { reject(r) }
                }
                action = completion
                try {
                    // Android gestures last <= 3s. The service also has its own duration+1.5s guard.
                    check(mainThread.postDelayed(completion,5000))
                    owner.service.duplexGesture(origin.app,a["params"] as Fields,::current,completion::finish)
                } catch (_: Exception) {
                    completion.finish(null)
                }
            }
            "revoke" -> {
                if (grantId != null && grantId == a["id"]) {
                    grantId = null
                    gesture = null
                    BunnyPhoneHost.haltBatch()
                }
                answer(r,true)
            }
            else -> reject(r)
        }
    }
}
