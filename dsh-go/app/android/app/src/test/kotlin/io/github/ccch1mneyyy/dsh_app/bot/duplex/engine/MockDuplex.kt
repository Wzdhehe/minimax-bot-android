// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot.duplex.engine

import org.json.JSONObject

/** B/C synthetic fixture. No Android context, WebSocket, credentials or capture. */
internal class MockDuplex(private val listener: Events) : Duplex {
    private var state = Stats()
    private val issued = mutableSetOf<String>()
    private val waiting = mutableSetOf<String>()
    private val live get() = state.phase == Phase.LIVE

    override fun connect() {
        if (state.phase != Phase.NEW) return
        state = state.copy(phase = Phase.LIVE, recording = true)
        listener.state(state)
    }

    fun invoke(id: String, name: String, args: JSONObject) {
        if (live && issued.add(id)) {
            waiting.add(id)
            listener.tool(id, name, args)
        }
    }

    fun speak(text: String) {
        if (live) listener.subtitle(text)
    }

    override fun result(callId: String, content: String) = live && waiting.remove(callId)
    override fun external(eventId: String, content: String) = live && eventId.isNotBlank()
    override fun stats() = state

    override fun mute(value: Boolean) {
        if (!live) return
        state = state.copy(muted = value)
        listener.state(state)
    }

    override fun close() {
        if (state.phase == Phase.CLOSED) return
        state = state.copy(phase = Phase.CLOSED, terminal = "user_end", recording = false)
        listener.state(state)
    }
}
