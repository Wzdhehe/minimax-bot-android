// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

/** Main-thread transitions, lock-free reads from capture and broker workers.
 * A fresh identity is essential even when A -> B -> A reuses a window id. */
internal class SkydivePolicy(private val invalidate: () -> Unit) {
    // Window changes invalidate page identity but preserve an uninterrupted
    // same-app target. A return from another app always has a new target id.
    class Page(val app: String, val window: Int, val id: String) {
        private var retired = false
        @Synchronized internal fun retire() { retired = true }
        // Only a nonblocking queue insertion belongs here. Never call Binder
        // or the lifecycle callbacks while holding this monitor.
        @Synchronized fun enqueue(send: () -> Boolean): Boolean = !retired && send()
    }

    @Volatile var current: Page? = null
        private set
    private var closed = false

    fun switch(app: String?, window: Int, allowed: Boolean): Boolean {
        if (closed) return false
        val prior = current
        val next = app?.takeIf { allowed && it.isNotBlank() && window >= 0 }
        if (prior?.app == next && (next == null || prior?.window == window)) return false
        prior?.retire()
        current = null
        if (prior != null) invalidate()
        if (!closed && next != null) current = Page(next, window,
            prior?.takeIf { it.app == next }?.id ?: java.util.UUID.randomUUID().toString())
        return true
    }

    fun accepts(page: Page, app: String?, window: Int) =
        page === current && app == page.app && page.window == window

    fun close() {
        if (closed) return
        closed = true
        val active = current != null
        current?.retire()
        current = null
        if (active) invalidate()
    }
}
