// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot
import io.flutter.plugin.common.MethodChannel
fun main(){
 val channel=MethodChannel()
 DuplexLink.attach(channel)
 val s=SkydiveBridge.s
 val action=mapOf("sessionId" to s.id,"targetId" to "old","commandId" to "cmd","remainingMs" to 20000,"destination" to "b.app")
 fun dispatch(method:String):Map<*,*>{
    val answers=mutableListOf<Map<*,*>>()
    DuplexLink.dispatch(channel,mapOf("method" to method,"payload" to action),object:MethodChannel.Result{
       override fun success(result:Any?){answers.add(result as Map<*,*>)}
       override fun error(code:String,message:String?,details:Any?)=error(code)
       override fun notImplemented()=error("missing")
    })
    return answers.single()
 }
 check(dispatch("skyCapabilities")["navigation"]==false)
 check(dispatch("skySwitch")["failed"]==true)
 check(s.fence.render(s.id,"",0))
 var blocked=true
 var launched=0
 SkyNavigation.policy=object:SkyAppPolicy{
    override fun session(id:String)=s.takeIf { it.id==id }
    override fun allowed(id:String,app:String)=app=="a.app"||(!blocked&&app=="b.app")
    override fun switchApp(id:String,sourceId:String,destination:String,deadline:Long,current:()->Boolean,complete:(Boolean)->Unit){
      check(current()&&sourceId==s.targetId)
      launched++
      s.target=destination
      s.targetId="fresh"
      complete(true)
      complete(true)
    }
 }
 s.offered=action
 s.approved="cmd"
 check(s.fence.handoff(s.id,"",0,"intermediate","phone")=="stopped")
 check(dispatch("skyCapabilities")["navigation"]==true)
 check(s.fence.activate("phone"))
 check(s.fence.render(s.id,"intermediate",1))
 check(dispatch("skyCapabilities")["navigation"]==true)
 check(dispatch("skySwitch")["status"]=="stale"&&launched==0)
 blocked=false
 val result=dispatch("skySwitch")
 check(result["status"]=="stopped"&&(result["arrival"] as Map<*,*>)["targetId"]=="fresh")
 check(dispatch("skySwitch")["failed"]==true&&launched==1)
 println("Kotlin replay passed: missing policy, denied app, fresh arrival, repeat callback, stale source")
}
