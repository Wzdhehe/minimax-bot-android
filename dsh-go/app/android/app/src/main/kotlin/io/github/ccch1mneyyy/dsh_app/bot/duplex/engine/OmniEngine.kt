// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot.duplex.engine

import okhttp3.*
import okio.ByteString
import org.json.JSONArray
import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Base64
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

internal const val OMNI = "wss://api.modelbest.cn/v1/realtime?model=MiniCPM-o-5.5&mode=omni"

internal class OmniEngine(
    setup: Setup, key: String, private val media: Media, private val events: Events,
    endpoint: String = OMNI
) : WebSocketListener(), Duplex {
    private val socketClient = OkHttpClient.Builder()
        .retryOnConnectionFailure(false).followRedirects(false).followSslRedirects(false)
        .pingInterval(10, TimeUnit.SECONDS).writeTimeout(3, TimeUnit.SECONDS)
        .minWebSocketMessageToCompress(1024).build()
    private var request: Request? = Request.Builder().url(endpoint).apply {
        require(endpoint == OMNI || key == "synthetic" && endpoint.matches(Regex("ws://127[.]0[.]0[.]1:[0-9]+/")))
        require(key.isNotBlank())
        header("Authorization", "Bearer $key")
    }.build()
    private val profile = setup.profile
    private val withAudio = setup.generateAudio
    private val names = mutableSetOf<String>()
    private var initMessage = run {
        require(setup.segments.length() > 0)
        for (i in 0 until setup.tools.length()) {
            val tool = setup.tools.getJSONObject(i)
            require(tool.getString("type") == "function")
            val name = tool.getJSONObject("function").getString("name")
            require(name.isNotBlank() && names.add(name))
        }
        JSONObject().put("type", "session.init").put("payload", JSONObject()
            .put("fc_duplex", true).put("generate_audio", withAudio)
            .put("max_slice_nums", profile.slices)
            .put("system", JSONObject().put("segments", setup.segments).put("tools", setup.tools)))
            .toString().also { require(it.length <= 262144) }
    }
    private var socket: WebSocket? = null
    private val timer = java.util.concurrent.ScheduledThreadPoolExecutor(1).apply { removeOnCancelPolicy = true }
    private var readyDeadline: java.util.concurrent.Future<*>? = null
    private val encoder = Executors.newSingleThreadExecutor()
    private var startingMedia = false
    private var encoding = false
    private val audio = AudioUnits()
    private var encodedEpoch = 0L
    private val seen = HashSet<String>()
    private val pending = HashSet<String>()
    private var size: Pair<Int, Int>? = null
    private var firstInput = 0L
    private var lastInput = 0L
    private var state = Stats()
    private val live get() = state.phase == Phase.LIVE
    private val closed get() = state.phase == Phase.CLOSED
    private fun now() = System.nanoTime() / 1_000_000

    @Synchronized override fun stats() = media.report(state.copy(queuedBytes = socket?.queueSize() ?: 0))
    private fun publish() = events.state(stats())

    override fun connect() {
        val valid = runCatching { media.valid() }.getOrDefault(false)
        synchronized(this) {
            if (state.phase != Phase.NEW) return
            state = state.copy(phase = Phase.CONNECTING)
            try {
                check(valid)
                socket = socketClient.newWebSocket(requireNotNull(request), this)
                request = null
                readyDeadline = timer.schedule({ synchronized(this) { if (!live) stop("ready_timeout") } }, 20, TimeUnit.SECONDS)
                publish()
            } catch (_: Exception) { stop("start_failed") }
        }
    }

    @Synchronized override fun onOpen(webSocket: WebSocket, response: Response) {
        if (closed) return webSocket.cancel()
        val ext = response.headers.values("Sec-WebSocket-Extensions")
            .flatMap { it.lowercase().split(';', ',') }.map { it.trim() }
        state = state.copy(phase = Phase.INITIALIZING, deflate = "permessage-deflate" in ext,
            clientReset = "client_no_context_takeover" in ext, serverReset = "server_no_context_takeover" in ext)
        send(initMessage)
        initMessage = ""
        publish()
    }

    private fun send(text: String, frame: Frame? = null): Boolean {
        val ws = socket ?: return false
        val congested = ws.queueSize() > 896 * 1024
        if (frame != null && !frame.claim()) {
            stop("scope_lost")
            return false
        }
        // Page retirement and socket enqueue share the same lock.
        var attempted = false
        val enqueue = { attempted = true; ws.send(text) }
        if (congested || !(frame?.commit?.invoke(enqueue) ?: enqueue())) {
            stop(if (congested || attempted) "backpressure" else "scope_lost")
            return false
        }
        state = state.copy(sentJsonBytes = state.sentJsonBytes + text.toByteArray().size)
        return true
    }

    override fun onMessage(webSocket: WebSocket, text: String) {
        if (synchronized(this) { closed }) return
        val obj = try {
            require(text.length <= 1048576)
            JSONObject(text)
        } catch (_: Exception) { return stop("protocol_error") }
        if (!runCatching { media.valid() }.getOrDefault(false)) return stop("scope_lost")
        val created = obj.optString("type") == "session.created"
        if (created) {
            synchronized(this) {
                if (state.phase != Phase.INITIALIZING || startingMedia) return
                startingMedia = true
            }
            try { media.start(::sample, ::stop) }
            catch (_: Exception) { return stop("microphone_failed") }
            synchronized(this) {
                if (closed) return
                state = state.copy(phase = Phase.LIVE, receivedJsonBytes = state.receivedJsonBytes + text.toByteArray().size)
                lastInput = now()
                readyDeadline?.cancel(false)
                readyDeadline = null
                timer.scheduleWithFixedDelay({ synchronized(this) {
                    if (live && now() - lastInput > 3000) stop("media_stalled")
                } }, 3, 1, TimeUnit.SECONDS)
                publish()
            }
            return
        }
        synchronized(this) {
            if (closed) return
            try {
                state = state.copy(receivedJsonBytes = state.receivedJsonBytes + text.toByteArray().size)
                val type = obj.getString("type")
                when (type) {
                    "session.closed" -> return stop(when (val reason = obj.optString("reason")) {
                        "context_exhausted", "client_closed", "timeout", "input_mode_error", "tool_result_error",
                        "model_protocol_error", "backend_error", "worker_removed" -> reason
                        else -> "remote_closed"
                    })
                    "error" -> return stop(when (val code = obj.optJSONObject("error")?.optString("code") ?: obj.optString("code")) {
                        "context_full", "context_exhausted" -> "context_exhausted"
                        "invalid_api_key", "unauthorized", "insufficient_balance", "insufficient_quota",
                        "permission_denied", "model_access_denied", "queue_full", "worker_busy", "session_failed" -> code
                        else -> "server_error"
                    })
                }
                if (!live) return
                val kv = obj.optJSONObject("metrics")?.optLong("kv_cache_length", -1)
                    ?.takeIf { it >= 0 } ?: obj.optLong("kv_cache_length", -1)
                if (kv >= 0) {
                    state = state.copy(kv = kv)
                    events.metric(kv)
                }
                when (type) {
                    "response.unit.started" -> events.started(obj.optLong("unit_index", -1),
                        obj.optString("input_id"), obj.optJSONArray("tool_events") ?: JSONArray(),
                        obj.optJSONArray("standalone_events") ?: JSONArray())
                    "response.unit.committed" -> {
                        val i = obj.getLong("unit_index")
                        state = state.copy(committedIndex = maxOf(state.committedIndex, i))
                        events.committed(i)
                    }
                    "response.tool_call.done" -> call(obj)
                    "response.spoken.delta" -> spoken(obj)
                    "response.spoken.end" -> {
                        val reason = obj.optString("reason")
                        if (reason in listOf("turn_eos", "slot_eos", "slot_end", "listen")) {
                            events.spokenEnd(reason, if (reason == "turn_eos") obj.opt("full_text") as? String else null)
                        }
                    }
                    // queue_done, think, non_spoken, partial calls and generic protocol are inert.
                }
            } catch (_: Exception) { stop("protocol_error") }
        }
    }

    private fun response() {
        if (firstInput != 0L && state.firstResponseMs == null)
            state = state.copy(firstResponseMs = now() - firstInput)
    }

    private fun call(obj: JSONObject) {
        val id = obj.opt("tool_call_id") as? String ?: return
        if (id.isBlank() || id.length > 256 || id in seen) return
        if (seen.size >= 4096) return stop("call_limit")
        seen.add(id)
        val call = obj.optJSONObject("call")
        val name = call?.opt("name") as? String
        val args = call?.optJSONObject("arguments")
        if (!obj.isNull("error") || name.isNullOrBlank() || args == null) {
            state = state.copy(rejectedCalls = state.rejectedCalls + 1)
            return
        }
        // A syntactically valid but unregistered function is an application
        // rejection. Only parse errors receive an automatic server result.
        if (name !in names) {
            state = state.copy(rejectedCalls = state.rejectedCalls + 1)
            send(toolResult(id, "Tool unavailable"))
            return
        }
        response()
        pending.add(id)
        events.tool(id, name, args)
    }

    private fun spoken(obj: JSONObject) {
        val steps = obj.optJSONArray("steps")
        val text = buildString {
            for (i in 0 until (steps?.length() ?: 0)) {
                val step = steps?.optJSONObject(i) ?: continue
                if (step.optString("kind") == "text") (step.opt("text") as? String)?.let { append(it) }
            }
        }
        val data = obj.opt("audio") as? String
        if (text.isNotEmpty() || !data.isNullOrEmpty()) response()
        if (text.isNotEmpty()) events.subtitle(text)
        if (!live || !withAudio || state.muted || data.isNullOrEmpty()) return
        val rate = obj.optInt("sample_rate", 24000)
        require(rate in 8000..96000)
        val bytes = Base64.getDecoder().decode(data)
        require(bytes.size % 4 == 0 && bytes.size <= rate * 8)
        val floats = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer()
        media.play(FloatArray(floats.remaining()) {
            floats.get().also { require(it.isFinite()) }.coerceIn(-1f, 1f)
        }, rate)
    }

    private fun toolResult(callId: String, content: String) =
        JSONObject().put("type", "input.tool_result").put("tool_call_id", callId)
            .put("content", content).toString()

    override fun result(callId: String, content: String): Boolean {
        if (content.length > 65536) return false
        val packet = toolResult(callId, content)
        if (!media.valid()) return false
        return synchronized(this) { live && pending.remove(callId) && send(packet) }
    }

    override fun external(eventId: String, content: String): Boolean {
        if (eventId.isBlank() || eventId.length > 256 || content.length > 65536) return false
        val packet = JSONObject().put("type", "input.standalone_event").put("event_id", eventId)
            .put("content", content).toString()
        if (!media.valid()) return false
        return synchronized(this) { live && send(packet) }
    }

    @Volatile private var inputEpoch = 0L
    @Synchronized fun microphone(enabled: Boolean) {
        if (closed) return
        if (enabled != (inputEpoch % 2L == 0L)) {
            inputEpoch++
            (media as? NativeMedia)?.microphone(enabled)
        }
    }

    private fun sample(samples: ShortArray) {
        val begin = now()
        synchronized(this) {
            if (!live) { samples.fill(0); return }
            if (encoding || socket!!.queueSize() != 0L) {
                samples.fill(0)
                state = state.copy(droppedFrames = state.droppedFrames + 1)
                return stop("backpressure")
            }
            encoding = true
            val captured = inputEpoch
            encoder.execute {
                try {
                    if (captured != encodedEpoch) { audio.clear(); encodedEpoch = captured }
                    val encoded = audio.encode(samples)
                    if (synchronized(this) { !live }) return@execute
                    val frame = media.capture(profile) ?: return@execute stop("capture_denied")
                    try { append(frame, encoded, begin, captured) } finally { frame.jpeg.fill(0) }
                } catch (_: Exception) { stop("capture_failed") }
                finally {
                    samples.fill(0)
                }
            }
        }
    }

    private fun append(frame: Frame, encoded: String, begin: Long, captured: Long) {
        val elapsed = now() - begin
        val dimensions = frame.width to frame.height
        require(frame.width > 0 && frame.height > 0 && frame.jpeg.size in 1..524288)
        val jpeg = Base64.getEncoder().encodeToString(frame.jpeg)
        val id = synchronized(this) {
            if (!live) return
            if (size != null && size != dimensions) return stop("resolution_changed")
            size = dimensions
            "unit_" + (state.units + 1).toString().padStart(6, '0')
        }
        // Neither a large JSON payload nor Binder traversal may hold the
        // lifecycle lock. A close racing this work wins before enqueue.
        val input = JSONObject().put("input_id", id).put("audio_base64", encoded)
            .put("video_frames", JSONArray().put(jpeg))
        var silent = false
        while (true) {
            if (!silent && (captured != inputEpoch || captured % 2L != 0L)) {
                audio.clear()
                input.put("audio_base64", Base64.getEncoder().encodeToString(ByteArray(64000)))
                silent = true
            }
            val packet = JSONObject().put("type", "input.append").put("input", input).toString()
            val valid = try { frame.validate(media) }
                catch (_: Exception) { return stop("capture_failed") }
            if (!valid) return stop("scope_lost")
            synchronized(this) {
                if (!live) return
                if (now() - begin >= 1000) {
                    state = state.copy(droppedFrames = state.droppedFrames + 1)
                    return stop("stale_frame")
                }
                if (!silent && captured != inputEpoch) return@synchronized
                if (!send(packet, frame)) return
                encoding = false
                lastInput = now()
                if (firstInput == 0L) firstInput = lastInput
                state = state.copy(units = state.units + 1, captureEncodeMs = elapsed,
                    silentUnits = state.silentUnits + (if (silent || audio.silent) 1 else 0), jpegBytes = state.jpegBytes + frame.jpeg.size)
                publish()
                return
            }
        }
    }

    @Synchronized override fun mute(value: Boolean) {
        if (closed) return
        media.mute(value)
        state = state.copy(muted = value)
        publish()
    }

    override fun onMessage(webSocket: WebSocket, bytes: ByteString) = stop("unexpected_binary")
    override fun onClosing(webSocket: WebSocket, code: Int, reason: String) = stop("remote_closed")
    override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) =
        stop(response?.let { "http_" + it.code } ?: "disconnected")

    override fun close() = stop("user_end")

    @Synchronized fun stop(reason: String) {
        if (closed) return
        state = state.copy(phase = Phase.CLOSED, terminal = reason)
        val ws = socket
        if (ws != null && reason == "user_end" && ws.queueSize() == 0L && initMessage.isEmpty()) {
            ws.send("{\"type\":\"session.close\"}")
            ws.close(1000, "")
            timer.schedule({ ws.cancel() }, 500, TimeUnit.MILLISECONDS)
        } else ws?.cancel()
        socket = null
        request = null
        initMessage = ""
        pending.clear()
        seen.clear()
        readyDeadline?.cancel(false)
        timer.shutdown()
        encoder.execute { audio.clear() }
        encoder.shutdown()
        runCatching { media.close() }
        socketClient.dispatcher.executorService.shutdown()
        publish()
    }
}
