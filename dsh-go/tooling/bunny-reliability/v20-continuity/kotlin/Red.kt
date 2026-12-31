// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import io.github.ccch1mneyyy.dsh_app.bot.duplex.engine.Frame
import io.github.ccch1mneyyy.dsh_app.bot.duplex.engine.Phase
import io.github.ccch1mneyyy.dsh_app.bot.duplex.engine.Stats
import kotlin.system.exitProcess

// Red test for the 4b134ef TOCTOU between OmniEngine.append line 275
// (frame.current()) and line 288 (send inside synchronized). The interleaving
// is forced by the frame callback; host fakes stand in for socket/media.
fun main() {
    val media = EngineMedia(validResult = true) // routedWindow.valid stays true after eligible switch
    val events = EngineEvents()
    val socket = FakeSocket()
    val engine = makeOmniEngine(media, events)
    injectSocket(engine, socket)
    injectState(engine, Stats(phase = Phase.LIVE))
    var switched = false
    var proofCalls = 0
    val frame = Frame(byteArrayOf(9, 8, 7), 10, 20) {
        proofCalls++
        if (proofCalls == 1) {
            // Foreground event lands immediately after the final frame.current() read.
            switched = true
            true
        } else {
            // Real duplexWindow Frame.current() calls verify(); after a window switch
            // SkydiveBridge.page() === epoch is false and ensurePhone throws PhoneStop.
            throw IllegalStateException("window_changed-after-check")
        }
    }
    var failure: String? = null
    try {
        invokeAppend(engine, frame)
        if (socket.sent.isNotEmpty()) {
            failure = "old frame was enqueued after proof scope changed: sent=" + socket.sent.size +
                " switched=" + switched + " proofCalls=" + proofCalls
        }
    } catch (t: Throwable) {
        // A thrown proof exception is wrapped by sample() into capture_failed; direct
        // append calls should not throw. Record any unexpected throw as a failure.
        failure = "unexpected throw: " + t
    } finally {
        engine.stop("red_cleanup")
    }
    if (failure != null) {
        println("RED " + failure)
        exitProcess(1)
    }
    println("GREEN no stale frame enqueued after proof scope changed")
    exitProcess(0)
}
