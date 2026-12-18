// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.runtime

import org.junit.Test
import org.junit.Assert.assertEquals

class BunnyNoticeLedgerTest {
    @Test fun foregroundDoesNotReplayOnBackground() {
        val ledger = BunnyNoticeLedger()
        val event = BunnyNotice("s", "completed", "1")
        val posted = mutableListOf<BunnyNotice>()
        for (foreground in listOf(true, false, false)) {
            ledger.update(listOf(event), emptyList(), foreground, { posted.add(it) }, {})
        }
        assertEquals(emptyList<BunnyNotice>(), posted)
    }

    @Test fun pendingAndDoneAreDeduplicatedAndPendingIsCancelled() {
        val ledger = BunnyNoticeLedger()
        val event = BunnyNotice("s", "completed", "1")
        val question = BunnyNotice("a", "ask", "2")
        val approval = BunnyNotice("b", "permission", "2")
        val posted = mutableListOf<BunnyNotice>()
        val cancelled = mutableListOf<BunnyNotice>()
        repeat(2) {
            ledger.update(listOf(event), listOf(question, approval), false, { posted.add(it) }, { cancelled.add(it) })
        }
        ledger.update(listOf(event), listOf(approval), true, { posted.add(it) }, { cancelled.add(it) })
        ledger.retire { cancelled.add(it) }
        assertEquals(listOf(event, question, approval), posted)
        assertEquals(listOf(question, approval), cancelled)
    }
}
