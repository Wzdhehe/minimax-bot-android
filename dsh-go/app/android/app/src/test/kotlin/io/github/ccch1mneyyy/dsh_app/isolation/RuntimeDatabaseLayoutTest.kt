// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.isolation

import org.junit.Assert.*
import org.junit.Test

class RuntimeDatabaseLayoutTest {
    private val common = setOf("session", "model_host", "model_session", "file_host", "file_session",
        "snapshot_host", "snapshot_session", "local_host", "local_session", "descriptor")
    private val primary = listOf("db", "wal", "shm", "journal")
    private val dual = primary + listOf("bunny_db", "bunny_wal", "bunny_shm", "bunny_journal")

    @Test fun onlySignedKnownLayoutsAreAccepted() {
        assertEquals(RuntimeDatabaseLayout.PRIMARY, RuntimeDatabaseLayout.fromManifest(null))
        assertEquals(RuntimeDatabaseLayout.PRIMARY, RuntimeDatabaseLayout.fromManifest("primary"))
        assertEquals(RuntimeDatabaseLayout.BUNNY, RuntimeDatabaseLayout.fromManifest("primary+bunny"))
        for (bad in listOf("", "bunny", 8, true, "primary+bunny ", "../bunny")) {
            assertThrows(IllegalArgumentException::class.java) { RuntimeDatabaseLayout.fromManifest(bad) }
        }
    }

    @Test fun startupOrderMatchesTheFixedNativeSlots() {
        assertEquals(primary, RuntimeDatabaseLayout.PRIMARY.keys)
        assertEquals(dual, RuntimeDatabaseLayout.BUNNY.keys)
        assertEquals(dual, RuntimeDatabaseLayout.allKeys)
    }

    @Test fun noDowngradeNoSurplusNoPartialGrant() {
        for (layout in RuntimeDatabaseLayout.values()) {
            val fields = common + layout.keys
            assertTrue(layout.accepts(fields))
            for (key in fields) assertFalse(layout.accepts(fields - key))
            assertFalse(layout.accepts(fields + "path"))
            assertFalse(layout.accepts(fields + "databaseLayout"))
        }
        assertFalse(RuntimeDatabaseLayout.PRIMARY.accepts(common + dual))
        assertFalse(RuntimeDatabaseLayout.BUNNY.accepts(common + primary))
    }
}
