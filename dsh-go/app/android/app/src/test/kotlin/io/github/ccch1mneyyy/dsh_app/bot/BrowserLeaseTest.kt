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

    @Test fun acknowledgedGrantStaysExclusiveUntilConsumptionAndRelease() {
        assertFalse(lease.occupied("a"))
        lease.approve("a",id,open.question!!)
        assertTrue(lease.occupied("a"))
        assertTrue(lease.occupied("b"))
        lease.claim(open,id,"one")
        assertFalse(lease.occupied("a"))
        assertTrue(lease.occupied("b"))
        assertTrue(lease.release("a","one",true))
        assertFalse(lease.occupied("b"))
        blocked { lease.approve("a",id,open.question!!) }
    }

    @Test fun repeatedCloseAndReopenCannotReviveCallbacks() {
        repeat(100) { index ->
            val request="perm_repeat-01-$index"
            val token="session-$index"
            lease.approve("a",request,open.question!!)
            val ticket=lease.claim(open,request,token)
            assertTrue(lease.controls(ticket))
            lease.handoff(true)
            assertFalse(lease.controls(ticket))
            blocked { lease.claim(inspect,null,token) }
            lease.handoff(false)
            val inspected=lease.claim(inspect,null,token)
            lease.inspected(inspected)
            lease.invalidate()
            assertFalse(lease.controls(inspected))
            assertTrue(lease.release("a",token,true))
            assertFalse(lease.release("a",token,true))
        }
    }

    private fun start(): Long {
        lease.approve("a", id, open.question!!)
        return lease.claim(open, id)
    }

    @Test fun terminalReleaseChecksSessionGenerationAndUserControl() {
        lease.approve("a", id, open.question!!)
        val ticket=lease.claim(open,id,"first")
        assertFalse(lease.release("b","first"))
        lease.handoff(true)
        assertFalse(lease.release("a","first"))
        lease.handoff(false)
        assertTrue(lease.release("a","first"))
        assertFalse(lease.controls(ticket))
        val next=BrowserCommand("b","navigate",open.input)
        lease.approve("b","perm_22222222",next.question!!)
        lease.claim(next,"perm_22222222","second")
        assertFalse(lease.release("a","first"))
        assertFalse(lease.release("b","first"))
        assertEquals("b",lease.owner)
        assertTrue(lease.release("b","second"))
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

    @Test fun returnNeedsSuccessfulFreshInspection() {
        start()
        lease.handoff(true)
        lease.handoff(false)
        val reload=BrowserCommand("a","reload",JSONObject())
        blocked { lease.approve("a","perm_23456789",reload.question!!) }
        blocked { lease.claim(BrowserCommand("a","wait",JSONObject()),null) }
        val old=lease.claim(inspect,null)
        lease.handoff(true)
        lease.handoff(false)
        blocked { lease.inspected(old) }
        lease.inspected(lease.claim(inspect,null))
        lease.approve("a","perm_23456789",reload.question!!)
        assertTrue(lease.controls(lease.claim(reload,"perm_23456789")))
    }

    @Test fun boundedRedirectsStayOnTheOriginalPublicOrigin() {
        val url="https://example.org/path/page"
        assertEquals("https://example.org/docs",BrowserUrls.redirect("example.org",url,"../docs",0))
        for (to in listOf("//other.org", "http://example.org/", "https://127.0.0.1/", "file:///x",
                "https://user@example.org/", "https://example.org:444/", "/?token=abc","/x?%61uth=a","/x\\y")) {
            assertTrue(runCatching { BrowserUrls.redirect("example.org",url,to,1) }.isFailure)
        }
        blocked { BrowserUrls.redirect("example.org",url,"/end",5) }
    }

    @Test fun historyBranchTruncatesForwardAndBoundsRetention() {
        val h=BrowserHistory()
        repeat(40) { h.commit("p$it","navigate") }
        assertNull(h.target("forward"))
        repeat(31) { h.commit(h.target("back")!!,"back") }
        assertNull(h.target("back"))
        assertEquals("p8",h.target("reload"))
        h.commit("new","navigate")
        assertNull(h.target("forward"))
        assertEquals("p8",h.target("back"))
    }

    @Test fun onlyOnePublicSelectionOrTextQuery() {
        fun select(vararg choices:String)=BrowserCommand("a","select_option",
            JSONObject().put("ref","e1_1").put("values",org.json.JSONArray(choices.toList())))
        assertEquals("Browser · 选择选项 e1_1「English」",select("English").question)
        blocked { select("x","y") }
        blocked { select("password") }
        blocked { BrowserCommand("a","query",JSONObject().put("kind","network")) }
        assertNull(BrowserCommand("a","query",JSONObject().put("kind","text")).question)
    }

    @Test fun orderedReadOnlyPlanStopsOnMismatchOrTakeover() {
        val steps=org.json.JSONArray().put(JSONObject().put("op","scroll").put("target","down"))
            .put(JSONObject().put("op","wait").put("target","Ready"))
            .put(JSONObject().put("op","expect").put("target","Docs"))
        val cmd=BrowserCommand("a","flow",JSONObject().put("steps",steps))
        blocked { lease.claim(cmd,null) }
        start()
        val ticket=lease.claim(cmd,null)
        val flow=cmd.flow!!
        assertTrue(flow.observe("",emptyList()))
        assertFalse(flow.observe("Loading",emptyList()))
        assertEquals(1,flow.completed)
        assertTrue(flow.observe("",listOf("Ready")))
        assertFalse(flow.observe("Wrong page",emptyList()))
        lease.handoff(true)
        assertFalse(lease.controls(ticket))
        assertEquals(2,flow.completed)
        for (bad in listOf("fill","click","eval","navigate","phone_flow")) {
            val row=JSONObject().put("op",bad).put("target","Docs")
            blocked { BrowserFlow(JSONObject().put("steps",org.json.JSONArray().put(row))) }
        }
    }

    @Test fun visualHintsStayLocalAndFlatPixelsGiveNoGuess() {
        val pixels=IntArray(40*20)
        val boxes=org.json.JSONArray("[[0.0,0.0,0.5,1.0]]")
        assertEquals(0,BrowserPixels.hints(pixels,40,20,boxes).length())
        for(y in 1..18) pixels[y*40+4]=0xffffff
        val points=BrowserPixels.hints(pixels,40,20,boxes)
        assertTrue(points.length() in 1..16)
        for(i in 0 until points.length()) {
            val point=points.getJSONArray(i)
            assertTrue(point.getDouble(0) in 0.07..0.16)
            assertTrue(point.getDouble(1) in 0.0..1.0)
        }
    }

    @Test fun publicTransportDoesNotDelegateRedirectsOrAcceptPrivateAnswers() {
        val client=io.github.ccch1mneyyy.dsh_app.model.publicWebClient()
        assertFalse(client.followRedirects)
        assertFalse(client.followSslRedirects)
        assertEquals(java.net.Proxy.NO_PROXY,client.proxy)
        for(ip in listOf("127.0.0.1","10.0.0.1","169.254.169.254","192.168.1.1","::1","fc00::1","fe80::1")) {
            assertFalse(io.github.ccch1mneyyy.dsh_app.model.PublicWeb.allowed(java.net.InetAddress.getByName(ip)))
        }
        for(path in listOf("/delete","/docs?token=a","/user/confirm","/foo?access_token=a")) {
            blocked { BrowserUrls.redirect("example.org","https://example.org/",path,0) }
        }
    }
    @Test fun staleTokenCannotReplaceActiveLease() {
        lease.approve("a", id, open.question!!)
        val ticket=lease.claim(open,id,"current")
        blocked { lease.claim(BrowserCommand("a","inspect",JSONObject()),null,"stale") }
        assertTrue(lease.controls(ticket))
    }

    @Test fun terminalCleanupDuringTakeoverIsIdempotent() {
        lease.approve("a",id,open.question!!)
        val ticket=lease.claim(open,id,"first")
        lease.handoff(true)
        assertFalse(lease.release("a","wrong",terminal=true))
        assertTrue(lease.release("a","first",terminal=true))
        assertFalse(lease.release("a","first",terminal=true))
        assertFalse(lease.controls(ticket))
        assertNull(lease.owner)
    }
}
