// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import io.github.ccch1mneyyy.dsh_app.accounts.Vault
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class DuplexTest {
    @Test
    fun credentialsAreWriteOnlyAndAtomic() {
        val vault =
            object : Vault {
                var stored: JSONObject? = null

                override fun read() = stored

                override fun write(record: JSONObject?) {
                    stored = record
                }
            }
        val store = DuplexStore("local|1", vault)
        val initial = store.view()
        assertFalse(initial.enabled)
        assertThrows(IllegalArgumentException::class.java) {
            store.update("save", mapOf("version" to initial.version))
        }
        assertNull(vault.stored)
        val saved =
            store.update(
                "save",
                mapOf("version" to initial.version, "key" to "synthetic", "generateAudio" to false),
            )
        assertTrue(saved.enabled)
        assertFalse(saved.map().toString().contains("synthetic"))
        assertFalse(saved.generateAudio)
        assertThrows(IllegalArgumentException::class.java) {
            store.update("general", mapOf("version" to initial.version))
        }
        assertThrows(IllegalArgumentException::class.java) {
            DuplexStore("local|2", vault).update("delete", saved.map())
        }
        val changed =
            store.update("save", mapOf("version" to saved.version, "generateAudio" to true))
        assertTrue(changed.generateAudio)
        assertFalse(saved.generateAudio)
        assertEquals("synthetic", store.credential(changed.version))
        assertThrows(IllegalArgumentException::class.java) { store.credential(saved.version) }
        val general = store.update("general", changed.map())
        assertFalse(general.enabled)
        assertTrue(general.hasKey)
        val on = store.update("enable", general.map())
        assertTrue(on.enabled)
        store.update("delete", on.map())
        assertNull(vault.stored)
    }

    @Test
    fun independentAudioAndLateEvents() {
        repeat(100) {
            val log = mutableListOf<String>()
            var next = 0
            var live = true
            val port =
                object : DuplexPort {
                    override fun start(generateAudio: Boolean) {
                        log += "start:$generateAudio"
                    }

                    override fun microphone(enabled: Boolean) {
                        log += "mic:$enabled"
                    }

                    override fun playback(enabled: Boolean) {
                        log += "play:$enabled"
                        if (!enabled) next = 0
                    }

                    override fun answer(command: String, allow: Boolean) {
                        log += "answer"
                    }

                    override fun pauseActions(paused: Boolean) {
                        log += "pause:$paused"
                    }

                    override fun close() {
                        log += "close"
                    }
                }
            val ui = DuplexControls(true, { live }, { port })
            assertTrue(log.isEmpty())
            assertTrue(ui.start())
            assertFalse(ui.start())
            ui.state(DuplexPhase.LISTENING)
            next = 7
            val old = requireNotNull(ui.ticket())
            ui.speaker()
            assertNull(ui.ticket())
            assertEquals(0, next)
            assertTrue(ui.mic)
            ui.speaker()
            assertFalse(ui.accepts(old))
            assertTrue(ui.accepts(requireNotNull(ui.ticket())))
            assertEquals(0, next)
            ui.microphone()
            assertTrue(ui.sound)
            ui.pause(true)
            ui.pause(false)
            live = false
            ui.state(DuplexPhase.OPERATING)
            ui.close()
            ui.state(DuplexPhase.LISTENING)
            assertEquals(DuplexPhase.CLOSED, ui.phase)
            assertEquals(
                listOf(
                    "start:true",
                    "play:false",
                    "play:true",
                    "mic:false",
                    "pause:true",
                    "pause:false",
                    "close",
                ),
                log,
            )
            val silent = DuplexControls(false, { true }, { port })
            silent.start()
            silent.state(DuplexPhase.LISTENING)
            silent.speaker()
            assertFalse(silent.sound)
            assertEquals("start:false", log.last())
            silent.close()
        }
    }

    @Test
    fun orderedSpokenOnly() {
        val c = DuplexCaption()
        assertNull(c.push("think.delta", 1, 0, "hidden"))
        assertNull(c.push("response.spoken.delta", 1, 1, "界"))
        assertEquals("世界", c.push("response.spoken.delta", 1, 0, "世"))
        assertNull(c.push("response.spoken.delta", 1, 1, "界"))
        assertEquals("世界。", c.push("turn_eos", 1, 2, "世界。"))
        assertNull(c.push("turn_eos", 1, 2, "世界。"))
        assertNull(c.push("response.spoken.delta", 1, 3, "late"))
        assertNull(c.push("response.spoken.delta", 2, 0, "{\"tool\":true}"))
        assertNull(c.push("response.spoken.delta", 2, 1, "hidden"))
        assertEquals("新句", c.push("turn_eos", 3, 0, "新句"))
        assertNull(c.push("turn_eos", 2, 3, "late"))
        c.close()
        assertNull(c.push("turn_eos", 4, 0, "late"))
    }

    @Test
    fun neverConnectWithoutConsentAndScope() {
        var allowed = false
        var factories = 0
        val ui =
            DuplexControls(
                false,
                { allowed },
                {
                    factories++
                    null
                },
            )
        repeat(100) { assertFalse(ui.start()) }
        assertEquals(0, factories)
        allowed = true
        assertFalse(ui.start())
        assertEquals(1, factories)
        assertFalse(ui.running)
        ui.close()
        assertFalse(ui.start())
        assertNull(ui.ticket())
    }
}
