// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import io.github.ccch1mneyyy.dsh_app.accounts.Vault
import java.security.MessageDigest
import java.util.UUID
import org.json.JSONObject

internal fun duplexId(value: String): String =
    MessageDigest.getInstance("SHA-256").digest(value.toByteArray()).joinToString("") {
        "%02x".format(it)
    }

internal data class DuplexView(
    val version: String,
    val enabled: Boolean,
    val generateAudio: Boolean,
    val hasKey: Boolean,
    val keyId: String,
) {
    fun map() =
        mapOf(
            "version" to version,
            "enabled" to enabled,
            "generateAudio" to generateAudio,
            "hasKey" to hasKey,
        )
}

/** Serialized on the native settings worker. Only view().map() is exported to Dart. */
internal class DuplexStore(private val binding: String, private val vault: Vault) {
    private fun snapshot(row: JSONObject?): DuplexView {
        val hasKey = row?.optString("secret")?.isNotBlank() == true
        return DuplexView(
            duplexId(binding + "|" + row?.optString("revision")),
            hasKey && row?.optBoolean("enabled") == true,
            hasKey && row?.optBoolean("audio") == true,
            hasKey,
            row?.optString("keyId").orEmpty(),
        )
    }

    fun view() = snapshot(vault.read())

    fun update(op: String, args: Map<*, *>): DuplexView {
        val row = vault.read() ?: JSONObject()
        val before = snapshot(if (row.length() == 0) null else row)
        require(args["version"] == before.version)
        if (op == "delete") {
            vault.write(null)
            return snapshot(null)
        }
        val next = JSONObject(row.toString())
        when (op) {
            "general",
            "enable" -> require(before.hasKey)
            "save" -> {
                val key = args["key"] as? String
                require(before.hasKey || key != null)
                if (key != null) {
                    require(
                        key.isNotEmpty() &&
                            key.length <= 8192 &&
                            key.none { it.isWhitespace() || it.isISOControl() }
                    )
                    next.put("secret", key).put("keyId", UUID.randomUUID().toString())
                }
                next.put(
                    "audio",
                    args["generateAudio"] as? Boolean ?: throw IllegalArgumentException(),
                )
            }
            else -> throw IllegalArgumentException()
        }
        next.put("enabled", op != "general").put("revision", UUID.randomUUID().toString())
        vault.write(next)
        return snapshot(next)
    }

    fun credential(version: String): String {
        val row = requireNotNull(vault.read())
        val v = snapshot(row)
        require(v.enabled && version == v.version)
        return row.getString("secret")
    }
}

internal enum class DuplexPhase(val title: String) {
    IDLE("待开始"),
    CONNECTING("连接中"),
    LISTENING("正在听"),
    OBSERVING("观察屏幕"),
    OPERATING("正在操作"),
    RECOVERING("正在恢复会话"),
    TAKEOVER("需要用户接管"),
    ERROR("连接已断开"),
    RESTRICTED("页面受限或授权失效"),
    NETWORK("网络连接失败"),
    KEY("API Key 无效"),
    BALANCE("余额不足"),
    MODEL("无模型访问权限"),
    CAPTURE("窗口截图不可用"),
    MIC("麦克风不可用"),
    CLOSED("会话已结束");

    val terminal get() = when (this) {
        ERROR, CLOSED, RESTRICTED, NETWORK, KEY, BALANCE, MODEL, CAPTURE, MIC -> true
        else -> false
    }

    companion object {
        fun failure(code: String?) = when (code) {
            "http_401", "invalid_api_key", "unauthorized" -> KEY
            "http_402", "insufficient_balance", "insufficient_quota" -> BALANCE
            "http_403", "permission_denied", "model_access_denied" -> MODEL
            "disconnected", "ready_timeout", "timeout", "network_lost" -> NETWORK
            "capture_failed", "resolution_changed" -> CAPTURE
            "microphone_failed", "focus_lost" -> MIC
            else -> ERROR
        }
    }
}

/** One Omni transport. Calls on main must be nonblocking; close revokes capture immediately. */
internal interface DuplexPort {
    fun start(generateAudio: Boolean)

    fun microphone(enabled: Boolean)

    /** false must stop the sink and flush old frames; true admits only new frames. */
    fun playback(enabled: Boolean)

    fun answer(command: String, allow: Boolean)

    fun pauseActions(paused: Boolean)

    fun close()
}

internal class DuplexControls(
    val generates: Boolean,
    private val valid: () -> Boolean,
    private val create: () -> DuplexPort?,
) {
    var phase = DuplexPhase.IDLE
        private set

    var mic = false
        private set

    var sound = false
        private set

    // Stamp chunks on arrival. A rechecks immediately before enqueueing decoded audio.
    @Volatile private var playbackGeneration = 0L

    fun ticket(): Long? = playbackGeneration.takeIf { running && it % 2L == 1L }

    fun accepts(ticket: Long) = this.ticket() == ticket

    @Volatile private var port: DuplexPort? = null
    val running
        get() = port != null

    fun start(): Boolean {
        if (running || phase != DuplexPhase.IDLE || !valid()) return false
        val engine = runCatching { create() }.getOrNull() ?: return false
        port = engine
        mic = true
        sound = generates
        if (sound) playbackGeneration++
        return invoke { it.start(generates) }
    }

    private fun invoke(call: (DuplexPort) -> Unit): Boolean {
        val engine = port ?: return false
        if (!valid()) {
            close()
            return false
        }
        return try {
            call(engine)
            true
        } catch (_: Exception) {
            close()
            false
        }
    }

    fun state(next: DuplexPhase) {
        if (!running || next == DuplexPhase.IDLE) return
        if (!valid() || next.terminal) {
            close()
            if (next.terminal) phase = next
        } else phase = next
    }

    fun microphone() {
        if (invoke { it.microphone(!mic) } && running) mic = !mic
    }

    fun speaker() {
        if (!running || !generates) return
        playbackGeneration++
        if (invoke { it.playback(!sound) } && running) sound = !sound
    }

    fun answer(command: String, allow: Boolean) {
        invoke { it.answer(command, allow) }
    }

    fun pause(paused: Boolean) {
        invoke { it.pauseActions(paused) }
    }

    fun close() {
        val old = port
        port = null
        mic = false
        sound = false
        phase = DuplexPhase.CLOSED
        if (old != null) runCatching { old.close() }
    }
}

/** A normalizes spoken deltas to zero-based contiguous indices within each monotonic turn. */
internal class DuplexCaption {
    private val pending = mutableMapOf<Long, String>()
    private var turn = -1L
    private var index = 0L
    private var text = ""
    private var ended = false
    private var closed = false

    private fun displayable(value: String) =
        value.none { it in "{}[]<>" || (it.isISOControl() && it != '\n' && it != '\t') }

    fun push(type: String, ordinal: Long, seq: Long, value: String): String? {
        if (
            closed ||
                ordinal < 0 ||
                ordinal < turn ||
                seq < 0 ||
                value.length > 4096 ||
                type != "response.spoken.delta" && type != "turn_eos"
        )
            return null
        if (ordinal > turn) {
            turn = ordinal
            index = 0
            text = ""
            ended = false
            pending.clear()
        }
        if (ended) return null
        if (!displayable(value)) {
            ended = true
            pending.clear()
            return null
        }
        if (type == "turn_eos") {
            ended = true
            pending.clear()
            text = value
            return text
        }
        if (seq < index || seq - index >= 32 || pending.containsKey(seq)) return null
        pending[seq] = value
        val before = text
        while (true) {
            val delta = pending.remove(index) ?: break
            text = (text + delta).takeLast(4096)
            index++
        }
        return text.takeIf { it != before }
    }

    // Never reassemble speech from a restricted foreground, including late full_text.
    fun retire(through: Long = turn) {
        turn = maxOf(turn, through)
        ended = true
        pending.clear()
        text = ""
    }

    fun close() {
        closed = true
        retire()
    }
}


// Main-thread only. A late callback must never unlock the next gesture.
internal class DuplexAction(
    private val fence: SkyFence,
    private val unschedule: (Runnable) -> Unit,
    private val acknowledge: (unknown: Boolean) -> Unit,
    private val reply: (Map<String, Any>?) -> Unit,
) : Runnable {
    private var finished = false
    init { check(fence.begin()) }
    override fun run() = finish(null)
    fun finish(result: Map<String, Any>?) {
        if (finished) return
        finished = true
        fence.end()
        unschedule(this)
        acknowledge(result == null || result["unknown"] == true)
        reply(result)
    }
}
