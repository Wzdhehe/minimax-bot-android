// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.phone

import org.junit.Assert.*
import org.junit.Test
import kotlin.system.measureNanoTime

class PhoneTickerTest {
    private class Fixture {
        var now = 0L
        val tasks = PhoneTasks({ now })
        var enabled = false
        var visible = true
        var observers = 0
        var recovering = false
        var granted = false
        var ticks = 0
        var checks = 0
        var repairs = 0
        var pushes = 0
        var expired = 0L
        var queued: (() -> Unit)? = null
        var duringPush = {}
        val pulse = PhoneTicker(
            schedule = { delay, run ->
                check(delay == 2000L && queued == null)
                queued = run
                val cancel: () -> Unit = { if (queued === run) queued = null }
                cancel
            },
            demand = { PhoneTicker.Demand(tasks.isActive, enabled, visible, observers > 0, recovering) },
            expire = { checks++; if (tasks.expireIdle()) expired = now },
            keep = { repairs++; recovering = granted },
            publish = { pushes++; duringPush() },
        )
        init { tasks.addListener { pulse.refresh() } }

        fun advance(count: Int) {
            repeat(count) {
                now += 2000
                val work = queued ?: return@repeat
                queued = null
                ticks++
                work()
            }
        }
    }

    @Test fun fixedDelayVersusDemandHour() {
        for (mode in listOf("disabled", "idle", "task", "visible", "background", "recovery")) {
            for (legacy in listOf(true, false)) repeat(6) { run ->
                val f = Fixture()
                f.enabled = mode != "disabled"
                f.visible = mode != "background"
                f.observers = if (mode in listOf("visible", "background")) 1 else 0
                f.recovering = mode == "recovery"
                f.granted = f.recovering
                if (mode == "task") f.tasks.begin()
                f.pulse.refresh()
                // Same virtual clock, original tick body with Android calls counted at the boundary.
                val ns = measureNanoTime {
                    if (legacy) repeat(1800) {
                        f.now += 2000
                        f.ticks++
                        f.checks++
                        if (f.tasks.expireIdle()) f.expired = f.now
                        f.repairs++
                        if (f.observers > 0) f.pushes++
                    } else f.advance(1800)
                }
                val expected = when {
                    legacy || mode == "visible" || mode == "recovery" -> 1800
                    mode == "task" -> 91
                    else -> 0
                }
                assertEquals(expected, f.ticks)
                assertEquals(if (mode == "task") 182000L else 0L, f.expired)
                if (run > 0) println("PHONE $mode $legacy ${f.ticks} ${f.checks} ${f.repairs} ${f.pushes} $ns")
            }
        }
    }

    @Test fun visibilityLastObserverAndStaleCallback() = with(Fixture()) {
        observers = 1
        pulse.refresh()
        assertNull(queued) // disabled, even with a listener
        enabled = true
        repeat(100) { pulse.refresh() }
        val stale = requireNotNull(queued)
        visible = false
        pulse.refresh()
        assertNull(queued)
        visible = true
        observers = 2
        pulse.refresh()
        stale()
        assertEquals(0, pushes)
        observers--
        pulse.refresh()
        advance(1)
        assertEquals(1, pushes)
        duringPush = { observers = 0; pulse.refresh() }
        advance(10)
        assertEquals(2, pushes)
        assertNull(queued)
    }

    @Test fun taskSurvivesBackgroundPauseAndInFlightUntilExpiry() = with(Fixture()) {
        enabled = true
        visible = false
        tasks.begin()
        tasks.setPaused(true)
        advance(100)
        assertTrue(tasks.isActive)
        tasks.setPaused(false)
        tasks.callStarted()
        advance(100)
        tasks.callEnded()
        advance(90)
        assertTrue(tasks.isActive)
        advance(1)
        assertFalse(tasks.isActive)
        assertNull(queued)
        assertEquals(0, pushes)
        tasks.begin()
        tasks.stop("stop")
        assertNull(queued)
        tasks.clearStop()
        tasks.begin()
        tasks.endTask()
        assertNull(queued)
    }

    @Test fun disconnectReconnectRevocationAndDisable() = with(Fixture()) {
        enabled = true
        recovering = true
        granted = true
        pulse.refresh()
        advance(2)
        recovering = false
        pulse.refresh()
        assertNull(queued)
        recovering = true
        pulse.refresh()
        granted = false
        advance(10)
        assertEquals(3, repairs)
        assertNull(queued)
        observers = 1
        pulse.refresh()
        enabled = false
        pulse.refresh()
        assertNull(queued)
    }
}
