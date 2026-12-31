// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

internal data class SkyPosition(val x: Int, val y: Int, val captionY: Int?, val canRecord: Boolean)

internal data class SkyBounds(val left: Int, val top: Int, val right: Int, val bottom: Int) {
    fun place(
        x: Int,
        y: Int,
        w: Int,
        h: Int,
        offset: Int,
        d: Int,
        margin: Int,
        caption: Int,
        gap: Int,
    ): SkyPosition {
        val min = top + maxOf(0, d + margin - offset)
        val max = bottom - h
        val ok = max >= min && right - left >= w
        val floor = if (ok) min else top
        val room = caption + gap
        var pos =
            y.coerceIn(
                floor,
                maxOf(floor, if (caption > 0 && max - room >= floor) max - room else max),
            )
        val sub =
            when {
                caption <= 0 -> null
                pos + h + room <= bottom -> pos + h + gap
                pos - room >= top -> pos - room
                max - room >= top -> {
                    pos = max
                    max - room
                }
                else -> null
            }
        return SkyPosition(x.coerceIn(left, maxOf(left, right - w)), pos, sub, ok)
    }
}

internal class SkySlide(private val threshold: Int, private val slop: Int) {
    private var pointer = -1
    private var origin = 0f
    private var outside = false

    fun down(id: Int, y: Float) {
        pointer = id
        origin = y
        outside = false
    }

    fun move(id: Int, y: Float): Boolean? {
        if (id != pointer) return null
        outside = origin - y >= threshold - (if (outside) slop else 0)
        return outside
    }
}

internal data class SkyStamp(
    val session: String,
    val run: String,
    val revision: Long,
    val press: String,
    val target: String = "",
    val user: Int = 0,
)

internal interface SkyVoice {
    fun prepare(activity: android.app.Activity, reply: (Boolean) -> Unit) = reply(false)

    fun start(id: SkyStamp)

    fun finish(id: String)

    fun cancel(id: String)

    fun dispose()
}

internal class SkyInput(
    private val voice: SkyVoice,
    private val emit: (String, SkyStamp, String) -> Unit,
) {
    var voiceMode = false
        private set

    var active: SkyStamp? = null
        private set

    private enum class State {
        IDLE,
        STARTING,
        RECORDING,
        RELEASED,
        RECOGNIZING,
        CLOSED,
    }

    private var state = State.IDLE
    val held
        get() = state == State.STARTING || recording

    val recording
        get() = state == State.RECORDING

    fun toggle() {
        if (state == State.IDLE) voiceMode = !voiceMode
    }

    fun begin(id: SkyStamp, allowed: Boolean): Boolean {
        if (!voiceMode || !allowed || state != State.IDLE) return false
        active = id
        state = State.STARTING
        emit("pressStarted", id, "")
        if (active == id) voice.start(id)
        return true
    }

    fun up(cancel: Boolean) {
        val id = active ?: return
        if (!held) return
        if (cancel || !recording) {
            abort()
            return
        }
        state = State.RELEASED
        emit("pressReleased", id, "")
        if (active == id) voice.finish(id.press)
    }

    fun abort() {
        val id = active ?: return
        active = null
        state = State.IDLE
        voice.cancel(id.press)
        emit("voiceCancelled", id, "")
    }

    fun receive(id: SkyStamp, type: String, value: String): Boolean {
        if (active != id) return false
        state =
            when (type) {
                "recordingStarted" -> if (state == State.STARTING) State.RECORDING else return false
                "recognizing" -> if (state == State.RELEASED) State.RECOGNIZING else return false
                "transcript" -> if (!held && value.isNotBlank()) State.IDLE else return false
                "voiceCancelled",
                "voiceError" -> State.IDLE
                else -> return false
            }
        if (state == State.IDLE) active = null
        emit(type, id, value)
        return true
    }

    fun dispose() {
        if (state == State.CLOSED) return
        abort()
        state = State.CLOSED
        voice.dispose()
    }
}

// Only the actual Android action enters this fence. Reading, planning and speech never take it.
internal class SkyFence(private val session: String) {
    @Volatile
    var run = ""
        private set

    @Volatile
    var revision = -1L
        private set

    private var busy = false
    private var next: String? = null
    private var paused = false
    private val retired = mutableSetOf<String>()
    private val commands = mutableMapOf<String, Pair<List<Any>, String>>()

    @Synchronized
    fun render(s: String, r: String, v: Long): Boolean {
        if (
            s != session ||
                r in retired ||
                v < 0 ||
                v < revision ||
                (next != null && r != next) ||
                (next == null && run.isNotEmpty() && r != run)
        )
            return false
        run = r
        revision = v
        next = null
        awaitingGrant = null
        return true
    }

    // Allow the new command after its scoped grant, before Node's next render.
    private var awaitingGrant: String? = null
    @Synchronized fun activate(command: String): Boolean {
        if (paused || busy || command != awaitingGrant || next == null) return false
        awaitingGrant = null
        return true
    }
    // Keep manual pause and any in-flight action. A handoff awaiting a
    // grant for the previous page cannot reserve the executor forever.
    @Synchronized fun invalidatePage() {
        if (next != null) retired.remove(run)
        commands.entries.forEach { it.setValue(it.value.first to "stale") }
        next = null
        awaitingGrant = null
    }

    @Synchronized fun executing() = busy && !paused && awaitingGrant == null
    @Synchronized fun pending() = awaitingGrant != null

    @Synchronized
    fun begin(): Boolean {
        if (paused || busy || pending() || revision < 0) return false
        busy = true
        return true
    }

    @Synchronized
    fun end() {
        busy = false
    }

    @Synchronized
    fun pause(): Boolean {
        paused = true
        return !busy
    }

    @Synchronized
    fun resume(): Boolean {
        if (busy || next != null) return false
        paused = false
        return true
    }

    @Synchronized
    fun handoff(s: String, r: String, v: Long, n: String, id: String): String {
        val key = listOf(s, r, v, n)
        commands[id]?.let {
            return if (it.first == key) it.second else "stale"
        }
        if (
            s != session ||
                n in retired ||
                revision < 0 ||
                run != r ||
                revision != v ||
                paused ||
                next != null ||
                n.isBlank() ||
                (n == r && r.isEmpty()) ||
                id.isBlank() ||
                commands.size >= 2048
        )
            return "stale"
        if (n != r) retired.add(r)
        next = n
        awaitingGrant = id
        val result = if (busy) "unknown" else "stopped"
        if (busy) paused = true
        commands[id] = key to result
        return result
    }
}

internal class SkyCaptions {
    private var reply = ""
    private var sequence = -1L
    private var final = false
    private val retired = mutableSetOf<String>()

    fun clear() {
        if (reply.isNotEmpty()) retired.add(reply)
        reply = ""
        sequence = -1
        final = false
    }

    fun accept(id: String, seq: Long, done: Boolean): Boolean {
        if (id.isBlank() || id in retired || seq < 0 || retired.size >= 4096) return false
        if (id != reply) {
            clear()
            reply = id
        }
        if (final || seq <= sequence) return false
        sequence = seq
        final = done
        return true
    }
}

// Native owns the text. Compare edit generations even when the user changed
// the draft and then typed exactly the original string again.
internal class SkyDraft {
    private var version = 0L
    private var submitted = -1L
    var pending: String? = null
        private set

    fun edited() { version++ }

    fun begin(): String? {
        if (pending != null && submitted == version) return null
        submitted = version
        return java.util.UUID.randomUUID().toString().also { pending = it }
    }

    enum class Result { IGNORE, KEEP, CLEAR }

    fun settle(id: String, accepted: Boolean): Result {
        if (pending != id) return Result.IGNORE
        pending = null
        if (submitted != version) return Result.IGNORE
        return if (accepted) Result.CLEAR else Result.KEEP
    }
}
