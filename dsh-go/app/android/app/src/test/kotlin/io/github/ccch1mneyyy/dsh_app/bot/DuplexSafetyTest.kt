// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import org.junit.Assert.*
import org.junit.Test

class DuplexSafetyTest {
    @Test fun lateCompletionCannotReleaseNextFence() {
        val fence = SkyFence("s")
        assertTrue(fence.render("s", "", 0))
        val ui = SkyPresentation()
        var pending = 0
        var replies = 0
        var unknown = 0
        repeat(1000) { n ->
            pending++
            val action = DuplexAction(fence, { pending-- }, { uncertain ->
                ui.paused(true)
                assertEquals(n % 5 >= 2, uncertain)
            }) { outcome ->
                replies++
                if (outcome?.get("ok") != true) unknown++
            }
            ui.paused(fence.pause())
            assertTrue(ui.pending)
            when (n % 5) {
                0 -> action.finish(mapOf("ok" to true))
                1 -> action.finish(mapOf("error" to "denied"))
                2 -> action.finish(mapOf("unknown" to true))
                3 -> action.run()
                else -> action.finish(null)
            }
            assertTrue(ui.canResume)
            assertTrue(fence.resume())
            ui.resumed()
            assertTrue(fence.begin())
            action.run()
            action.finish(mapOf("ok" to true))
            assertTrue(fence.executing())
            fence.end()
        }
        assertEquals(0, pending)
        assertEquals(1000, replies)
        assertEquals(800, unknown)
    }

    @Test fun typedFailures() {
        for ((code, expected) in mapOf("http_401" to DuplexPhase.KEY,
            "http_402" to DuplexPhase.BALANCE, "model_access_denied" to DuplexPhase.MODEL,
            "disconnected" to DuplexPhase.NETWORK, "microphone_failed" to DuplexPhase.MIC,
            "capture_failed" to DuplexPhase.CAPTURE, "unexpected" to DuplexPhase.ERROR)) {
            assertEquals(expected, DuplexPhase.failure(code))
            assertTrue(expected.terminal)
        }
    }
}
