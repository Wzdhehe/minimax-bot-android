// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot.duplex.engine

import org.json.JSONArray
import org.json.JSONObject

/** One instance per user start. Never reuse across account, window or target changes. */
internal interface Duplex : AutoCloseable {
    fun connect()
    fun result(callId: String, content: String): Boolean
    fun external(eventId: String, content: String): Boolean
    fun mute(value: Boolean)
    fun stats(): Stats
    override fun close()
}

internal class Setup(
    val segments: JSONArray, val tools: JSONArray = JSONArray(),
    val generateAudio: Boolean = true, val profile: Profile = Profile.BALANCED
)
internal enum class Profile(val edge: Int, val quality: Int, val slices: Int) {
    SMALL(448, 68, 1), BALANCED(640, 74, 2), DETAIL(1280, 78, 4)
}

internal enum class Phase { NEW, CONNECTING, INITIALIZING, LIVE, CLOSED }
internal data class Stats(
    val phase: Phase = Phase.NEW, val terminal: String? = null,
    val recording: Boolean = false, val playing: Boolean = false, val muted: Boolean = false,
    val deflate: Boolean = false, val clientReset: Boolean = false, val serverReset: Boolean = false,
    val sentJsonBytes: Long = 0, val receivedJsonBytes: Long = 0, val queuedBytes: Long = 0,
    val units: Long = 0, val silentUnits: Long = 0, val droppedFrames: Long = 0,
    val captureEncodeMs: Long = 0, val jpegBytes: Long = 0, val firstResponseMs: Long? = null,
    val audioQueueMs: Int = 0, val audioDrops: Long = 0, val kv: Long? = null,
    val rejectedCalls: Int = 0, val committedIndex: Long = -1
)

/** Callbacks must enqueue work and return immediately. Never log payloads. */
internal interface Events {
    fun state(value: Stats)
    fun tool(id: String, name: String, arguments: JSONObject)
    fun subtitle(delta: String)
    fun spokenEnd(reason: String, replacement: String?) {}
    fun started(index: Long, inputId: String, tools: JSONArray, external: JSONArray) {}
    fun committed(index: Long) {}
    fun metric(kv: Long) {}
}

internal interface Media : AutoCloseable {
    fun start(unit: (ShortArray) -> Unit, stop: (String) -> Unit)
    fun valid(): Boolean
    fun capture(profile: Profile): Frame?
    fun play(samples: FloatArray, rate: Int)
    fun mute(value: Boolean)
    fun report(stats: Stats): Stats = stats
    override fun close()
}

/** Revalidate the same protected view after serialization, immediately before enqueue. */
internal class Frame private constructor(
    val jpeg: ByteArray, val width: Int, val height: Int,
    val current: () -> Boolean, private val stamp: (() -> Boolean)?,
    private val consumed: java.util.concurrent.atomic.AtomicBoolean,
    val commit: ((() -> Boolean) -> Boolean)? = null,
) {
    constructor(jpeg: ByteArray, width: Int, height: Int, current: () -> Boolean) :
        this(jpeg, width, height, current, null, java.util.concurrent.atomic.AtomicBoolean())

    constructor(jpeg: ByteArray, width: Int, height: Int,
                commit: (() -> Boolean) -> Boolean, current: () -> Boolean) :
        this(jpeg, width, height, current, null, java.util.concurrent.atomic.AtomicBoolean(), commit)

    // The capture adapter owns the immutable page identity. Never rebuild it from
    // the current package. The commit predicate must only read volatile state.
    fun scoped(check: () -> Boolean): Frame {
        require(stamp == null)
        return Frame(jpeg, width, height, current, check, consumed, commit)
    }
    // Legacy/test providers lack a cheap generation stamp. Recheck their
    // original proof after media validation, still outside the engine lock.
    fun validate(media: Media): Boolean = current() && media.valid() && (stamp != null || current())
    fun claim(): Boolean = consumed.compareAndSet(false, true) && stamp?.invoke() != false
}
