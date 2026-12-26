// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.accounts

import java.time.ZonedDateTime
import org.junit.Assert.*
import org.junit.Test

class DeviceConnectorTest {
    @Test fun nextOccurrenceOnly() {
        val now = ZonedDateTime.parse("2026-05-04T15:30:20+08:00[Asia/Shanghai]")
        assertEquals(4, DeviceData.alarm("2026-05-04T15:31","出门",now).dayOfMonth)
        assertEquals(5, DeviceData.alarm("2026-05-05T07:00","",now).dayOfMonth)
        for (at in listOf("2026-05-04T15:30","2026-05-06T07:00","2026-05-05T16:00","2026-05-04T24:00"))
            assertThrows(IllegalArgumentException::class.java) { DeviceData.alarm(at,"",now) }
        assertThrows(IllegalArgumentException::class.java) { DeviceData.alarm("2026-05-04T15:31","a\nb",now) }
    }

    @Test fun rejectDstGapAndOverlap() {
        for ((start,at) in listOf("2026-03-08T00:00-05:00" to "2026-03-08T02:30",
            "2026-11-01T00:00-04:00" to "2026-11-01T01:30")) {
            assertThrows(IllegalArgumentException::class.java) {
                DeviceData.alarm(at,"",ZonedDateTime.parse("$start[America/New_York]"))
            }
        }
    }

    @Test fun areaFieldsOnly() {
        assertEquals("济南市 历下区", DeviceData.area("济南市","历下区"))
        assertEquals("北京", DeviceData.area("北京","北京"))
        assertEquals("", DeviceData.area(null,"a\nb"))
    }

    @Test fun roundedFreshLocation() {
        val result = DeviceData.approximate(30.123456,-70.56789,1800f,2000)
        assertEquals(30.12,result.getDouble("latitude"),0.0001)
        assertEquals(-70.57,result.getDouble("longitude"),0.0001)
        assertEquals(2600,result.getInt("radiusMeters"))
        for (age in listOf(-1L,120001L))
            assertThrows(IllegalArgumentException::class.java) { DeviceData.approximate(30.0,70.0,1f,age) }
        assertThrows(IllegalArgumentException::class.java) { DeviceData.approximate(Double.NaN,70.0,1f,0) }
    }

    @Test fun handoffOnlyConfirmsTimeMatch() {
        assertEquals("next_alarm_time_matches", DeviceData.alarmEvidence(60000L,61000L))
        assertEquals("unverified", DeviceData.alarmEvidence(60000L,null))
        assertEquals("unverified", DeviceData.alarmEvidence(60000L,120000L))
    }

    @Test fun staleOrLateFixCannotSatisfyLiveRequest() {
        assertFalse(DeviceData.fresh(100,99,200))
        assertFalse(DeviceData.fresh(100,201,200))
        assertFalse(DeviceData.fresh(100,101,12_000_000_101))
        assertTrue(DeviceData.fresh(100,120,130))
    }

    @Test fun nativeGrantMatchesVisibleConsentAndIsSingleUse() {
        var now = 1000L
        val gate = DeviceApproval { now }
        val id = "perm_12345678"
        val q = org.json.JSONObject("""{"approval":"perm_12345678","op":"location","mode":"precise",
            "owner":"local","revision":"r1","zone":"UTC","session":"s1","provider":"p","model":"m"}""")
        val card = mapOf("id" to id,"action" to "android_location_get","expires" to 5000L,
            "question" to "允许在前台定位一次，将精确经纬度发送给当前模型？\n本机位置 · UTC",
            "version" to DeviceApproval.version(listOf("local","r1","UTC","s1","p","m","android_location_get","precise")))
        assertThrows(IllegalArgumentException::class.java) { gate.consume(q) }
        gate.approve(card)
        gate.consume(q)
        assertThrows(IllegalArgumentException::class.java) { gate.consume(q) }
        assertThrows(IllegalArgumentException::class.java) { gate.approve(card) }
        for ((field,value) in listOf("session" to "s2","mode" to "area","revision" to "r2","model" to "m2")) {
            val once = DeviceApproval { now }
            once.approve(card)
            assertThrows(IllegalArgumentException::class.java) { once.consume(org.json.JSONObject(q.toString()).put(field,value)) }
        }
        val hidden = DeviceApproval { now }
        hidden.approve(card + ("question" to "读取时间"))
        assertThrows(IllegalArgumentException::class.java) { hidden.consume(q) }
        val expired = DeviceApproval { now }
        expired.approve(card)
        now = 5000
        assertThrows(IllegalArgumentException::class.java) { expired.consume(q) }
    }
}
