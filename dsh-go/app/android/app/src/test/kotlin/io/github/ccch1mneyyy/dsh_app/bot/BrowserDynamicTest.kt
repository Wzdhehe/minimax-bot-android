// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class BrowserDynamicTest {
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
