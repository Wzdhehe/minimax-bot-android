// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot
import io.github.ccch1mneyyy.dsh_app.bot.duplex.engine.*
internal object SkydiveBridge {
 var duplex=false
 val s=Session()
 fun duplexOwner(id:String)=s
 class Session{
 val id="s"; var target="a.app";var targetId="old";val page=1L;var dead=false;val paused=false;val profile:Any?=null
 val fence=SkyFence(id);val service=Service()
 var offered:Map<*,*>?=null;var approved:String?=null
 fun valid()=true;fun ready(forGrant:Boolean=false)=forGrant||!fence.pending();fun matches(a:Map<*,*>)=true; fun samePage(a:Map<*,*>)=a["targetId"]==targetId
 fun proof(a:Map<*,*>)=mapOf("ready" to true,"targetId" to targetId,"app" to target)
 fun handoff(a:Map<*,*>,cmd:String)=fence.handoff(id,fence.run,fence.revision,"run",cmd)
 }
}
internal class Service {
 val rootInActiveWindow:android.view.accessibility.AccessibilityNodeInfo?=null
 fun <T> getSystemService(cls:Class<T>):T?=null
 fun canCaptureWindow()=true
 fun safeForResume(app:String)=true
 fun duplexWindow(app:String,current:()->Boolean):WindowGrant=error("no media")
 fun duplexLabels(app:String)=""
 fun duplexGesture(app:String,step:Map<*,*>,valid:()->Boolean,reply:(Map<String,Any>)->Unit){}
}
internal object BunnyPhoneHost{
 val service=SkydiveBridge.s.service
 fun busy()=false;fun haltBatch(){};fun duplexGrant(s:Service,id:String,question:String,app:String){}
}
