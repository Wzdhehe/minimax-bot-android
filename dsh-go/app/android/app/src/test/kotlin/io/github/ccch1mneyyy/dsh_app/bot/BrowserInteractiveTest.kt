// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class BrowserInteractiveTest {
    @Test fun typedQueriesAndWaitOnlyReadPublicText() {
        fun command(op:String,kind:String,text:String)=BrowserCommand("a",op,
            JSONObject().put("kind",kind).put("text",text))
        assertNull(BrowserCommand("a","query",JSONObject().put("kind","rows")).question)
        for((op,kind) in listOf("query" to "semantic","wait" to "text")) {
            assertNull(command(op,kind,"Guide").question)
            for(text in listOf("password",""," test","abc\nxyz","x".repeat(73)))
                assertThrows(IllegalArgumentException::class.java) { command(op,kind,text) }
        }
        val wait=JSONObject().put("kind","text").put("text","Guide")
        assertNull(BrowserCommand("a","wait",wait.put("timeout",3000)).question)
        assertThrows(IllegalArgumentException::class.java) { BrowserCommand("a","wait",wait.put("timeout",3001)) }
        assertThrows(IllegalArgumentException::class.java) { command("query","network","Guide") }
    }
    @Test fun resourceCountersResetOnlyAtNewDocument() {
        val limits=BrowserLoadBudget()
        limits.begin(7)
        repeat(128) { limits.admit(7) }
        assertThrows(IllegalArgumentException::class.java) { limits.admit(7) }
        limits.accept(7,16*1024*1024)
        assertThrows(IllegalArgumentException::class.java) { limits.accept(7,1) }
        limits.begin(8)
        assertThrows(IllegalArgumentException::class.java) { limits.accept(7,1) }
        assertThrows(IllegalArgumentException::class.java) { limits.admit(7) }
        limits.admit(8)
        limits.accept(8,1024)
    }
}
