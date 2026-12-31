// SPDX-License-Identifier: AGPL-3.0-only
// Independent V20.1 JVM checks over real DuplexState.kt + SkyState.kt (SkyFence).
// Synthetic in-memory port; no Android view inflation, audio or network.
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

private fun controlsAndPhases() {
    val port = FakePort()
    var valid = true
    var created = 0
    val c = DuplexControls(generates = true, valid = { valid }, create = { created++; port })
    ok(c.start() && created == 1 && c.running && c.mic && c.sound, "start")
    ok(!c.start(), "double start rejected")
    val ticket0 = c.ticket() ?: error("missing ticket")
    c.microphone()
    ok(!c.mic && port.calls.last() == "microphone:false", "mute forwards false")
    ok(c.ticket() == ticket0 && c.accepts(ticket0), "mute keeps playback ticket")
    c.microphone()
    ok(c.mic && port.calls.last() == "microphone:true", "unmute forwards true")
    c.speaker()
    ok(!c.sound && !c.accepts(ticket0) && c.ticket() == null, "speaker off invalidates old playback")
    c.speaker()
    val ticket2 = c.ticket() ?: error("new ticket")
    ok(c.sound && ticket2 != ticket0 && c.accepts(ticket2), "speaker re-enable creates new ticket")
    c.answer("cmd-1", true)
    ok(port.calls.last() == "answer:cmd-1:true", "approval forwarded")
    c.pause(true)
    ok(port.calls.last() == "pauseActions:true", "pause forwarded")
    c.state(DuplexPhase.LISTENING)
    ok(c.running && c.phase == DuplexPhase.LISTENING, "live phase accepted")
    c.state(DuplexPhase.RESTRICTED)
    ok(!c.running && c.phase == DuplexPhase.RESTRICTED && port.closed, "restricted closes and records phase")
    ok(!c.start(), "closed controls cannot restart")

    val phases = listOf(
        DuplexPhase.ERROR, DuplexPhase.CLOSED, DuplexPhase.RESTRICTED, DuplexPhase.NETWORK,
        DuplexPhase.KEY, DuplexPhase.BALANCE, DuplexPhase.MODEL, DuplexPhase.CAPTURE, DuplexPhase.MIC,
    )
    ok(phases.all { it.terminal }, "all terminal phases marked terminal")
    ok(listOf(DuplexPhase.IDLE, DuplexPhase.CONNECTING, DuplexPhase.LISTENING, DuplexPhase.OBSERVING,
        DuplexPhase.OPERATING, DuplexPhase.RECOVERING, DuplexPhase.TAKEOVER).none { it.terminal }, "non-terminal phases")
    ok(DuplexPhase.failure("http_401") == DuplexPhase.KEY, "401 -> key")
    ok(DuplexPhase.failure("http_402") == DuplexPhase.BALANCE, "402 -> balance")
    ok(DuplexPhase.failure("http_403") == DuplexPhase.MODEL, "403 -> model")
    ok(DuplexPhase.failure("ready_timeout") == DuplexPhase.NETWORK, "timeout -> network")
    ok(DuplexPhase.failure("capture_failed") == DuplexPhase.CAPTURE, "capture failure")
    ok(DuplexPhase.failure("microphone_failed") == DuplexPhase.MIC, "mic failure")
    ok(DuplexPhase.failure("weird_unknown") == DuplexPhase.ERROR, "unknown -> error")

    val failPort = FakePort().also { it.throwOnMic = true }
    val fail = DuplexControls(generates = false, valid = { true }, create = { failPort })
    ok(fail.start() && fail.running && !fail.sound, "generateAudio false starts sound off")
    fail.microphone()
    ok(!fail.running && failPort.closed, "port exception closes controls")
    println("duplex controls+phases passed")
}

private fun captions() {
    val c = DuplexCaption()
    ok(c.push("response.spoken.delta", 0, 1, "b") == null, "out-of-order buffers")
    ok(c.push("response.spoken.delta", 0, 0, "a") == "ab", "contiguous emits")
    ok(c.push("response.spoken.delta", 0, 0, "dup") == null, "duplicate rejected")
    ok(c.push("response.spoken.delta", 0, 40, "gap") == null, "large gap rejected")
    ok(c.push("turn_eos", 0, 2, "ab final") == "ab final", "eos replaces")
    ok(c.push("response.spoken.delta", 0, 3, "late") == null, "delta after eos rejected")
    ok(c.push("response.spoken.delta", 1, 0, "next") == "next", "next turn resets")
    c.retire()
    ok(c.push("response.spoken.delta", 1, 1, "late") == null, "retire drops current turn")
    ok(c.push("response.spoken.delta", 2, 0, "fresh") == "fresh", "new turn after retire")
    val unsafe = DuplexCaption()
    ok(unsafe.push("response.spoken.delta", 0, 0, "x{}y") == null, "markup-like rejected")
    ok(unsafe.push("response.spoken.delta", 0, 1, "after") == null, "ended after markup")
    ok(unsafe.push("response.spoken.delta", 1, 0, "clean") == "clean", "recovers next turn")
    ok(unsafe.push("response.spoken.delta", 2, 0, "a".repeat(4097)) == null, "overlong rejected")
    val closed = DuplexCaption()
    ok(closed.push("response.spoken.delta", 0, 0, "ok") == "ok", "pre-close accepted")
    closed.close()
    ok(closed.push("response.spoken.delta", 1, 0, "no") == null, "closed rejects")
    println("duplex captions passed")
}

private fun lateAction() {
    val fence = SkyFence("qa-action")
    ok(fence.render("qa-action", "run-1", 1), "render")
    val removed = mutableListOf<Runnable>()
    val acks = mutableListOf<Boolean>()
    val replies = mutableListOf<Map<String, Any>?>()
    val first = DuplexAction(fence, { removed += it }, { acks += it }, { replies += it })
    ok(!fence.pause(), "action holds fence while in flight")
    ok(!fence.resume(), "cannot resume while action is in flight")
    first.finish(mapOf("ok" to true))
    ok(removed.contains(first), "completion unschedules its timeout")
    ok(acks == listOf(false), "known result acknowledged as known")
    ok(replies.single()?.get("ok") == true, "reply forwarded")
    ok(fence.resume(), "fence resumes after action completes")

    val second = DuplexAction(fence, { removed += it }, { acks += it }, { replies += it })
    ok(!fence.pause(), "second action holds fence")
    first.finish(null)
    first.run()
    ok(!fence.pause(), "late callback from first action must not unlock second action")
    ok(acks == listOf(false), "late callback acknowledged nothing extra")
    second.finish(null)
    ok(acks == listOf(false, true), "timeout/unknown acknowledged unknown")
    ok(replies.size == 2 && replies[1] == null, "unknown replies null")
    ok(fence.pause(), "fence free after second completes")
    println("duplex late action passed")
}

fun main() {
    controlsAndPhases()
    captions()
    lateAction()
    println("V20.1 DuplexV201Check: all assertions passed")
}
