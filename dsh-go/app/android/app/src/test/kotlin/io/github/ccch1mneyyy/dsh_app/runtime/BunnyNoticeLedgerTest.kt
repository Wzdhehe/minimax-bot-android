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

    @Test fun blockedPermissionRetriesOnlyLiveEventsAndStopsAfterSuccess() {
        val ledger = BunnyNoticeLedger()
        val reminder = BunnyNotice("s", "reminder", "r")
        val approval = BunnyNotice("t", "permission", "a")
        val shown = mutableListOf<BunnyNotice>()
        ledger.update(listOf(reminder), listOf(approval), false, ledger::retry, {})
        repeat(2) { ledger.update(listOf(reminder), emptyList(), false, { shown.add(it) }, {}) }
        assertEquals(listOf(reminder), shown)
    }

    @Test fun pendingInForegroundPostsOnceWhenLeaving() {
        val ledger = BunnyNoticeLedger()
        val question = BunnyNotice("s", "mainAsk", "1")
        val shown = mutableListOf<BunnyNotice>()
        for (foreground in listOf(true, true, false, false)) {
            ledger.update(emptyList(), listOf(question), foreground, { shown.add(it) }, {})
        }
        assertEquals(listOf(question), shown)
    }

    @Test fun muteRetractsPostedAndDoesNotReplayOldEvents() {
        val ledger = BunnyNoticeLedger()
        val done = BunnyNotice("s", "completed", "1")
        val missed = BunnyNotice("s", "missed", "2")
        val shown = mutableListOf<BunnyNotice>()
        val cancelled = mutableListOf<BunnyNotice>()
        for (muted in listOf(setOf("schedule"), setOf("schedule", "completed"), emptySet())) {
            ledger.update(listOf(done, missed), emptyList(), false, { shown.add(it) }, { cancelled.add(it) }, muted)
        }
        assertEquals(listOf(done), shown)
        assertEquals(shown, cancelled)
    }

    @Test fun categoriesCoverBothConversationsAndEveryScheduleOutcome() {
        for (kind in listOf("reminder", "missed", "scheduleFailed", "scheduleUnknown")) {
            assertEquals("schedule", BunnyNotice("s", kind, "1").category)
        }
        for (category in listOf("ask", "permission")) {
            assertEquals(category, BunnyNotice("s", "main" + category.replaceFirstChar { it.uppercase() }, "1").category)
            assertEquals(category, BunnyNotice("s", category, "1").category)
        }
    }

    @Test fun skipStableSnapshotsWithoutSuppressingRetriesOrCancellation() {
        val ledger = BunnyNoticeLedger()
        val item = BunnyNotice("s", "permission", "id")
        val rows = listOf(item)
        val shown = mutableListOf<BunnyNotice>()
        val cancelled = mutableListOf<BunnyNotice>()
        fun update(muted: Set<String> = emptySet()) = ledger.update(emptyList(), rows, false,
            { shown.add(it) }, { cancelled.add(it) }, muted)
        assertEquals(true, ledger.update(emptyList(), rows, true, {}, {}))
        assertEquals(true, update())
        repeat(10000) { assertEquals(false, update()) }
        assertEquals(listOf(item), shown)
        assertEquals(true, update(setOf("permission")))
        assertEquals(listOf(item), cancelled)
        assertEquals(true, ledger.update(emptyList(), emptyList(), false, {}, {}))
        assertEquals(false, ledger.update(emptyList(), emptyList(), false, {}, {}))
    }
}
