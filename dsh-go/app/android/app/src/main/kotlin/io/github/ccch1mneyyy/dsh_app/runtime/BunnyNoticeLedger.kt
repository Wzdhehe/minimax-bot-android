// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.runtime

internal val bunnyNoticeCategories = setOf("chat", "completed", "failed", "ask", "permission", "schedule")

internal data class BunnyNotice(val session: String, val kind: String, val id: String) {
    val group get() = "bunny|$session"
    val key get() = "$kind:$id"
    val category get() = when (kind) {
        "mainAsk" -> "ask"
        "mainPermission" -> "permission"
        "reminder", "missed", "scheduleFailed", "scheduleUnknown" -> "schedule"
        else -> kind
    }
    val attention get() = category == "ask" || category == "permission"
}

/** Service-owned, bounded by the runtime snapshot. Taps are navigation only. */
internal class BunnyNoticeLedger {
    private var seen = mutableSetOf<BunnyNotice>()
    private var shared = false
    private val posted = mutableSetOf<BunnyNotice>()

    fun restore(delivered:Set<BunnyNotice>, displayed:Set<BunnyNotice>){
        seen=delivered.toMutableSet()
        shared=false
        posted.addAll(displayed)
    }
    // Copy-on-write: old views remain stable across update and retry.
    fun delivered():Set<BunnyNotice> = seen.also { shared=true }
    val postedCount get()=posted.size
    fun displayed()=posted.toSet()

    // A blocked system post is not delivery. Only live entries are retried.
    fun retry(event: BunnyNotice) {
        // Copy only if a caller holds a snapshot. A batch of rejected
        // posts or deferred foreground questions shares one writable set.
        if (shared) {
            seen = seen.toMutableSet()
            shared = false
        }
        seen.remove(event)
        posted.remove(event)
    }

    fun update(events: List<BunnyNotice>, pending: List<BunnyNotice>, foreground: Boolean,
               show: (BunnyNotice) -> Unit, cancel: (BunnyNotice) -> Unit,
               muted: Set<String> = emptySet(), inApp: (BunnyNotice) -> Boolean = { true }): Boolean {
        val current = events.toMutableSet().apply { addAll(pending) }
        // A failed post or a foreground question is removed from seen by retry().
        // Never suppress a retry, cancellation, or newly muted notification.
        if (current == seen && posted.all { it in current && it.category !in muted }) return false
        posted.filter { it !in current || it.category in muted }.forEach {
            cancel(it)
            posted.remove(it)
        }
        val fresh = current - seen
        seen = current
        shared = false
        for (event in fresh) {
            if (foreground) {
                // A pending decision may still need attention when the user
                // leaves. Completed events consumed in the app never replay.
                if (event.attention || !inApp(event)) retry(event)
            } else if (event.category !in muted) {
                posted.add(event)
                show(event)
            }
        }
        return true
    }

    fun retire(cancel: (BunnyNotice) -> Unit) {
        posted.filter { it.attention }.forEach(cancel)
        posted.clear()
        seen = mutableSetOf()
        shared = false
    }
}
