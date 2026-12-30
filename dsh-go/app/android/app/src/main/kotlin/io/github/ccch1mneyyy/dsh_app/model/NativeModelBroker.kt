// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.model

import java.io.BufferedInputStream
import java.io.Closeable
import java.io.InputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.nio.charset.StandardCharsets.UTF_8
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Locale
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.ScheduledThreadPoolExecutor
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import io.github.ccch1mneyyy.dsh_app.isolation.ModelRequestWire

private const val STREAM_HEADER = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n" +
    "X-Mbot-Broker-Protocol: 1\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"

/** Host-only launch capability. Contains no provider configuration or API key.
 * Never publish this native session token to an Agent/Flutter settings channel. */
internal class NativeBrokerSession(val baseUrl: String, val token: String) {
    override fun toString() = "NativeBrokerSession(REDACTED)"
}

/** Native process only. The injected resolver is a Keystore-backed store in
 * production, never a runtime payload. No file/command/key-getter HTTP routes. */
internal class NativeModelBroker(
    private val resolveProvider: (String, String) -> NativeProvider,
    private val transport: ProviderTransport = OkHttpProviderTransport(),
    private val headerTimeoutMs: Long = 10_000,
    private val streamTimeoutMs: Long = 10 * 60_000,
    private val web: BunnyWeb? = null,
    private val mmx: MmxGate? = null,
    private val mcp: ((JSONObject, () -> Boolean) -> JSONObject)? = null,
    private val ubuntu: ((JSONObject, () -> Boolean) -> JSONObject)? = null,
    private val browser: ((JSONObject, () -> Boolean) -> JSONObject)? = null,
    private val phone: ((JSONObject, String?, () -> Boolean) -> JSONObject)? = null,
    private val phoneFrame: ((String, String, () -> Boolean, (List<String>) -> Unit) -> ByteArray?)? = null,
    private val searchProvider: (NativeProvider) -> NativeProvider = { it },
    private val browserFrame: ((String, String, () -> Boolean) -> ByteArray?)? = null,
    private val logger: (ModelBrokerCode) -> Unit = {},
) : Closeable {
    init { require(headerTimeoutMs in 1..60_000 && streamTimeoutMs in 1..10 * 60_000) }
    private val listener = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
    private val closed = AtomicBoolean()
    private val sockets = ConcurrentHashMap.newKeySet<Socket>()
    private val streams = ConcurrentHashMap<Socket, StreamCancellation>()
    private val deadlines = ScheduledThreadPoolExecutor(1) { task ->
        Thread(task, "mbot-model-deadline").apply { isDaemon = true }
    }.apply { removeOnCancelPolicy = true }
    private val workers = ThreadPoolExecutor(4, 4, 0, TimeUnit.SECONDS, ArrayBlockingQueue(8),
        { task -> Thread(task, "mbot-native-model").apply { isDaemon = true } })
    val session = NativeBrokerSession("http://127.0.0.1:${listener.localPort}",
        ByteArray(32).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) })

    init {
        Thread({
            while (!closed.get()) {
                val socket = try { listener.accept() } catch (_: Exception) { break }
                sockets.add(socket)
                var headerDeadline: ScheduledFuture<*>? = null
                try {
                    val deadline = deadlines.schedule({ expire(socket) }, headerTimeoutMs, TimeUnit.MILLISECONDS)
                    headerDeadline = deadline
                    workers.execute { serve(socket, deadline) }
                } catch (_: Exception) {
                    headerDeadline?.cancel(false)
                    try { reply(socket, 503, "broker_unavailable") } catch (_: Exception) { }
                    sockets.remove(socket)
                    socket.close()
                }
            }
        }, "mbot-native-model-accept").apply { isDaemon = true; start() }
    }

    private fun serve(socket: Socket, headerDeadline: ScheduledFuture<*>) {
        var streaming = false
        var webCall = false
        var retrySeconds: Int? = null
        var streamDeadline: ScheduledFuture<*>? = null
        val cancellation = StreamCancellation()
        try {
            socket.soTimeout = 10_000
            val input = BufferedInputStream(socket.getInputStream())
            val first = readLine(input, 4096) ?: return
            if (first != "POST /v1/model/stream HTTP/1.1") {
                reply(socket, 404, "not_found"); return
            }
            val headers = linkedMapOf<String, String>()
            var headerBytes = first.length
            while (true) {
                val line = readLine(input, 4096) ?: throw ModelBrokerFailure(ModelBrokerCode.INVALID_REQUEST)
                headerBytes += line.length + 2
                if (headerBytes > 16 * 1024) throw ModelBrokerFailure(ModelBrokerCode.INVALID_REQUEST)
                if (line.isEmpty()) break
                val colon = line.indexOf(':')
                if (colon < 1) throw ModelBrokerFailure(ModelBrokerCode.INVALID_REQUEST)
                val name = line.substring(0, colon).lowercase(Locale.ROOT)
                if (!name.matches(Regex("[a-z0-9-]+")) || headers.containsKey(name)) {
                    throw ModelBrokerFailure(ModelBrokerCode.INVALID_REQUEST)
                }
                headers[name] = line.substring(colon + 1).trim()
            }
            if (headers.containsKey("origin") || headers["host"] != "127.0.0.1:${listener.localPort}") {
                reply(socket, 403, "forbidden"); return
            }
            if (!MessageDigest.isEqual(("Bearer " + session.token).toByteArray(UTF_8),
                    (headers["authorization"] ?: "").toByteArray(UTF_8))) {
                reply(socket, 401, "unauthorized"); return
            }
            val length = headers["content-length"]
            if (headers.containsKey("transfer-encoding") || length == null || !length.matches(Regex("[0-9]{1,8}")) ||
                length.toInt() !in 1..ModelRequestWire.MAX_BODY_BYTES ||
                headers["content-type"]?.substringBefore(';')?.trim() != "application/json") {
                throw ModelBrokerFailure(ModelBrokerCode.INVALID_REQUEST)
            }
            val bytes = ByteArray(length.toInt())
            var offset = 0
            while (offset < bytes.size) {
                val count = input.read(bytes, offset, bytes.size - offset)
                if (count < 0) throw ModelBrokerFailure(ModelBrokerCode.INVALID_REQUEST)
                offset += count
            }
            val request = parseRequest(String(bytes, UTF_8))
            headerDeadline.cancel(false)
            // A closed downstream must cancel even when upstream emits nothing
            // and its reader is blocked. Connection: close forbids pipelining.
            streams[socket] = cancellation
            streamDeadline = deadlines.schedule({ expire(socket) }, streamTimeoutMs, TimeUnit.MILLISECONDS)
            socket.soTimeout = 0
            Thread({
                try { input.read() } catch (_: Exception) { }
                cancellation.cancel()
            }, "mbot-native-model-peer").apply { isDaemon = true; start() }
            if (cancellation.cancelled.get()) return
            // Closing a local page must still work after its model was disabled.
            if (request.web?.optString("browser") == "release") {
                val result = requireNotNull(browser)(request.web) { cancellation.cancelled.get() }
                socket.getOutputStream().write(STREAM_HEADER.toByteArray(UTF_8))
                event(socket,JSONObject().put("web",result).toString())
                event(socket,"[DONE]")
                return
            }
            if (request.web?.has("mcp") == true) {
                require(request.web.length()==1)
                request.web.getJSONObject("mcp").let { q ->
                    if (q.optString("op") in setOf("calendar", "clock", "alarm", "location")) {
                        q.put("provider", request.providerId).put("model", request.modelId)
                    }
                }
                val result = requireNotNull(mcp)(request.web) { cancellation.cancelled.get() }
                socket.getOutputStream().write(STREAM_HEADER.toByteArray(UTF_8))
                event(socket, JSONObject().put("web", result).toString())
                event(socket, "[DONE]")
                return
            }
            if (request.web?.has("ubuntu") == true) {
                val result = requireNotNull(ubuntu)(request.web) { cancellation.cancelled.get() }
                socket.getOutputStream().write(STREAM_HEADER.toByteArray(UTF_8))
                event(socket, JSONObject().put("web", result).toString())
                event(socket, "[DONE]")
                return
            }
            val current = resolveProvider(request.providerId, request.modelId)
            if (request.web?.has("searchStatus") == true) {
                require(request.web.length()==1 && request.web.get("searchStatus")==true)
                val status = requireNotNull(web).searchStatus()
                socket.getOutputStream().write(STREAM_HEADER.toByteArray(UTF_8))
                event(socket,JSONObject().put("web",status).toString())
                event(socket,"[DONE]")
                return
            }
            var provider = if (request.web?.has("query") == true) searchProvider(current) else current
            val vision = if (current.supportsImageInput && phoneFrame != null)
                "${request.providerId} / ${request.modelId}" else null
            if (request.web?.has("phone") == true || request.web?.has("browser") == true) {
                val result = if (request.web.has("browser"))
                    requireNotNull(browser)(request.web) { cancellation.cancelled.get() }
                else requireNotNull(phone)(request.web,vision) { cancellation.cancelled.get() }
                socket.getOutputStream().write(STREAM_HEADER.toByteArray(UTF_8))
                event(socket,JSONObject().put("web",result).toString())
                event(socket,"[DONE]")
                return
            }
            if (request.web?.has("mmx") == true) {
                val result = requireNotNull(mmx).consume(request.web,cancellation::attach)
                socket.getOutputStream().write(STREAM_HEADER.toByteArray(UTF_8))
                event(socket,JSONObject().put("web",result).toString())
                event(socket,"[DONE]")
                return
            }
            webCall = request.web != null
            val webRequest = request.web?.let { web!!.prepare(provider, it) }
            var original: NativeModelRequest? = null
            val call = if (webRequest != null) web!!.open(webRequest) else {
                val upstream = if (request.payload != null) {
                    val labels = mutableListOf<String>()
                    provider.preparePayload(request.modelId, request.payload, phoneLabels = labels, browserCapture = { ref ->
                        require(current.supportsImageInput && request.web == null)
                        requireNotNull(browserFrame)(ref, "${request.providerId} / ${request.modelId}") {
                            cancellation.cancelled.get()
                        }
                    }) { ref ->
                        requireNotNull(phoneFrame)(ref,requireNotNull(vision), { cancellation.cancelled.get() }) { labels.addAll(it) }
                    }
                } else provider.prepare(request.modelId, request.messages!!)
                if (cancellation.cancelled.get()) return
                original = upstream
                transport.open(upstream)
            }
            cancellation.attach(call)
            if (cancellation.cancelled.get()) return
            socket.getOutputStream().apply {
                write(STREAM_HEADER.toByteArray(UTF_8))
                flush()
            }
            streaming = true
            var attempt = call
            while (true) {
                val retry = attempt.use {
                    val response = it.execute()
                    if (webRequest != null) {
                        val result = web!!.result(provider, webRequest, response)
                        event(socket, JSONObject().put("web", result).toString())
                        event(socket, "[DONE]")
                        return
                    }
                    val type=response.contentType?.substringBefore(';')?.trim()?.lowercase(Locale.ROOT)
                    if (response.status !in 200..299 || type != "text/event-stream") {
                        if (response.status in setOf(200,400,402,403,429) && explicitQuotaRejection(response)) {
                            if (provider.alternate != null) return@use true
                            throw ModelBrokerFailure(ModelBrokerCode.QUOTA)
                        }
                        retrySeconds = response.retrySeconds
                        throw ModelBrokerFailure(providerStatus(response.status))
                    }
                    if (cancellation.cancelled.get()) return
                    var emitted=false
                    try {
                        response.body.bufferedReader(UTF_8).use { reader ->
                            ProviderSse.copyChecked(reader,provider,{ error ->
                                if (!emitted && provider.alternate != null && quotaCode(error)) throw BeforeStreamQuota()
                                throw ModelBrokerFailure(providerEventFailure(error))
                            }, truncated=ModelBrokerCode.NETWORK) { json ->
                                if (cancellation.cancelled.get()) throw ModelBrokerFailure(ModelBrokerCode.CANCELLED)
                                if(!emitted) provider.acceptSubscription?.invoke()
                                emitted=true
                                event(socket, json)
                            }
                        }
                    } catch (_:BeforeStreamQuota) {
                        return@use true
                    }
                    if (!cancellation.cancelled.get()) event(socket, "[DONE]")
                    false
                }
                if (!retry || cancellation.cancelled.get()) return
                provider = requireNotNull(provider.alternate).invoke()
                val next = provider.prepare(request.modelId, JSONArray())
                val initial = requireNotNull(original)
                require(next.url == initial.url)
                if (cancellation.cancelled.get()) return
                attempt = transport.open(NativeModelRequest(next.url,next.headers,initial.body))
                cancellation.attach(attempt)
                if (cancellation.cancelled.get()) { attempt.close(); return }
            }
        } catch (failure: Exception) {
            val code = if (cancellation.cancelled.get()) ModelBrokerCode.CANCELLED
                else when (failure) {
                    is ModelBrokerFailure -> failure.code
                    is java.net.SocketTimeoutException -> ModelBrokerCode.TIMEOUT
                    is java.net.SocketException, is java.net.UnknownHostException,
                    is java.io.EOFException -> ModelBrokerCode.NETWORK
                    is java.io.InterruptedIOException -> if (webCall) ModelBrokerCode.TIMEOUT else ModelBrokerCode.REQUEST_FAILED
                    is java.io.IOException -> if (webCall) ModelBrokerCode.NETWORK else ModelBrokerCode.REQUEST_FAILED
                    else -> ModelBrokerCode.REQUEST_FAILED
                }
            // Only closed enum codes reach logs. Never a Throwable, URI, body,
            // request headers, descriptor, model text or native credentials.
            try { logger(code) } catch (_: Exception) { }
            if (!cancellation.cancelled.get()) {
                try {
                    if (streaming) {
                        event(socket, JSONObject().put("error", code.wire).put("retrySeconds", retrySeconds).toString())
                        event(socket, "[DONE]")
                    } else reply(socket, 400, code.wire)
                } catch (_: Exception) { }
            }
        } finally {
            headerDeadline.cancel(false)
            streamDeadline?.cancel(false)
            cancellation.cancel()
            streams.remove(socket)
            sockets.remove(socket)
            try { socket.close() } catch (_: Exception) { }
        }
    }

    override fun close() {
        if (!closed.compareAndSet(false, true)) return
        listener.close()
        deadlines.shutdownNow()
        streams.values.forEach { it.cancel() }
        sockets.forEach { try { it.close() } catch (_: Exception) { } }
        workers.shutdownNow()
        web?.close()
        (transport as? Closeable)?.close()
    }

    private fun expire(socket: Socket) {
        streams[socket]?.cancel()
        try { socket.close() } catch (_: Exception) { }
    }

    private class StreamCancellation {
        val cancelled = AtomicBoolean()
        @Volatile private var call: ProviderCall? = null
        fun attach(value: ProviderCall) { call = value; if (cancelled.get()) value.cancel() }
        fun cancel() { cancelled.set(true); call?.cancel() }
    }

    private class Input(val providerId: String, val modelId: String, val messages: JSONArray?, val payload: JSONObject?, val web: JSONObject? = null)
    private fun parseRequest(raw: String): Input {
        try {
            requireNativeJsonBudget(raw, ModelBrokerCode.INVALID_REQUEST)
            val tokener = JSONTokener(raw)
            val value = tokener.nextValue() as? JSONObject ?: throw IllegalArgumentException()
            val keys = value.keys().asSequence().toSet()
            val text = keys == setOf("providerId", "modelId", "messages")
            val payload = keys == setOf("providerId", "modelId", "request")
            val online = web != null && keys == setOf("providerId", "modelId", "web")
            if (tokener.nextClean().code != 0 || (!text && !payload && !online)) {
                throw IllegalArgumentException()
            }
            val provider = value.get("providerId") as? String ?: throw IllegalArgumentException()
            val model = value.get("modelId") as? String ?: throw IllegalArgumentException()
            if (provider.isBlank() || provider.length > 200 || model.isBlank() || model.length > 256) throw IllegalArgumentException()
            if (online) return Input(provider, model, null, null, value.getJSONObject("web"))
            if (payload) return Input(provider, model, null, value.getJSONObject("request"))
            val messages = value.getJSONArray("messages")
            for (index in 0 until messages.length()) {
                val message = messages.getJSONObject(index)
                if (message.keys().asSequence().toSet() != setOf("role", "content") ||
                    message.get("role") !in setOf("system", "user", "assistant") || message.get("content") !is String) {
                    throw IllegalArgumentException()
                }
            }
            return Input(provider, model, messages, null)
        } catch (_: Exception) { throw ModelBrokerFailure(ModelBrokerCode.INVALID_REQUEST) }
    }

    private fun readLine(input: InputStream, max: Int): String? {
        val bytes = java.io.ByteArrayOutputStream()
        while (true) {
            val ch = input.read()
            if (ch < 0) return null
            if (ch == 10) return bytes.toString("UTF-8").removeSuffix("\r")
            if (bytes.size() >= max) throw ModelBrokerFailure(ModelBrokerCode.INVALID_REQUEST)
            bytes.write(ch)
        }
    }
    private fun event(socket: Socket, json: String) {
        socket.getOutputStream().apply { write("data: $json\n\n".toByteArray(UTF_8)); flush() }
    }
    private fun reply(socket: Socket, status: Int, code: String) {
        val body = code.toByteArray(UTF_8)
        socket.getOutputStream().apply {
            write(("HTTP/1.1 $status Rejected\r\nContent-Type: text/plain\r\nCache-Control: no-store\r\n" +
                "Content-Length: ${body.size}\r\nConnection: close\r\n\r\n").toByteArray(UTF_8))
            write(body); flush()
        }
    }
}

// Inspect only bounded JSON errors before any SSE payload is delivered.
internal fun explicitQuotaRejection(response:ProviderResponse):Boolean {
    if (response.contentType?.substringBefore(';')?.trim() != "application/json") return false
    return runCatching {
        val bytes=ByteArray(16385)
        var n=0
        while(n<bytes.size) {
            val count=response.body.read(bytes,n,bytes.size-n)
            if(count<=0) break
            n+=count
        }
        require(n<bytes.size)
        val raw=String(bytes,0,n,Charsets.UTF_8)
        requireNativeJsonBudget(raw, ModelBrokerCode.INVALID_RESPONSE)
        quotaCode(JSONObject(raw))
    }.getOrDefault(false)
}

private class BeforeStreamQuota:Exception()
private fun quotaCode(body:JSONObject):Boolean {
    val code=body.optJSONObject("base_resp")?.opt("status_code")
        ?: body.optJSONObject("error")?.opt("code") ?: body.opt("code")
    return code is Int && code in setOf(1400010161,50110,2056,2067,42212)
}

internal fun providerStatus(status: Int) = when (status) {
    402 -> ModelBrokerCode.QUOTA
    408, 504 -> ModelBrokerCode.TIMEOUT
    429 -> ModelBrokerCode.RATE_LIMIT
    500, 502, 503, 529 -> ModelBrokerCode.OVERLOADED
    in 200..299 -> ModelBrokerCode.INVALID_RESPONSE
    else -> ModelBrokerCode.PROVIDER_REJECTED
}

internal fun providerEventFailure(body: JSONObject): ModelBrokerCode {
    if (quotaCode(body)) return ModelBrokerCode.QUOTA
    val error = body.optJSONObject("error") ?: body.optJSONObject("response")?.optJSONObject("error")
    return when (error?.opt("code") ?: error?.opt("type")) {
        "insufficient_quota", "insufficient_balance" -> ModelBrokerCode.QUOTA
        "rate_limit_error", "rate_limit_exceeded", 429 -> ModelBrokerCode.RATE_LIMIT
        "overloaded_error", "server_error" -> ModelBrokerCode.OVERLOADED
        "timeout_error" -> ModelBrokerCode.TIMEOUT
        else -> ModelBrokerCode.PROVIDER_REJECTED
    }
}
