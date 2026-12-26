// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.accounts

import java.time.Instant
import java.time.ZoneId
import org.junit.Assert.*
import org.junit.Test

class CalendarWindowTest {
    val zone=ZoneId.of("America/Los_Angeles")
    private fun at(s:String)=Instant.parse(s).toEpochMilli()
    @Test fun boundariesAndProjection(){
        val range=CalendarWindow("2026-03-08","2026-03-09",zone)
        val midnight=at("2026-03-08T08:00:00Z")
        val end=at("2026-03-09T07:00:00Z")
        assertNull(range.item(midnight-1,midnight,false,null))
        assertNull(range.item(end,end+1,false,null))
        val row=range.item(midnight-1,midnight+1,false,"x".repeat(500))!!
        assertEquals(120,row.getString("title").length)
        assertEquals(setOf("start","end","title","allDay"),row.keySet())
        assertEquals("2026-03-08",range.item(at("2026-03-08T00:00:00Z"),at("2026-03-09T00:00:00Z"),true,null)!!.getString("start"))
        assertNull(range.item(at("2026-03-09T00:00:00Z"),end,true,null))
    }
    @Test fun bounded(){
        for(end in listOf("2026-03-08","2026-03-07","2026-03-16","invalid"))
            assertTrue(runCatching{CalendarWindow("2026-03-08",end,zone)}.isFailure)
        CalendarWindow("2026-03-08","2026-03-15",zone)
    }
}
