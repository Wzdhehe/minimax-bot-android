// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class BrowserDynamicTest {
    @Test fun changingSignedInProfilesRetiresTheCurrentBrowser() {
        val disk=object:io.github.ccch1mneyyy.dsh_app.accounts.Vault {
            override fun read()=JSONObject("""{"active":"a","rows":{"a":{"login":{},"name":"A"},"b":{"login":{},"name":"B"}}}""")
            override fun write(record:JSONObject?) {}
        }
        val profiles=io.github.ccch1mneyyy.dsh_app.accounts.Profiles(disk,{_,_->error("network")},{})
        val gate=BrowserRetirement()
        val pending=mutableListOf<()->Unit>()
        val original=io.github.ccch1mneyyy.dsh_app.accounts.Profiles.onProfileInvalidated
        try {
            io.github.ccch1mneyyy.dsh_app.accounts.Profiles.onProfileInvalidated={
                gate.invalidate({pending.add(it)}) {}
            }
            val ticket=gate.ticket()
            profiles.action("switch",mapOf("id" to "b","epoch" to profiles.version()))
            assertEquals("b",profiles.active)
            assertFalse(gate.accepts(ticket))
            pending.single()()
            assertTrue(gate.active)
            assertFalse(gate.accepts(ticket))
        } finally {
            io.github.ccch1mneyyy.dsh_app.accounts.Profiles.onProfileInvalidated=original
        }
    }
    @Test fun accountRetirementBlocksOldAndQueuedOperations() {
        val gate=BrowserRetirement()
        val queue=mutableListOf<()->Unit>()
        var disposed=0
        val old=gate.ticket()
        repeat(2) { gate.invalidate({ queue.add(it) }) { disposed++ } }
        assertFalse(gate.accepts(old))
        val pending=gate.ticket()
        queue.first()()
        assertFalse(gate.active)
        queue.last()()
        assertEquals(1,disposed)
        assertTrue(gate.accepts(gate.ticket()))
        assertFalse(gate.accepts(pending))
        assertFalse(gate.accepts(old))
    }

    @Test fun videoRequiresBoundedRangeAndMatchingResponse() {
        assertTrue(BrowserMedia.video("video/mp4"))
        assertTrue(BrowserMedia.video("video/webm"))
        assertFalse(BrowserMedia.video("application/octet-stream"))
        val range=BrowserMedia.parse("bytes=10-")
        assertEquals("bytes=10-2097161",range.header)
        range.validate("bytes 10-19/20",10)
        for(raw in listOf("bytes=-1","bytes=2-1","bytes=0-1,4-9","bytes=0-3\r\n","bytes=16777216-")) {
            assertThrows(IllegalArgumentException::class.java) { BrowserMedia.parse(raw) }
        }
        for(raw in listOf(null,"bytes 10-20/20","bytes 0-9/10","bytes 10-19/16777217","bytes 10-18/19")) {
            assertThrows(IllegalArgumentException::class.java) { range.validate(raw,10) }
        }
        val budget=BrowserLoadBudget()
        budget.begin(4)
        repeat(8) { budget.accept(4,BrowserMedia.LIMIT.toInt()) }
        assertThrows(IllegalArgumentException::class.java) { budget.accept(4,1) }
        budget.begin(5)
        assertThrows(IllegalArgumentException::class.java) { budget.admit(4) }
    }

    @Test fun playbackCannotSeekOrSurviveTakeover() {
        val lease=BrowserLease { 0L }
        val nav=BrowserCommand("a","navigate",JSONObject().put("url","https://example.org/"))
        lease.approve("a","perm_12345678",nav.question!!)
        lease.claim(nav,"perm_12345678","token")
        val input=JSONObject().put("ref","e9_1")
        val play=BrowserCommand("a","play",input)
        assertEquals("Browser · 播放视频 e9_1",play.question)
        assertEquals("Browser · 暂停视频 e9_1",BrowserCommand("a","pause",input).question)
        assertThrows(IllegalArgumentException::class.java) { BrowserCommand("a","play",JSONObject().put("ref","video")) }
        assertThrows(IllegalArgumentException::class.java) { BrowserCommand("a","play",JSONObject(input.toString()).put("time",99)) }
        lease.approve("a","perm_12345679",play.question!!)
        lease.handoff(true)
        assertThrows(IllegalArgumentException::class.java) { lease.claim(play,"perm_12345679","token") }
        lease.handoff(false)
        assertThrows(IllegalArgumentException::class.java) { lease.claim(play,"perm_12345679","token") }
    }

    @Test fun manualAndRedirectTargetsRejectEncodedSecrets() {
        val url="https://example.org/docs"
        for(query in listOf("?token%253Dprivate","?access_token=private","?api_key%3Dprivate","?session%253Dprivate")) {
            assertThrows(IllegalArgumentException::class.java) { BrowserUrls.check(url+query,"example.org") }
            assertThrows(IllegalArgumentException::class.java) { BrowserUrls.redirect("example.org",url,query,0) }
        }
    }

    @Test fun privateRedirectAndExtraParametersNeverQualifyAsFragments() {
        val host="example.org"
        BrowserUrls.fragment("https://example.org/docs?page=42",host)
        for(path in listOf("/custom","/docs?key=a","/login","/auth","/checkout","/account","/upload?x=y","/docs#x",
            "/docs%2Fsecret","/../api","//other","/docs?page=2&value=1","/confirm")) {
            assertThrows(IllegalArgumentException::class.java) { BrowserUrls.fragment("https://example.org$path",host) }
        }
        assertThrows(IllegalArgumentException::class.java) { BrowserUrls.fragment("https://other.org/docs",host) }
    }
    @Test fun seekObservesBeforeMovingAndSharesBudget() {
        val flow=BrowserFlow(JSONObject("""{"steps":[{"op":"seek","target":"Guide"},
            {"op":"seek_up","target":"Intro"},{"op":"seek","target":"Details"}]}"""))
        assertTrue(flow.observe("Guide",emptyList()))
        assertFalse(flow.observe("",emptyList()))
        assertEquals("up",flow.recovery())
        assertTrue(flow.observe("",listOf("Intro")))
        repeat(3) { assertEquals("down",flow.recovery()) }
        assertNull(flow.recovery())
        assertEquals(2,flow.completed)
        assertTrue(flow.observe("Details",emptyList()))
        assertNull(flow.next)
    }
    @Test fun browserVisionIsASeparateSingleUseGrant() {
        val lease=BrowserLease { 0L }
        val nav=BrowserCommand("task","navigate",JSONObject().put("url","https://example.org/"))
        lease.approve("task","perm_00000001",nav.question!!)
        lease.claim(nav,"perm_00000001")
        val locate=BrowserCommand("task","locate",JSONObject().put("vision","p / m"))
        assertEquals("Browser · 图标定位\n允许发送当前公开网页的图标截图给 p / m 识别一次？",locate.question)
        assertThrows(IllegalArgumentException::class.java) { lease.claim(locate,null) }
        lease.approve("task","perm_00000002",locate.question!!)
        lease.handoff(true)
        lease.handoff(false)
        lease.inspected(lease.claim(BrowserCommand("task","inspect",JSONObject()),null))
        assertThrows(IllegalArgumentException::class.java) { lease.claim(locate,"perm_00000002") }
        for(action in listOf("fragment","capture","eval"))
            assertThrows(IllegalStateException::class.java) { BrowserCommand("task",action,JSONObject()) }
    }
    @Test fun imageIsBoundToGenerationDocumentAndRecipientThenWiped() {
        var now=0L
        val frame=BrowserFrame { now }
        val bytes=byteArrayOf(1,2,3)
        val id=frame.issue("p / m",5,4,bytes)
        assertSame(bytes,frame.consume(id,"p / m",5,4))
        assertNull(frame.consume(id,"p / m",5,4))
        for(case in 0..4) {
            val sample=bytes.copyOf()
            val ref=frame.issue("p / m",5,4,sample)
            if(case==0) now+=15000
            if(case==1) frame.clear()
            assertNull(frame.consume(ref,if(case==2) "p / n" else "p / m",if(case==3) 6 else 5,if(case==4) 5 else 4))
            assertTrue(sample.all { it.toInt()==0 })
        }
    }
}
