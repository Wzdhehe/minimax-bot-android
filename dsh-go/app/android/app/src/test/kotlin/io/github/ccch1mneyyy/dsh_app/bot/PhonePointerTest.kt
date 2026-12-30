// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import org.junit.Assert.assertEquals
import org.junit.Test

class PhonePointerTest {
    @Test fun whitelistIsExplicitAndBlockWins() {
        val allow = setOf("demo.a", "demo.b")
        assertEquals(false, PhoneScope.matches("demo.a",emptySet(),emptySet()))
        assertEquals(true, PhoneScope.matches("demo.b",allow,emptySet()))
        assertEquals(false, PhoneScope.matches("demo.c",allow,emptySet()))
        assertEquals(false, PhoneScope.matches("demo.a",allow,setOf("demo.a")))
    }

    @Test fun animationDisabled() {
        for (speed in PhoneTrace.speeds) assertEquals(0L, PhoneTrace.duration(false, speed))
    }

    @Test fun speedAffectsOnlyVisualDuration() {
        assertEquals(listOf(860L,430L,286L,215L), listOf(50,100,150,200).map { PhoneTrace.duration(true,it) })
        assertEquals(430L, PhoneTrace.duration(true,0))
    }
}
