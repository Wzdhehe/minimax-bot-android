// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.runtime

internal data class BunnyNotice(val session: String, val kind: String, val id: String) {
    val group get() = "bunny|$session"
    val key get() = "$kind:$id"
    val attention get() = kind in setOf("ask", "permission", "mainAsk", "mainPermission")
}

/** Input is the bounded runtime snapshot, never a command or approval. */
internal class BunnyNoticeLedger {
    private var seen = emptySet<BunnyNotice>()
    private var waiting = emptySet<BunnyNotice>()

    // A blocked system post is not delivery. Retry only while the event
    // is still in the live snapshot; foreground consumption remains final.
    fun retry(event: BunnyNotice) { seen = seen - event }

    fun update(events: List<BunnyNotice>, pending: List<BunnyNotice>, foreground: Boolean,
               show: (BunnyNotice) -> Unit, cancel: (BunnyNotice) -> Unit) {
        val active = pending.toSet()
        (waiting - active).forEach(cancel)
        val current = events.toSet() + active
        val fresh = current - seen
        seen = current
        waiting = active
        if (!foreground) fresh.forEach(show)
    }

    fun retire(cancel: (BunnyNotice) -> Unit) {
        waiting.forEach(cancel)
        waiting = emptySet()
        seen = emptySet()
    }
}
