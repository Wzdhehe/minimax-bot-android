# SPDX-License-Identifier: AGPL-3.0-only
"""Emit a Kotlin host fixture from production methods. Compile as a friend of
the browser JVM suite. Android view operations, clock and JS boundary are fake."""
from pathlib import Path
src = Path(__file__).resolve().parents[2] / 'app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot'
code = (src / 'BunnyBrowser.kt').read_text()

def methods(start, end):
    return code[code.index(start):code.index(end, code.index(start))].replace('BrowserPage', 'TestPage')

print('''@file:Suppress("UNUSED_PARAMETER")
package io.github.ccch1mneyyy.dsh_app.bot
import io.github.ccch1mneyyy.dsh_app.model.PublicWeb
import java.lang.ref.WeakReference
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import org.json.JSONObject

private object SystemClock {
    var now=0L
    fun elapsedRealtime()=now
    val timers=mutableMapOf<Runnable,Long>()
    fun postDelayed(job:Runnable,ms:Long){ timers[job]=now+ms }
    fun removeCallbacks(job:Runnable){ timers.remove(job) }
    fun removeCallbacksAndMessages(id:Any){}
    fun post(job:()->Unit)=job()
    fun advance(ms:Long) {
        now+=ms
        timers.filterValues { it<=now }.keys.forEach { timers.remove(it); it.run() }
    }
}
private class Activity(val isFinishing:Boolean=false,val isChangingConfigurations:Boolean=false)
private class FrameLayout { class LayoutParams(w:Int,h:Int) }
private class ViewGroup {
    fun removeView(page:TestPage) { check(page.parent===this); page.parent=null }
    fun addView(page:TestPage,layout:FrameLayout.LayoutParams) { check(page.parent==null); page.parent=this }
}
private class TestPage(host:Activity,val origin:String,val notify:(String)->Unit) {
    var parent:Any?=null
    var closed=false
    var paused=false
    var document=0
    var hidden=0
    var manual=false
    var url:String?=null
    val committedUrl get()=url
    val pendingUrl:String?=null
    val web=this
    val width=320
    val height=640
    val ready=true
    val progress=100
    val failed=false
    val canShareIcons=false
    fun open(next:String){ document++; url=next; notify("loading"); notify("ready") }
    fun hidePreview(){hidden++}
    fun interrupt(){}
    fun clearFocus(){}
    fun pauseMedia(){}
    fun pause(){paused=true}
    fun resume(){paused=false}
    fun can(op:String)=false
    fun history(op:String):Nothing=error("unexpected history")
    fun retry():Nothing=error("unexpected retry")
    fun destroy(){check(!closed);closed=true}
}
private class MethodChannel { fun invokeMethod(op:String,state:Any){} }
private object Host {
    val main=SystemClock
    class Slot(val task:String,val account:String) { val box=ViewGroup() }
    val retirement=BrowserRetirement()
    val vision=false
    val enabled get()=retirement.active
    fun preferences()=mapOf("enabled" to enabled)
''')
print(methods('    private val lease =', '    // Native broker worker'))
print(methods('    private var activity =', '    private fun unlockedHost'))
print("    var locked=false; private fun unlockedHost()=activity.get()?.takeUnless { locked }")
print(methods('    private var page:', '    private var settings:'))
print(methods('    private fun mount()', '            "browserConfigure"'))
print(methods('            "browserClear"', '    private class Operation'))
print('''
    // Acknowledges arrival at the renderer only. No simulated DOM results.
    private class Operation(cmd:BrowserCommand,ticket:Long,view:TestPage,
        val reply:CompletableFuture<JSONObject>,cancelled:()->Boolean) {
        fun start() { reply.complete(JSONObject().put("renderer",true)) }
    }
    fun exercise() {
        val host=Activity()
        attach(host)
        fun req(task:String,op:String)=JSONObject().put("browser",op).put("session",task)
            .put("lease",task.lowercase().repeat(36))
        fun send(web:JSONObject)=command(web){false}
        val input=JSONObject().put("url","https://example.org/")
        fun id(t:String)="perm_12345678$t"
        fun reserve(t:String)=send(req(t,"reserve").put("turn","turn$t").put("accountEpoch",realm)
            .put("mode","auto").put("ttl",60000).put("input",input).put("request",id(t))).getBoolean("ok")
        fun grant(t:String)=ui("browserApprove",mapOf("id" to id(t),"task" to t,
            "question" to BrowserCommand(t,"navigate",input).sessionQuestion))
        fun open(t:String)=send(req(t,"navigate").put("input",input).put("approval",id(t)))
        val chat=Slot("A",realm)
        slots.add(chat)
        check(reserve("A") && grant("A")==true && open("A").getBoolean("renderer"))
        val original=checkNotNull(page)
        val serial=instance
        locked=true
        check(send(req("A","inspect").put("input",JSONObject())).getString("error")=="browser_paused")
        locked=false
        repeat(100) {
            val full=Slot("A",realm)
            slots.add(full); mount()
            check(original.parent===full.box)
            slots.clear(); slots.add(Slot("B",realm)); mount()
            check(original.parent==null && !original.closed)
            slots.add(chat); mount()
            check(original.parent===chat.box && original===page && instance==serial && original.document==1)
        }
        check(original.hidden==100)
        check(reserve("B") && reserve("D") && grant("B")=="queued" && grant("D")=="queued")
        val control=mapOf("task" to "A","instance" to serial,"host" to original.origin)
        ui("browserTake",control)
        check(send(req("A","inspect").put("input",JSONObject())).getString("error")=="user_control")
        detach(host); check(original.paused)
        main.advance(1000); attach(host)
        check(!original.paused && lease.manual)
        ui("browserReturn",control)
        check(!lease.manual && handback)
        check(!send(req("B","inspect").put("input",JSONObject())).has("renderer"))
        send(req("A","release"))
        check(original.closed && grant("D")=="queued" && grant("B")==true)
        send(req("B","release"))
        check(!open("B").has("renderer") && grant("D")==true && open("D").getBoolean("renderer"))
        original.notify("gone")
        check(lease.owner=="D")
        detach(host); main.advance(119999); check(page!=null)
        attach(host); main.advance(1); check(page!=null)
        detach(host); main.advance(120000)
        check(page==null && lease.owner==null && main.timers.isEmpty())
        val newer=Activity(isChangingConfigurations=true)
        attach(newer); check(reserve("C")); detach(newer)
        check(queue.nextExpiry==null)
        attach(host); check(reserve("C")); val before=realm
        retire()
        check(realm!=before && queue.nextExpiry==null && main.timers.isEmpty())
        println("PASS mount=100 reload=0 manual=1 lateClaim=0 timeout=120000 retired=1")
    }
}
fun main()=Host.exercise()
''')
