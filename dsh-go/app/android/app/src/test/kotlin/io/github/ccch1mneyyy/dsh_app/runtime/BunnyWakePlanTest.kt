// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.runtime
import org.junit.Assert.*
import org.junit.Test

class BunnyWakePlanTest {
    @Test fun offlineStillWakesLocalAlarms(){
        val plan=BunnyWakePlan(5000,2000,false)
        assertFalse(plan.due(1999,true))
        assertFalse(plan.due(2000,false))
        assertTrue(plan.due(2000,true))
        assertTrue(plan.due(5000,false))
    }
    @Test fun noPendingOrEarlyAlarm(){
        assertFalse(BunnyWakePlan(0,0,false).due(100,true))
        assertFalse(BunnyWakePlan(500,500,false).due(499,true))
    }
    @Test fun watchdogCannotSlideOrOverrideEarlierAlarm(){
        val plan=BunnyWakePlan(0,0,true)
        assertEquals(120100L,plan.updated(100,0,false))
        assertEquals(120100L,plan.updated(5000,120100,true))
        assertEquals(240100L,plan.updated(120100,120100,true))
        assertEquals(10000L,plan.copy(at=10000).updated(5000,120100,true))
        assertEquals(0L,plan.copy(active=false).updated(5000,120100,true))
    }
}

class BunnyWakeDeliveryTest {
    @Test fun processRestartDoesNotRingTwiceAndSettledApprovalsCancel(){
        val first=BunnyNoticeLedger()
        val done=BunnyNotice("s","completed","r")
        val ask=BunnyNotice("s","permission","a")
        val posted=mutableListOf<BunnyNotice>()
        val cancelled=mutableListOf<BunnyNotice>()
        first.update(listOf(done),listOf(ask),false,{posted.add(it)},{cancelled.add(it)})
        val restored=BunnyNoticeLedger()
        restored.restore(first.delivered(),first.displayed())
        restored.update(listOf(done),emptyList(),false,{posted.add(it)},{cancelled.add(it)})
        assertEquals(listOf(done,ask),posted)
        assertEquals(listOf(ask),cancelled)
    }
}
