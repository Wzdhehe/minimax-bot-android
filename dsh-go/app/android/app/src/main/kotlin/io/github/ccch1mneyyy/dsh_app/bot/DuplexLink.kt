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
            lease = DuplexService.userStart(a, { finish(window == id) }, { finish(false) })
        } catch (_: Exception) { finish(false) }
    }

    fun dispatch(channel: MethodChannel, args: Fields, reply: Reply) {
        val port = active
        if (channel !== bus || port == null || args["attempt"] != port.id) return reject(reply)
        try {
            port.dispatch(args["method"] as String, args["payload"] as Fields, reply)
        } catch (_: Exception) { reject(reply) }
    }
}

private class OmniPort(
    val channel: MethodChannel, val req: DuplexRequest,
    val lease: DuplexService.Ticket, val release: () -> Unit,
) : DuplexPort {
    val id = UUID.randomUUID().toString()
    private val owner = requireNotNull(SkydiveBridge.duplexOwner(req.sessionId))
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
    private var index = 0
    private var turn = 0L
    private var sequence = 0L
    private var caption = ""
    private var gesture: Fields? = null
    private var confirmation: Pair<String, Fields>? = null

    private fun scope() = mapOf("sessionId" to session,"runId" to run)
    private fun screen(): Map<String,Any> {
        check(!dead && req.stillCurrent())
        val root = requireNotNull(owner.service.rootInActiveWindow)
        check(root.packageName?.toString() == req.target)
        val rotation = owner.service.getSystemService(android.view.WindowManager::class.java)!!.defaultDisplay.rotation * 90
        return mapOf("targetId" to req.targetId, "app" to req.target, "foreground" to req.target,
            "version" to owner.page, "pageId" to "${owner.page}:${root.windowId}", "rotation" to rotation)
    }

    private fun envelope() = scope() + mapOf("screen" to screen(),"allowed" to listOf(req.target))
    private fun same(frame: Any?): Boolean {
        val map = frame as? Fields ?: return false
        return screen().all { (k,v) -> k == "foreground" || v.toString() == map[k]?.toString() }
    }
    private fun answer(r: Reply, value: Any) = r.success(envelope() + ("value" to value))
    private fun notify(method: String, fields: Map<String,Any?> = emptyMap()) {
        channel.invokeMethod(method, fields + ("attempt" to id), object : Reply {
            override fun success(result: Any?) { if (result != true) fail() }
            override fun error(code: String,message: String?,details: Any?) = fail()
            override fun notImplemented() = fail()
        })
    }
    private fun fail() { if (!dead) req.phase(DuplexPhase.ERROR) }
    private fun event(type: String, data: Map<String,Any?>) {
        val attrs = if (type == "response.tool_call.done") envelope() else scope()
        notify("event", attrs + ("event" to (data + ("type" to type))))
    }

    override fun start(generateAudio: Boolean) {
        audio = generateAudio
        sound = audio
        lease.keepAlive = true
        req.phase(DuplexPhase.CONNECTING)
        notify("begin")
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
        generation++
        release()
        resetApproval()
        opening?.let(::reject)
        opening = null
        BunnyPhoneHost.haltBatch()
        lease.cancel()
        channel.invokeMethod("end",mapOf("attempt" to id))
    }

    private fun open(a: Fields, r: Reply) {
        check(opening == null && lease.ready() && connection == null)
        session = a["sessionId"] as String
        run = a["runId"] as String
        val system = ((a["init"] as Fields)["payload"] as Fields)["system"] as Fields
        // This lease covers one app window, never a browser lease or app switch.
        val tools = JSONArray()
        for (entry in system["tools"] as List<*>) {
            val tool = JSONObject(entry as Fields)
            val fn = tool.getJSONObject("function")
            when (fn.getString("name")) {
                "browser" -> continue
                "mobile_batch" -> {
                    fn.put("description",fn.getString("description").replace(", switch_app target is package",""))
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
                    check(req.stillCurrent())
                    connection = lease.begin(owner.service.duplexWindow(req.target) {
                        !dead && generation == token && req.stillCurrent()
                    },setup,requireNotNull(key),listener(token))
                    if (!mic) lease.microphone(false)
                    if (!sound) connection?.mute(true)
                } catch (_: Exception) { fail() }
            }
        }
    }

    private fun listener(token: Int) = object : Events {
        fun post(block: () -> Unit) {
            mainThread.post {
                if (!dead && generation == token) try { block() } catch (_: Exception) { fail() }
            }
        }
        override fun state(value: Stats) = post {
            if (value.phase == Phase.LIVE && opening != null) {
                answer(requireNotNull(opening),true)
                opening = null
                req.phase(DuplexPhase.LISTENING)
            } else if (value.phase == Phase.CLOSED) {
                if (opening != null || value.terminal !in setOf("timeout","context_exhausted","disconnected")) fail()
                else {
                    req.phase(DuplexPhase.RECOVERING)
                    event("session.closed",mapOf("reason" to if (value.terminal=="disconnected") "network_lost" else value.terminal))
                }
            }
        }
        override fun tool(id: String, name: String, arguments: JSONObject) {
            val args = arguments.toString()
            post { event("response.tool_call.done", mapOf("tool_call_id" to id,
                "call" to mapOf("name" to name,"arguments" to args))) }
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

    private fun resetApproval() {
        pending?.second?.let(::reject)
        pending = null
        approved = null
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
        val ok = allow && !owner.paused && this.deadline > SystemClock.elapsedRealtime() && same(a["frame"])
        pending = null
        review()
        if (ok) { approved = a; index = 0 }
        answer(r,ok)
    }

    fun dispatch(method: String,a: Fields,r: Reply) {
        if (method == "emergencyStop") { r.success(emptyMap<String,Any>()); fail(); return }
        check(!dead && req.stillCurrent())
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
                answer(r,"stopped")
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
                reader.execute {
                    val text = runCatching { owner.service.duplexLabels(req.target) }.getOrNull()
                    mainThread.post {
                        try {
                            check(token == generation && same(a["frame"]))
                            answer(r,requireNotNull(text))
                        } catch (_: Exception) { reject(r) }
                    }
                }
            }
            "approve" -> {
                check(!owner.paused && pending == null)
                val frame = a["frame"] ?: screen()
                check(same(frame))
                val cmd = a["commandId"] as String
                val questions = (a["batch"] as? List<*>)?.joinToString("\n") {
                    (it as Fields)["question"] as? String ?: error("question")
                } ?: "任务变更 · ${a["action"]} ${a["goal"] ?: ""}"
                val ms = (a["remainingMs"] as Number).toLong().coerceIn(1,29000)
                deadline = SystemClock.elapsedRealtime()+ms
                pending = (a.entries.associate { it.key to it.value } + ("frame" to frame)) to r
                review(cmd,questions)
                mainThread.postDelayed({ if (pending?.second === r) resetApproval() },ms)
            }
            "handoff" -> {
                val proof = requireNotNull(approved)
                check(!owner.paused && proof["commandId"] == a["commandId"] &&
                    proof["nextRunId"] == a["nextRunId"] && same(proof["frame"]) &&
                    SystemClock.elapsedRealtime()<deadline && !BunnyPhoneHost.busy())
                resetApproval()
                run = a["nextRunId"] as String
                answer(r,"stopped")
            }
            "grant" -> {
                val proof = requireNotNull(approved)
                val batch = proof["batch"] as List<*>
                val command = a["command"] as Fields
                check(!owner.paused && proof["commandId"] == a["commandId"] &&
                    SystemClock.elapsedRealtime()<deadline && same(proof["frame"]) &&
                    (a["index"] as Number).toInt()==index+1 && batch[index] == command)
                index++
                when (command["kind"]) {
                    "phone" -> BunnyPhoneHost.duplexGrant(owner.service,a["id"] as String,command["question"] as String,req.target)
                    "gesture" -> gesture = a
                    else -> return answer(r,false)
                }
                answer(r,true)
            }
            "gesture" -> {
                val saved = requireNotNull(gesture)
                gesture = null
                check(saved["id"]==a["id"] && (saved["command"] as Fields)["params"]==a["params"] &&
                    !owner.paused && same(saved["frame"]) && SystemClock.elapsedRealtime()<deadline)
                check(owner.fence.begin())
                try {
                    owner.service.duplexGesture(req.target,a["params"] as Fields, {
                    !dead && !owner.paused && same(saved["frame"]) && SystemClock.elapsedRealtime()<deadline
                    }) { result ->
                        owner.fence.end()
                        if (dead || owner.paused || !req.stillCurrent()) reject(r)
                        else try { answer(r,result) } catch (_: Exception) { reject(r) }
                    }
                } catch (error: Exception) {
                    owner.fence.end()
                    throw error
                }
            }
            "revoke" -> { BunnyPhoneHost.haltBatch(); answer(r,true) }
            else -> reject(r)
        }
    }
}
