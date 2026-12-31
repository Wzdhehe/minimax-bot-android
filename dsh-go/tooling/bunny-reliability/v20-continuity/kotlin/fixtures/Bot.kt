// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import android.view.accessibility.AccessibilityNodeInfo
import io.github.ccch1mneyyy.dsh_app.bot.duplex.engine.WindowGrant

// Independently written mirror of the native bridge surface DuplexLink reads.
// SkyFence and SkydivePolicy used here are the real product classes.
internal class FakePhoneService {
    var packageName: String = "io.github.ccch1mneyyy.dsh_app"
    var rootPackage: String? = null
    var rootWindowId: Int = -1
    var safeResume: Boolean = true
    var capturing: Boolean = true
    var labels: String = ""
    var rootInActiveWindow: AccessibilityNodeInfo? = null
    var onDuplexWindow: ((String, () -> Boolean) -> WindowGrant)? = null
    val gestureCalls = mutableListOf<Map<String, Any>>()

    fun canCaptureWindow() = capturing
    fun safeForResume(app: String) = safeResume
    fun <T> getSystemService(cls: Class<T>): T? = null
    fun duplexWindow(app: String, current: () -> Boolean): WindowGrant =
        onDuplexWindow?.invoke(app, current) ?: error("no grant")
    fun duplexLabels(app: String): String = labels
    fun duplexGesture(app: String, step: Map<*, *>, valid: () -> Boolean, reply: (Map<String, Any>) -> Unit) {
        gestureCalls.add(mapOf("app" to app, "step" to step))
    }
}

internal object BunnyPhoneHost {
    var service: FakePhoneService? = null
    var busyFlag = false
    var halts = 0
    val grants = mutableListOf<String>()
    var scopeCheck: (FakePhoneService, String) -> Boolean = { _, _ -> true }
    fun busy() = busyFlag
    fun haltBatch() { halts++ }
    fun inScope(c: FakePhoneService, app: String) = scopeCheck(c, app)
    fun duplexGrant(c: FakePhoneService, id: String, question: String, app: String) {
        grants.add(id + "|" + app)
    }
    fun reset() {
        service = null
        busyFlag = false
        halts = 0
        grants.clear()
        scopeCheck = { _, _ -> true }
    }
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
        val pauseEvents = mutableListOf<Boolean>()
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
                    pauseEvents.add(fence.pause())
                }
            }
            return status
        }

        fun pause(): String {
            paused = true
            val safe = fence.pause()
            BunnyPhoneHost.haltBatch()
            pauseEvents.add(safe)
            return if (safe) "stopped" else "unknown"
        }

        fun resume(): Boolean {
            if (!paused || access.current == null || !valid() || !service.safeForResume(target) ||
                !fence.resume()) return false
            paused = false
            return true
        }

        fun foreground(pkg: String?, windowId: Int, allowed: Boolean = true) {
            if (dead) return
            val eligible = pkg != null && allowed
            val previous = access.current
            if (!access.switch(pkg, windowId, eligible)) {
                if (access.current == null) page++
                return
            }
            page++
            val pending = arrival
            service.rootPackage = pkg
            service.rootWindowId = windowId
            if (access.current == null && previous != null && !paused) pause()
            pending?.invoke(access.current != null && valid() && service.safeForResume(target))
        }
    }
}
