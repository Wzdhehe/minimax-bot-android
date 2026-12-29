// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.runtime

import org.junit.Assert.*
import org.junit.Test

class BunnyDeadlineTest {
    @Test fun transientFailureDoesNotForgetKnownDeadline() {
        val cadence = BunnyPollCadence()
        val plan = BunnyWakePlan(6500, 0, false)
        assertEquals(5000L, cadence.next(1000, plan, false, false, false))
        assertEquals(500L, cadence.next(6000, null, false, false, false))
        assertEquals(5000L, cadence.next(6500, null, false, false, false))
    }

    @Test fun supersededTimerUsesNewestPlanWithoutPollingNetworkDeadlinesOffline() {
        val policy = BunnyPollCadence()
        val idle = BunnyWakePlan(0, 0, false)
        policy.observe(idle.withExpiry(3000))
        assertEquals(500L, policy.next(2500, null, false, false, false))
        policy.observe(idle.copy(network = 2700))
        assertEquals(5000L, policy.next(2600, null, false, false, false))
        policy.observe(idle.copy(at = 10000))
        assertEquals(5000L, policy.next(4000, null, false, false, false))
        assertEquals(1000L, policy.next(9000, null, false, false, false))
        repeat(100) { assertEquals(5000L, policy.next(10000L + it, null, false, false, false)) }
    }

    @Test fun failedReadBeforeReminderAndLedgerRestart() {
        repeat(6) { sample ->
            for (legacy in listOf(true, false)) {
                val start = System.nanoTime()
                val deadline = 6500L
                val event = BunnyNotice("task", "reminder", "id")
                val cadence = BunnyPollCadence()
                var ledger = BunnyNoticeLedger()
                var now = 1000L
                var calls = 0
                val posted = mutableListOf<Long>()
                while (now <= 60000) {
                    calls++
                    val plan = when {
                        now == 6000L -> null
                        now < deadline -> BunnyWakePlan(deadline, 0, false)
                        else -> BunnyWakePlan(0, 0, false)
                    }
                    val changed = plan != null && ledger.update(
                        if (now >= deadline) listOf(event) else emptyList(), emptyList(), false,
                        { posted.add(now) }, { fail("unexpected cancel") },
                    )
                    if (changed) ledger = BunnyNoticeLedger().also { it.restore(ledger.delivered(), ledger.displayed()) }
                    val delay = cadence.next(now, plan, false, changed, false)
                    now += if (legacy && plan == null) 5000L else delay
                }
                val ns = System.nanoTime() - start
                assertEquals(listOf(if (legacy) 11000L else deadline), posted)
                if (sample > 0) println("DEADLINE $legacy $calls ${posted.single() - deadline} $ns")
            }
        }
    }
}
