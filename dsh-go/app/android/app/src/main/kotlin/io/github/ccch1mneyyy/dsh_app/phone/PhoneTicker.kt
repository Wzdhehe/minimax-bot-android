// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.phone

/** Task cleanup is independent of activity visibility and the observer channel.
 * Recovery is requested only by the existing keeper, never by a subscription. */
internal class PhoneTicker(
    private val schedule: (Long, () -> Unit) -> (() -> Unit),
    private val demand: () -> Demand,
    private val expire: () -> Unit,
    private val keep: () -> Unit,
    private val publish: () -> Unit,
) {
    class Demand(
        val task: Boolean,
        enabled: Boolean,
        visible: Boolean,
        observed: Boolean,
        recovering: Boolean,
    ) {
        val watch = enabled && visible && observed
        val repair = enabled && recovering
        val needed = task || watch || repair
    }

    private var generation = 0L
    private var cancel: (() -> Unit)? = null
    private var running = false

    // Read the latest state rather than trusting possibly reordered task snapshots.
    // A callback can synchronously end a task and call refresh again.
    @Synchronized fun refresh() {
        if (running) return
        if (!demand().needed) {
            generation++
            cancel?.invoke()
            cancel = null
        } else if (cancel == null) {
            val ticket = ++generation
            cancel = schedule(2000L) { tick(ticket) }
        }
    }

    private fun tick(ticket: Long) {
        synchronized(this) {
            if (ticket != generation || running) return
            cancel = null
            running = true
        }
        try {
            if (demand().task) expire()
            if (demand().repair) keep()
            if (demand().watch) publish()
        } finally {
            synchronized(this) {
                running = false
                refresh()
            }
        }
    }
}
