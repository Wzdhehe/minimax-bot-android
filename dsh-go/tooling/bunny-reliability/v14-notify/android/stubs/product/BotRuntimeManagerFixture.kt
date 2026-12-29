package io.github.ccch1mneyyy.dsh_app.runtime

import android.content.Context

/** Test double of BotRuntimeManager's wake ownership contract (see product BotRuntimeManager.kt). */
object BotRuntimeManager {
    var phase: String = "stopped"
    private var current: Any? = null
    private var wakeOwner: String? = null
    private var activeContext: Context? = null
    var launchRequested: Boolean = false
    val events = mutableListOf<String>()
    var observers = mutableListOf<() -> Unit>()

    fun reset() {
        phase = "stopped"; current = null; wakeOwner = null; activeContext = null; launchRequested = false
        events.clear(); observers.clear()
    }
    fun setRunningForTest(value: Boolean, phaseValue: String = "ready") {
        current = if (value) Any() else null
        phase = if (value) phaseValue else if (phaseValue == "ready") "stopped" else phaseValue
    }
    fun status(): Map<String, String> = mapOf("phase" to phase, "code" to "ok")
    fun beginWake(app: Context, owner: String): Boolean {
        synchronized(this) {
            if (current != null || launchRequested || !BunnyBackground.enabled(app)) return false
            attach(app)
            wakeOwner = owner
            BunnyBackground.running(app, true)
            events.add("beginWake")
            start(app)
            return true
        }
    }
    fun ownsWake(owner: String): Boolean = synchronized(this) { wakeOwner == owner }
    fun endWake(owner: String, settled: Boolean) {
        synchronized(this) {
            if (wakeOwner == owner) {
                wakeOwner = null
                events.add("endWake:$settled")
                if (settled) activeContext?.let { BunnyBackground.running(it, false) }
                stop()
            }
        }
    }
    fun start(context: Context) {
        synchronized(this) {
            launchRequested = false
            if (context is BotRuntimeService) wakeOwner = null
            if (current != null) return
            current = Any()
            phase = "ready"
            events.add("start:" + if (context is BotRuntimeService) "service" else "app")
        }
    }
    fun attach(context: Context) { activeContext = context.applicationContext }
    fun stop() {
        synchronized(this) {
            current = null
            phase = "stopped"
            events.add("stop")
        }
    }
    fun requestStart(context: Context) { events.add("requestStart") }
    fun observe(listener: () -> Unit) { observers.add(listener) }
    fun removeObserver(listener: () -> Unit) { observers.remove(listener) }
}
