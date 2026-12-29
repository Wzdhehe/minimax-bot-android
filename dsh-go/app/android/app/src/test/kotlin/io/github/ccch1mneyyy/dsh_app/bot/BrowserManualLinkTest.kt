// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import org.junit.Assert.*
import org.junit.Test

class BrowserManualLinkTest {
    @Test fun queuedTapCannotSurviveInterruptionOrHandback() {
        val link = BrowserManualLink("https://example.org/", 1, 5)
        assertTrue(link.current(1, 5, true, true, false, false, false))
        assertFalse(link.current(1, 5, true, true, true, false, false))
        assertFalse(link.current(1, 6, true, true, false, false, false))
        assertFalse(link.current(2, 5, true, true, false, false, false))
        assertFalse(link.current(1, 5, false, true, false, false, false))
        assertFalse(link.current(1, 5, true, false, false, false, false))
        assertFalse(link.current(1, 5, true, true, false, true, false))
        assertFalse(link.current(1, 5, true, true, false, false, true))
        val fresh = BrowserManualLink(link.url, 1, 6)
        assertTrue(fresh.current(1, 6, true, true, false, false, false))
    }
}
