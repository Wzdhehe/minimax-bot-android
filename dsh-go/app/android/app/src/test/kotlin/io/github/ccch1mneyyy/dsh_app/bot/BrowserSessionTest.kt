// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class BrowserSessionTest {
    private var now=0L
    private val lease=BrowserLease { now }
    private val queue=BrowserQueue { now }
    private fun token(c:Char)=c.toString().repeat(36)
    private fun nav(task:String,path:String="example.org/guide")=
        BrowserCommand(task,"navigate",JSONObject().put("url","https://$path"))
    private fun queue(task:String,c:Char):BrowserQueue.Request {
        val id="perm_"+token(c)
        queue.add(task,token(c),"turn_$task",id,nav(task).sessionQuestion,"auto",60000)
        return requireNotNull(queue.get(id))
    }
    private fun approve(r:BrowserQueue.Request) {
        require(queue.head(lease.owner)===r)
        lease.approve(r.task,r.id,r.question,r)
    }
    private fun start(r:BrowserQueue.Request):Long {
        approve(r)
        return lease.claim(nav(r.task),r.id,r.token).also { queue.remove(r.id) }
    }
    private fun blocked(block:()->Unit) {
        assertThrows(IllegalArgumentException::class.java) { block() }
    }
    @Test fun terminalBeforeConsumptionRetiresLegacyAndScopedTickets() {
        val id="perm_12345678"
        lease.approve("A",id,nav("A").question!!)
        lease.release("A","old",true)
        blocked { lease.claim(nav("A"),id,"old") }
        val r=queue("A",'a')
        approve(r)
        lease.release("A",r.token,true)
        blocked { lease.claim(nav("A"),r.id,r.token) }
    }
    @Test fun mainManualBackgroundAndFifo() {
        val a=queue("bunny_main",'a')
        val ticket=start(a)
        val b=queue("B",'b')
        val d=queue("D",'d')
        assertTrue(lease.occupied("B"))
        assertNull(queue.head(lease.owner))
        blocked { approve(d) }
        blocked { approve(b) }
        blocked { lease.claim(BrowserCommand("B","inspect",JSONObject()),null,b.token) }
        lease.handoff(true)
        lease.invalidate() // background
        assertFalse(lease.controls(ticket))
        assertFalse(lease.canReuse(a.task,a.token,"auto","example.org"))
        assertFalse(lease.release(a.task,a.token))
        lease.handoff(false)
        assertFalse(lease.canReuse(a.task,a.token,"auto","example.org"))
        lease.inspected(lease.claim(BrowserCommand(a.task,"inspect",JSONObject()),null,a.token))
        assertTrue(lease.canReuse(a.task,a.token,"auto","example.org"))
        assertTrue(lease.release(a.task,a.token,true))
        assertSame(b,queue.head(null))
        blocked { approve(d) }
        start(b)
        assertFalse(lease.release(a.task,a.token,true))
        assertTrue(lease.release(b.task,b.token,true))
        start(d)
        assertEquals("D",lease.owner)
    }
    @Test fun expiryCancellationAndDifferentEpoch() {
        val b=queue("B",'b')
        now=1
        val d=queue("D",'d')
        assertNull(queue.remove("B",d.token))
        assertSame(b,queue.remove("B",b.token))
        assertSame(d,queue.head(null))
        approve(d)
        now=30000
        assertTrue(queue.expire().isEmpty())
        now++
        assertEquals(listOf(d.id),queue.expire())
        blocked { lease.claim(nav("D"),d.id,d.token) }
        val a=queue("A",'a')
        start(a)
        queue("B",'b')
        queue.clear()
        lease.clear()
        assertNull(queue.nextExpiry)
        blocked { lease.claim(nav("A"),null,a.token,a.id) }
    }
    @Test fun onlyExplicitScopeAndPublicSiteCommandsCanReuse() {
        val cmd=nav("A")
        lease.approve("A","perm_12345678",cmd.question!!)
        lease.claim(cmd,"perm_12345678","one")
        assertNull(lease.scopeId)
        lease.clear()
        val r=queue("A",'a')
        start(r)
        assertFalse(lease.canReuse("A",r.token,"default","example.org"))
        assertFalse(lease.readable("other.example"))
        blocked { lease.claim(nav("A","other.example/docs"),null,r.token,r.id) }
        blocked { lease.claim(nav("A","example.org/%6cogin"),null,r.token,r.id) }
        blocked { lease.claim(cmd,null,token('b'),r.id) }
        blocked { lease.claim(cmd,null,r.token,"perm_abcdefgh") }
        blocked { lease.claim(BrowserCommand("A","locate",JSONObject().put("vision","p / m")),null,r.token,r.id) }
        for(action in listOf("click","fill","play","pause","select","back","forward","reload")) {
            val input=JSONObject()
            if(action !in listOf("back","forward","reload")) input.put("ref","e1_1")
            if(action=="fill") input.put("text","guide")
            if(action=="select") input.put("values",org.json.JSONArray().put("one"))
            assertTrue(lease.controls(lease.claim(BrowserCommand("A",action,input),null,r.token,r.id)))
        }
        assertTrue(lease.controls(lease.claim(nav("A","example.org/next"),null,r.token,r.id)))
    }
    @Test fun noFabricatedViewportOrHiddenPixelCapture() {
        for(action in listOf("inspect","scroll","click","play","locate")) {
            assertFalse(BrowserSurface.usable(false,false,action))
            assertEquals(action !in listOf("play","locate"),BrowserSurface.usable(false,true,action))
            assertTrue(BrowserSurface.usable(true,true,action))
        }
    }
}
