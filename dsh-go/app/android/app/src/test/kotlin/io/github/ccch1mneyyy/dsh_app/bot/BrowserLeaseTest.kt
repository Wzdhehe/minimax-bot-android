// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class BrowserLeaseTest {
    private var now = 0L
    private val lease = BrowserLease { now }
    private val open = BrowserCommand("a", "navigate", JSONObject().put("url", "https://example.org/"))
    private val inspect = BrowserCommand("a", "inspect", JSONObject())
    private val id = "perm_12345678"

    private fun blocked(block: () -> Unit) {
        try { block(); fail("expected rejection") } catch (_: IllegalArgumentException) {}
    }

    private fun start(): Long {
        lease.approve("a", id, open.question!!)
        return lease.claim(open, id)
    }

    @Test fun onlyTheApprovedPageCanStart() {
        blocked { lease.claim(inspect, null) }
        blocked { lease.claim(open, id) }
        lease.approve("a", id, open.question!!)
        blocked { lease.claim(BrowserCommand("a","navigate",JSONObject().put("url","https://other.org/")),id) }
        blocked { lease.claim(BrowserCommand("b","navigate",open.input),id) }
        lease.claim(open,id)
        blocked { lease.claim(BrowserCommand("b","inspect",JSONObject()),null) }
        blocked { lease.approve("a",id,open.question!!) }
    }

    @Test fun takingControlDuringMotionInvalidatesClickEvenAfterHandback() {
        start()
        val click = BrowserCommand("a","click",JSONObject().put("ref","e1_2"))
        val second = "perm_23456789"
        lease.approve("a",second,click.question!!)
        val ticket = lease.claim(click,second)
        assertTrue(lease.controls(ticket))
        lease.handoff(true)
        assertFalse(lease.controls(ticket))
        blocked { lease.claim(inspect,null) }
        lease.handoff(false)
        assertFalse(lease.controls(ticket))
        blocked { lease.claim(click,second) }
        assertTrue(lease.controls(lease.claim(inspect,null)))
        lease.clear()
        blocked { lease.claim(inspect,null) }
    }

    @Test fun expiredRevokedAndPausedApprovalsFailClosed() {
        lease.approve("a",id,open.question!!)
        now = 30000L
        blocked { lease.claim(open,id) }
        lease.approve("a",id,open.question!!)
        lease.revoke(id)
        blocked { lease.claim(open,id) }
        lease.approve("a",id,open.question!!)
        lease.invalidate()
        blocked { lease.claim(open,id) }
    }

    @Test fun refuseUnsafeInputs() {
        blocked { BrowserCommand("a","inspect",JSONObject().put("js","code")) }
        blocked { BrowserCommand("a","fill",JSONObject().put("ref","e1_1").put("text","password")) }
        blocked { BrowserCommand("a","navigate",JSONObject().put("url","https://127.0.0.1/")) }
        assertThrows(IllegalStateException::class.java) { BrowserCommand("a","navigate",JSONObject().put("url","file:///example")) }
    }
}
