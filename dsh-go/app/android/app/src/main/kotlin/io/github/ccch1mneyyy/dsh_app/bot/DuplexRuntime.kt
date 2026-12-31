// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

/** A supplies one MiniCPM-o 5.5 Omni engine. No fallback recorder or transport. */
internal object DuplexRuntime {
    var create: ((DuplexRequest) -> DuplexPort)? = null
}

/** All event callbacks on main. The scope gate never substitutes for a PhoneGate grant. */
internal class DuplexRequest(
    val sessionId: String,
    private val access: SkydivePolicy,
    val credential: () -> String,
    val stillCurrent: () -> Boolean,
    val audioTicket: () -> Long?,
    val acceptsAudio: (Long) -> Boolean,
    val phase: (DuplexPhase) -> Unit,
    val spoken: (type: String, turn: Long, index: Long, text: String) -> Unit,
    val review: (Map<*, *>) -> Boolean,
) {
    // DuplexLink builds/checks its screen envelope synchronously on main.
    val target get() = requireNotNull(access.current).app
    val targetId get() = requireNotNull(access.current).id
}
