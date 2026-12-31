package io.github.ccch1mneyyy.dsh_app.bot

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter

internal data class RootWindow(val windowId: Int, val packageName: String)

internal class BunnyPhoneService : Context() {
    override val packageName: String = "io.github.ccch1mneyyy.dsh_app.bunny.preview"
    var rootInActiveWindow: RootWindow? = RootWindow(11, "com.demo")
    var safeResume: Boolean = true
    var receiver: BroadcastReceiver? = null
    var receiverRegistered: Int = 0

    fun safeForResume(app: String): Boolean =
        safeResume && rootInActiveWindow?.packageName == app

    fun registerReceiver(receiver: BroadcastReceiver, filter: IntentFilter): Intent? {
        this.receiver = receiver
        receiverRegistered++
        return null
    }

    fun unregisterReceiver(receiver: BroadcastReceiver) {
        if (this.receiver === receiver) this.receiver = null
    }

    fun screenOff() {
        receiver?.onReceive(this, Intent(Intent.ACTION_SCREEN_OFF))
    }
}

internal object BunnyPhoneHost {
    var service: BunnyPhoneService? = null
    var targetPkg: String? = "com.demo"
    var busyFlag: Boolean = false
    var haltCount: Int = 0
    var clearCount: Int = 0
    var inScopeFlag: Boolean = true

    fun target(c: Context): String? = targetPkg
    fun busy(): Boolean = busyFlag
    fun haltBatch() { haltCount++ }
    fun clearTarget(c: Context) { clearCount++ }
    fun inScope(c: Context, app: String): Boolean = inScopeFlag && app == targetPkg

    fun reset() {
        service = null
        targetPkg = "com.demo"
        busyFlag = false
        haltCount = 0
        clearCount = 0
        inScopeFlag = true
    }
}

internal class SkydiveVoice(
    private val context: Context,
    private val emit: (Map<String, Any>) -> Unit,
) {
    fun prepareFromVisible(activity: Activity, reply: (Boolean) -> Unit) = reply(true)
    fun start(session: String, run: String, revision: Long, press: String) {}
    fun finish(id: String) {}
    fun cancel(id: String) {}
    fun dispose() {}
}

internal class SkyWindow(private val owner: SkydiveBridge.Session) {
    companion object {
        var last: SkyWindow? = null
        fun reset() { last = null }
    }

    var available: Boolean = false
    var editing: Boolean = false
    var expanded: Boolean = false
    var closed: Boolean = false
    var resumeCalls: Int = 0
    val selections = mutableListOf<Map<String, String>>()
    val renders = mutableListOf<Map<*, *>>()
    val notices = mutableListOf<String>()
    val modelTitle: String get() = "stub-model"

    init { last = this }

    fun mount() { available = true }
    fun expand(on: Boolean) { expanded = on }
    fun prepare(activity: Activity, reply: (Boolean) -> Unit) { reply(true) }
    fun targetReady() { available = true }
    fun leftTarget() { available = false }
    fun reconfigure() {}
    fun render(a: Map<*, *>) { renders.add(a) }
    fun notice(text: String) { notices.add(text) }
    fun resumed() { resumeCalls++ }
    fun paused(safe: Boolean) {}
    fun close() {
        closed = true
        available = false
    }
    fun select(option: Map<*, *>) {}
    fun approve(command: String) = owner.decide(command, true)
    fun deny(command: String) = owner.decide(command, false)
    fun resume() = owner.resume()
}
