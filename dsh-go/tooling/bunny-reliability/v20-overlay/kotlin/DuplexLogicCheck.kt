// SPDX-License-Identifier: AGPL-3.0-only
// Independent JVM harness over actual product DuplexState.kt
// (DuplexControls and DuplexCaption) with synthetic in-memory ports/stubs.
package io.github.ccch1mneyyy.dsh_app.bot

private fun ok(value: Boolean, message: String) {
    if (!value) throw AssertionError(message)
}

private class FakePort : DuplexPort {
    val calls = mutableListOf<String>()
    var closed = false
    var throwOnMic = false
    override fun start(generateAudio: Boolean) { calls += "start:$generateAudio" }
    override fun microphone(enabled: Boolean) {
        if (throwOnMic) throw IllegalStateException("synthetic_mic_failure")
        calls += "microphone:$enabled"
    }
    override fun playback(enabled: Boolean) { calls += "playback:$enabled" }
    override fun answer(command: String, allow: Boolean) { calls += "answer:$command:$allow" }
    override fun pauseActions(paused: Boolean) { calls += "pauseActions:$paused" }
    override fun close() { closed = true; calls += "close" }
}

private fun controls() {
    val port = FakePort()
    var valid = true
    var created = 0
    val c = DuplexControls(generates = true, valid = { valid }, create = { created++; port })
    ok(!c.running && c.phase == DuplexPhase.IDLE, "idle controls")
    ok(c.start(), "first start")
    ok(created == 1 && c.running && c.mic && c.sound, "started state")
    ok(port.calls == listOf("start:true"), "start call: " + port.calls)
    ok(!c.start(), "double start rejected")
    val ticket0 = c.ticket() ?: error("initial playback ticket missing")
    ok(c.accepts(ticket0), "initial playback ticket valid")

    c.microphone()
    ok(!c.mic && port.calls.last() == "microphone:false", "mute forwards false")
    ok(c.ticket() == ticket0 && c.accepts(ticket0), "mute does not invalidate playback ticket")
    c.microphone()
    ok(c.mic && port.calls.last() == "microphone:true", "unmute forwards true")

    c.speaker()
    ok(!c.sound && port.calls.last() == "playback:false", "speaker off forwards false")
    val ticket1 = c.ticket()
    ok(ticket1 == null && !c.accepts(ticket0), "speaker off invalidates old playback chunks")
    c.speaker()
    ok(c.sound && port.calls.last() == "playback:true", "speaker on forwards true")
    val ticket2 = c.ticket() ?: error("new playback ticket missing")
    ok(ticket2 != ticket0 && c.accepts(ticket2) && !c.accepts(ticket0), "new ticket after re-enable")

    c.answer("cmd-1", true)
    ok(port.calls.last() == "answer:cmd-1:true", "approval forwarded")
    c.pause(true)
    ok(port.calls.last() == "pauseActions:true", "pause forwarded")
    c.pause(false)
    ok(port.calls.last() == "pauseActions:false", "resume forwarded")

    c.state(DuplexPhase.OPERATING)
    ok(c.phase == DuplexPhase.OPERATING && c.running, "phase accepted")
    valid = false
    c.state(DuplexPhase.LISTENING)
    ok(!c.running && c.phase == DuplexPhase.CLOSED && port.closed, "invalid scope closes session")
    ok(!c.running, "closed controls report not running")
    ok(c.start() == false, "closed controls cannot restart")
    ok(created == 1, "closed controls never create again")

    val failPort = FakePort().also { it.throwOnMic = true }
    val fail = DuplexControls(generates = false, valid = { true }, create = { failPort })
    ok(fail.start(), "failure fixture start")
    ok(fail.running && !fail.sound, "generateAudio false starts with sound off")
    fail.microphone()
    ok(!fail.running && failPort.closed, "port exception closes controls")
    fail.speaker()
    ok(!fail.running && !fail.sound, "speaker ignored after close")
    println("duplex controls passed")
}

private fun captions() {
    val c = DuplexCaption()
    ok(c.push("response.spoken.delta", 0, 1, "b") == null, "out-of-order delta buffers")
    ok(c.push("response.spoken.delta", 0, 0, "a") == "ab", "contiguous deltas emit")
    ok(c.push("response.spoken.delta", 0, 0, "dup") == null, "duplicate sequence rejected")
    ok(c.push("response.spoken.delta", 0, 2, "c") == "abc", "next delta appends")
    ok(c.push("response.spoken.delta", 0, 40, "gap") == null, "large gap rejected")
    ok(c.push("turn_eos", 0, 3, "abc final") == "abc final", "turn eos replaces final")
    ok(c.push("response.spoken.delta", 0, 4, "late") == null, "delta after eos rejected")
    ok(c.push("response.spoken.delta", 1, 0, "next") == "next", "next turn resets")
    ok(c.push("response.spoken.delta", -1, 0, "neg") == null, "negative ordinal rejected")
    ok(c.push("response.spoken.delta", 0, 0, "old") == null, "older ordinal rejected")
    c.retire()
    ok(c.push("response.spoken.delta", 1, 1, "late") == null, "retired current turn drops late delta")
    ok(c.push("response.spoken.delta", 2, 0, "fresh") == "fresh", "new turn after retirement accepted")
    val unsafe = DuplexCaption()
    ok(unsafe.push("response.spoken.delta", 0, 0, "x{}y") == null, "markup-like text dropped")
    ok(unsafe.push("response.spoken.delta", 0, 1, "after") == null, "turn ends after non-displayable text")
    ok(unsafe.push("response.spoken.delta", 1, 0, "clean") == "clean", "new turn recovers")
    val long = "a".repeat(4097)
    ok(unsafe.push("response.spoken.delta", 2, 0, long) == null, "overlong delta rejected")
    val closed = DuplexCaption()
    ok(closed.push("response.spoken.delta", 0, 0, "ok") == "ok", "pre-close accepted")
    closed.close()
    ok(closed.push("response.spoken.delta", 1, 0, "no") == null, "closed caption rejects")
    println("duplex captions passed")
}

fun main() {
    controls()
    captions()
    println("V20 DuplexLogicCheck: all assertions passed")
}
