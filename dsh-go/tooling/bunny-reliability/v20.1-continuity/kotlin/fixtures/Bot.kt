// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import android.os.FakeRuntime
import android.view.WindowManager
import io.github.ccch1mneyyy.dsh_app.bot.duplex.engine.WindowGrant

// Independently written mirror of the native bridge surface DuplexLink reads.
// SkyFence, SkydivePolicy, SkyPresentation, SkyDraft and PhoneCompletion used
// here are the real product classes; this file substitutes host services only.
internal class FakeRoot(val packageName: String, val windowId: Int)

internal class FakePhoneService {
    var packageName: String = "io.github.ccch1mneyyy.dsh_app"
    var rootPackage: String? = null
    var rootWindowId: Int = -1
    var rootInActiveWindow: FakeRoot? = null
    var safeResume: Boolean = true
    var capturing: Boolean = true
    var labels: String = "untrusted labels synthetic"
    var onDuplexWindow: ((String, () -> Boolean) -> WindowGrant)? = null
    val gestureCalls = mutableListOf<Map<String, Any>>()
    var gestureHandler: ((String, Map<*, *>, () -> Boolean, (Map<String, Any>) -> Unit) -> Unit)? = null

    fun canCaptureWindow() = capturing
    fun safeForResume(app: String) = safeResume
    @Suppress("UNCHECKED_CAST")
    fun <T> getSystemService(cls: Class<T>): T? =
        if (cls == WindowManager::class.java) cls.cast(WindowManager()) else null
    fun duplexWindow(app: String, current: () -> Boolean): WindowGrant =
        onDuplexWindow?.invoke(app, current) ?: error("no grant")
    fun duplexLabels(app: String): String = labels
    fun duplexGesture(app: String, step: Map<*, *>, valid: () -> Boolean, reply: (Map<String, Any>) -> Unit) {
        gestureCalls.add(mapOf("app" to app, "step" to step))
        gestureHandler?.invoke(app, step, valid, reply)
    }
}

internal object BunnyPhoneHost {
    var service: FakePhoneService? = null
    var busyFlag = false
    var halts = 0
    val grants = mutableListOf<String>()
    val blockedApps = mutableSetOf<String>()
    var scopeCheck: (FakePhoneService, String) -> Boolean = { _, _ -> true }
    fun busy() = busyFlag
    fun haltBatch() { halts++ }
    fun inScope(c: FakePhoneService, app: String) = scopeCheck(c, app)
    fun blocked(c: FakePhoneService): Set<String> = blockedApps
    fun duplexGrant(c: FakePhoneService, id: String, question: String, app: String) {
        grants.add(id + "|" + app)
    }
    fun reset() {
        service = null
        busyFlag = false
        halts = 0
        grants.clear()
        blockedApps.clear()
        scopeCheck = { _, _ -> true }
    }
}

internal class FakeSkyWindow {
    val pausedCalls = mutableListOf<Boolean>()
    val notices = mutableListOf<String>()
    var resumedCount = 0
    fun paused(value: Boolean) { pausedCalls.add(value) }
    fun notice(value: String) { notices.add(value) }
    fun resumed() { resumedCount++ }
}

internal object PhoneScope {
    fun skydive(app: String, blocked: Set<String>, supported: Boolean) =
        supported && app.isNotBlank() && app !in blocked
}

internal object SkydiveBridge {
    var duplex = false
    var current: Session? = null
    fun duplexOwner(id: String) = current?.takeIf { it.id == id && it.profile != null && !it.dead }
    fun page() = current?.takeIf { !it.dead }?.access?.current
    fun shutdown() { current = null; duplex = false }

    // Mirrors SkydiveBridge.Session members used by DuplexLink. The real
    // SkydivePolicy/SkyFence run all identity, page and handoff transitions.
    class Session(
        val id: String,
        var profile: Any? = null,
        val service: FakePhoneService = FakePhoneService(),
    ) {
        val fence = SkyFence(id)
        val access = SkydivePolicy {
            offered = null
            approved = null
            if (arrival == null) fence.invalidatePage()
            BunnyPhoneHost.haltBatch()
        }
        var arrival: ((Boolean) -> Unit)? = null
        var page = 0L
        var offered: Map<*, *>? = null
        var approved: String? = null
        var dead = false
        var paused = false
        var readyBlock = false
        var accessState: SkyAccess = SkyAccess.UNAVAILABLE
        var onRevoked: ((SkyAccess) -> Unit)? = null
        val pauseEvents = mutableListOf<Boolean>()
        val window = FakeSkyWindow()

        fun ackPause(show: () -> Unit = { window.paused(true) }) {
            if (!paused || dead) return
            FakeRuntime.post { if (SkydiveBridge.current === this && paused && !dead && fence.pause()) show() }
        }

        fun completion(show: () -> Unit = { window.paused(true) }) =
            PhoneCompletion(fence) { ackPause(show) }

        fun restricted(state: SkyAccess) {
            if (dead || state == SkyAccess.AVAILABLE) return
            access.current?.retire()
            accessState = state
            runCatching { onRevoked?.invoke(state) }
        }
        val target get() = access.current?.app.orEmpty()
        val targetId get() = access.current?.id.orEmpty()
        private fun pageId() = page.toString() + ":" + service.rootWindowId

        fun matches(a: Map<*, *>) = !dead && a["sessionId"] == id && a["runId"] == fence.run &&
            (a["revision"] as? Number)?.toLong() == fence.revision

        fun samePage(a: Map<*, *>) = a["targetId"] == targetId && a["app"] == target &&
            a["pageId"] == pageId() && service.safeForResume(target)

        fun valid(): Boolean {
            val bound = access.current ?: return false
            if (dead || service !== BunnyPhoneHost.service ||
                !BunnyPhoneHost.inScope(service, bound.app)) return false
            return service.rootPackage == bound.app && service.rootWindowId == bound.window
        }

        fun ready(forGrant: Boolean = false) =
            !dead && !paused && !readyBlock && access.current != null &&
                fence.revision >= 0 && (forGrant || !fence.pending())

        fun proof(a: Map<*, *>): Map<String, Any> {
            if (!matches(a) || !ready(forGrant = true) || !valid() || !service.safeForResume(target))
                return mapOf("ready" to false)
            return mapOf("ready" to true, "sessionId" to id, "runId" to fence.run,
                "revision" to fence.revision, "app" to target, "targetId" to targetId, "pageId" to pageId())
        }

        fun handoff(a: Map<*, *>, cmd: String): String {
            if (!matches(a) || !valid() || !samePage(a) || approved != cmd ||
                offered?.get("nextRunId") != a["nextRunId"]) return "stale"
            val before = fence.pending()
            if (!before && !ready()) return "stale"
            val status = fence.handoff(id, a["runId"] as? String ?: "",
                (a["revision"] as? Number)?.toLong() ?: return "stale",
                a["nextRunId"] as? String ?: "", cmd)
            if (!before && fence.pending()) {
                BunnyPhoneHost.haltBatch()
                if (status == "unknown") {
                    paused = true
                    window.paused(fence.pause())
                    pauseEvents.add(false)
                }
            }
            return status
        }

        fun pause(): String {
            paused = true
            val safe = fence.pause()
            BunnyPhoneHost.haltBatch()
            window.paused(safe)
            pauseEvents.add(safe)
            return if (safe) "stopped" else "unknown"
        }

        fun resume(): Boolean {
            if (!paused || access.current == null || !valid() || !service.safeForResume(target) ||
                !fence.resume()) return false
            paused = false
            window.resumed()
            return true
        }

        fun foreground(pkg: String?, windowId: Int, allowed: Boolean = true) {
            if (dead) return
            val eligible = pkg != null && allowed
            val previous = access.current
            accessState = when {
                eligible && windowId >= 0 -> SkyAccess.AVAILABLE
                pkg == null || pkg == service.packageName -> SkyAccess.UNAVAILABLE
                pkg in BunnyPhoneHost.blocked(service) -> SkyAccess.BLOCKED
                else -> SkyAccess.PROTECTED
            }
            if (previous != null && accessState != SkyAccess.AVAILABLE) restricted(accessState)
            if (!access.switch(pkg, windowId, eligible)) {
                if (access.current == null) page++
                return
            }
            page++
            val pending = arrival
            service.rootPackage = pkg
            service.rootWindowId = windowId
            service.rootInActiveWindow = pkg?.let { FakeRoot(it, windowId) }
            if (access.current == null && previous != null && !paused) pause()
            pending?.invoke(access.current != null && valid() && service.safeForResume(target))
        }
    }
}
