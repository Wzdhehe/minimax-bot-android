// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import io.github.ccch1mneyyy.dsh_app.bot.duplex.engine.Events
import io.github.ccch1mneyyy.dsh_app.bot.duplex.engine.Frame
import io.github.ccch1mneyyy.dsh_app.bot.duplex.engine.Media
import io.github.ccch1mneyyy.dsh_app.bot.duplex.engine.OmniEngine
import io.github.ccch1mneyyy.dsh_app.bot.duplex.engine.Profile
import io.github.ccch1mneyyy.dsh_app.bot.duplex.engine.Setup
import io.github.ccch1mneyyy.dsh_app.bot.duplex.engine.Stats
import okhttp3.Request
import okhttp3.WebSocket
import okio.ByteString
import org.json.JSONArray
import org.json.JSONObject

// Host-only fakes for the real OmniEngine. No socket or microphone is opened.
internal class FakeSocket : WebSocket {
    val sent = mutableListOf<String>()
    var queue = 0L
    var cancelCount = 0
    var closeCalls = 0
    override fun request(): Request = throw UnsupportedOperationException("synthetic socket")
    override fun queueSize(): Long = queue
    override fun send(text: String): Boolean { sent.add(text); return true }
    override fun send(bytes: ByteString): Boolean = true
    override fun close(code: Int, reason: String?): Boolean { closeCalls++; return true }
    override fun cancel() { cancelCount++ }
}

internal class EngineMedia(var validResult: Boolean = true, var captureFrame: Frame? = null) : Media {
    var validChecks = 0
    var validGate: ((Int) -> Boolean)? = null
    var unit: ((ShortArray) -> Unit)? = null
    var stopCb: ((String) -> Unit)? = null
    var closeCount = 0
    var played = 0
    val muteCalls = mutableListOf<Boolean>()
    override fun start(unit: (ShortArray) -> Unit, stop: (String) -> Unit) {
        this.unit = unit
        stopCb = stop
    }
    override fun valid(): Boolean {
        validChecks++
        return validGate?.invoke(validChecks) ?: validResult
    }
    override fun capture(profile: Profile): Frame? = captureFrame
    override fun play(samples: FloatArray, rate: Int) { played++ }
    override fun mute(value: Boolean) { muteCalls.add(value) }
    override fun close() { closeCount++ }
}

internal class EngineEvents(var onState: (Stats) -> Unit = {}) : Events {
    val states = mutableListOf<Stats>()
    val tools = mutableListOf<Triple<String, String, JSONObject>>()
    override fun state(value: Stats) {
        states.add(value)
        onState(value)
    }
    override fun tool(id: String, name: String, arguments: JSONObject) {
        tools.add(Triple(id, name, arguments))
    }
    override fun subtitle(delta: String) {}
}

internal fun makeOmniEngine(media: Media, events: Events, generateAudio: Boolean = false): OmniEngine {
    val segments = JSONArray().put(JSONObject().put("type", "text").put("text", "synthetic"))
    val setup = Setup(segments, JSONArray(), generateAudio, Profile.BALANCED)
    return OmniEngine(setup, "synthetic", media, events, "ws://127.0.0.1:9/")
}

internal fun injectSocket(engine: OmniEngine, socket: FakeSocket) {
    val f = OmniEngine::class.java.getDeclaredField("socket")
    f.isAccessible = true
    f.set(engine, socket)
}

internal fun injectState(engine: OmniEngine, stats: Stats) {
    val f = OmniEngine::class.java.getDeclaredField("state")
    f.isAccessible = true
    f.set(engine, stats)
}

internal fun invokeAppend(engine: OmniEngine, frame: Frame, encoded: String = "QUFBQQ==", captured: Long = 0L) {
    val m = OmniEngine::class.java.getDeclaredMethod(
        "append", Frame::class.java, String::class.java,
        Long::class.javaPrimitiveType, Long::class.javaPrimitiveType,
    )
    m.isAccessible = true
    val begin = System.nanoTime() / 1_000_000L
    try {
        m.invoke(engine, frame, encoded, begin, captured)
    } catch (e: java.lang.reflect.InvocationTargetException) {
        throw (e.cause ?: e)
    }
}
