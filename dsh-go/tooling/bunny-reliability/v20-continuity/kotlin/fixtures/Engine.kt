// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot.duplex.engine

import android.app.Activity

// Independently written engine-service fixture. It exposes the same
// Ticket/begin surface DuplexLink compiles against, with controls for tests.
// WindowGrant is the real type declared by the product NativeMedia.kt.
internal class DuplexService {
    enum class StartMode { READY, LOST, DEFERRED }

    class Ticket {
        var keepAlive = false
        var readyFlag = true
        var cancelCount = 0
        val micCalls = mutableListOf<Boolean>()
        var beginCount = 0
        var lastGrant: WindowGrant? = null
        var lastSetup: Setup? = null
        var lastKey: String? = null
        var lastEvents: Events? = null
        var onBegin: ((WindowGrant, Setup, String, Events) -> Duplex)? = null
        fun ready() = readyFlag
        fun cancel() { cancelCount++ }
        fun microphone(enabled: Boolean) { micCalls.add(enabled) }
        fun begin(grant: WindowGrant, setup: Setup, key: String, events: Events): Duplex {
            beginCount++
            lastGrant = grant
            lastSetup = setup
            lastKey = key
            lastEvents = events
            return onBegin?.invoke(grant, setup, key, events) ?: error("no engine")
        }
    }

    companion object {
        val created = mutableListOf<Ticket>()
        var startMode = StartMode.READY
        var pendingReady: ((Ticket) -> Unit)? = null
        fun userStart(a: Activity, ready: (Ticket) -> Unit, lost: () -> Unit): Ticket {
            val ticket = Ticket()
            created.add(ticket)
            when (startMode) {
                StartMode.READY -> ready(ticket)
                StartMode.LOST -> lost()
                StartMode.DEFERRED -> pendingReady = ready
            }
            return ticket
        }
        fun reset() {
            created.clear()
            pendingReady = null
            startMode = StartMode.READY
        }
    }
}
