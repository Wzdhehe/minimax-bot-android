// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import java.util.concurrent.atomic.AtomicBoolean

/** Cache only the package classification. Never cache a grant, a page
 * inspection, account state, a lock check or a blacklist decision. */
internal class PackageClassification {
    private var entry: Pair<String, Boolean>? = null

    @Synchronized fun eligible(app: String, enabled: Boolean, blocked: Set<String>,
                               classify: (String) -> Boolean): Boolean {
        if (!enabled || app.isBlank() || app in blocked) return false
        val result = entry?.takeIf { it.first == app }?.second
            ?: classify(app).also { entry = app to it }
        return PhoneScope.skydive(app, blocked, result)
    }

    @Synchronized fun invalidate() { entry = null }
}

/** A task can offer a plan for the foreground package. Returning directly
 * to Bunny for the approval card is allowed briefly. Never persist this hint.
 * It is not a grant and does not authorize reading a background window. */
internal class PhoneForeground(private val now: () -> Long) {
    @Volatile var app: String? = null
        private set
    private var returnUntil: Long? = null

    @Synchronized fun update(candidate: String?, inBunny: Boolean, eligible: Boolean): Boolean {
        val old = app
        if (inBunny && old != null) {
            val until = returnUntil ?: (now() + 60_000L).also { returnUntil = it }
            if (now() >= until) app = null
        } else {
            returnUntil = null
            app = candidate?.takeIf { eligible && it.isNotBlank() }
        }
        return old != app
    }

    @Synchronized fun clear() { app = null; returnUntil = null }
}

/** Exactly one completion owns end(). A late Android gesture callback may
 * arrive after a timeout, including after another action acquired the fence. */
internal class PhoneCompletion(private val fence: SkyFence, private val ack: () -> Unit) {
    private val done = AtomicBoolean()
    fun finish(): Boolean {
        if (!done.compareAndSet(false, true)) return false
        fence.end()
        ack()
        return true
    }
}

internal fun SkyAccess.denial(): Map<String, Boolean> = mapOf(
    "protected" to (this != SkyAccess.BLOCKED && this != SkyAccess.AVAILABLE),
    "blocked" to (this == SkyAccess.BLOCKED)
)
