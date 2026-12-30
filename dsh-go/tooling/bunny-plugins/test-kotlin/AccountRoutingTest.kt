// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.accounts

import io.github.ccch1mneyyy.dsh_app.model.*
import io.github.ccch1mneyyy.dsh_app.bot.*
import org.json.JSONObject
import org.json.JSONArray
import java.net.URI
import java.net.HttpURLConnection

private class TestVault:Vault {
    var item:JSONObject?=null
    override fun read()=item
    override fun write(record:JSONObject?) {item=record}
}
private fun profiles(){
    val disk=TestVault()
    fun row(name:String)=JSONObject().put("name",name).put("login",JSONObject().put("access","test-$name")
        .put("expires",Long.MAX_VALUE).put("refresh","placeholder"))
    disk.item=JSONObject().put("active","one").put("rows",JSONObject().put("one",row("a")).put("two",row("b")))
    var clears=0
    val p=Profiles(disk,{_,_->JSONObject()},{},{clears++})
    val before=p.status()
    check(!before.toString().contains("test-"))
    check(p.modelRoute().ids==listOf("one"))
    val epoch=before["epoch"] as String
    p.checked(epoch,true)
    check(p.authorize(epoch,true)=="test-a")
    check(runCatching {p.authorize(epoch,true)}.isFailure)
    p.action("auto",before+("enabled" to true))
    val route=p.modelRoute()
    check(route.ids==listOf("one","two"))
    check(route.token("two")=="test-b")
    route.accept("two")
    check(p.active=="two" && p.lease()=="test-b")
    check(runCatching {route.token("one")}.isFailure)
    check(runCatching {p.checked(epoch,true)}.isFailure)
    p.action("switch",p.status()+("id" to "one"))
    check(Profiles(disk,{_,_->error("")},{}).active=="one")
    p.action("logout",p.status())
    check(p.active=="two" && p.status()["auto"]==false)
    p.action("logout",p.status())
    check(disk.item==null && clears==2)
    val bad=row("expired")
    bad.getJSONObject("login").put("expires",0)
    disk.item=JSONObject().put("active","old").put("rows",JSONObject().put("old",bad))
    val broken=Profiles(disk,{_,_->JSONObject().put("error","invalid_grant")},{},{clears++})
    val stale=broken.modelRoute()
    check(runCatching { stale.token("old") }.exceptionOrNull() is AccountError)
    check(broken.status()["authenticated"]==false && clears==3)
    check(runCatching { stale.accept("old") }.isFailure)
    check(Profiles(disk,{_,_->error("")},{}).status()["authenticated"]==false)
    broken.action("logout",broken.status())
    check(disk.item==null)
}
private fun media(){
    var now=1800000000000L
    var host="https://api.minimax.cn"
    val vault=TestVault()
    val session=DeviceSession(vault,{path,args->
        check(args["client_id"]!="mcode-public" && "audience" !in args)
        if(path=="device/code"){
            check(args["scope"]=="openid profile coding_plan")
            JSONObject().put("state",args.getValue("state")).put("user_code","123")
                .put("expired_in",now+60000).put("interval",1000)
                .put("verification_uri","https://account.minimaxi.com/oauth")
        } else {
            check(args["user_code"]=="123" || args["grant_type"]=="refresh_token")
            JSONObject().put("status","success").put("access_token","test-media")
                .put("refresh_token","test-refresh").put("expired_in",now+60000).put("resource_url",host)
        }
    },{},{now},true)
    session.begin();now+=1100;session.poll()
    check(session.lease()=="test-media")
    now+=50000;host="https://invalid.example"
    check(runCatching {session.lease()}.isFailure)
    host="https://api.minimax.cn"
    check(session.lease()=="test-media")
}
private fun panel(){
    val identity=AccountPanel { JSONObject("""{"data":{"user_info":{"real_user_id":123,"nickName":"小兔"}}}""") }
    check(identity.identity("fixture")==("123" to "小兔"))
    check(AccountPanel { JSONObject("""{"userInfo":{"realUserID":"one","name":"hidden@example.com"}}""") }.identity("fixture").second==null)
    var count=0
    val api=AccountPanel { req->
        check(req.header("Authorization")=="Bearer fixture")
        check((req.header("yy")!=null)==(req.url.host=="agent.minimax.cn"))
        when(req.url.encodedPath.substringAfterLast('/')){
            "info"->JSONObject("""{"userInfo":{"realUserID":"user"}}""")
            "status"->JSONObject().put("days",JSONArray((1..7).map { JSONObject().put("day_no",it)
                .put("status",if(it==2) 2 else 1).put("points",10).put("is_today",it==2)}))
            "claim"->{check(req.method=="POST");count++;JSONObject().put("claim_result",1)}
            "get_user_extra_info"->JSONObject("""{"workspaces":[{"workspace_type":0,"opcredit_balance":0,"op_group_id":"g"}]}""")
            "usage_summary"->{check(req.header("X-Group-Id")=="g");JSONObject("""{"total_token_consumed":"40","date_model_usage":[]}""")}
            else->JSONObject("""{"model_remains":[{"model_name":"general","current_weekly_used_percent":"28%"}]}""")
        }
    }
    val info=api.load("fixture",false)
    check(info["credits"]=="0" && info["weekly"]=="28%" && info["tokens"]=="40" && info["claimable"]==true && count==0)
    check(api.load("fixture",true)["claimed"]==true && count==1)
}
private fun broker(code:Int,sse:Boolean=false,partial:Boolean=false,model:String="MiniMax-M4"){
    var attempts=0
    var accepted=""
    fun candidate(key:String):NativeProvider=NativeProvider("anthropic-messages",
        "https://agent.minimax.cn/mavis/api/v1/llm/v1",key,false,
        if(key=="fixture1") ({ candidate("fixture2") }) else null,{accepted=key})
    val requests=mutableListOf<NativeModelRequest>()
    val transport=ProviderTransport { req->
        requests.add(req)
        object:ProviderCall{
            override fun close(){}
            override fun cancel(){}
            override fun execute():ProviderResponse{
                attempts++
                if(sse && attempts==1){
                    val prefix=if(partial) "data: {\"type\":\"content_block_delta\"}\n\n" else ""
                    val event="data: {\"type\":\"error\",\"error\":{\"code\":$code}}\n\n"
                    return ProviderResponse(200,"text/event-stream",(prefix+event).byteInputStream())
                }
                return if(attempts==1) ProviderResponse(402,"application/json",
                    """{"base_resp":{"status_code":$code}}""".byteInputStream())
                else ProviderResponse(200,"text/event-stream","data: {\"type\":\"message_stop\"}\n\n".byteInputStream())
            }
        }
    }
    NativeModelBroker({_,_->candidate("fixture1")},transport).use { native->
        val conn=URI(native.session.baseUrl+"/v1/model/stream").toURL().openConnection() as HttpURLConnection
        conn.setRequestProperty("Authorization","Bearer "+native.session.token)
        conn.setRequestProperty("Content-Type","application/json")
        conn.doOutput=true
        conn.readTimeout=5000
        conn.outputStream.use {it.write("""{"providerId":"bunny-subscription","modelId":"$model","messages":[{"role":"user","content":"hi"}]}""".toByteArray())}
        val text=conn.inputStream.bufferedReader().use { it.readText() }
        check(!text.contains("fixture"))
        check(requests.isNotEmpty() && requests.all { JSONObject(it.body).getString("model")==model })
        if(partial) check(attempts==1 && accepted=="fixture1") else if(code==2056){
            check(attempts==2 && accepted=="fixture2" && text.contains("message_stop"))
            check(requests[0].body==requests[1].body)
            check(requests[1].headers["Authorization"]=="Bearer fixture2" && "x-api-key" !in requests[1].headers)
        }else check(attempts==1 && accepted.isEmpty())
    }
}
fun main(){
    val row=subscriptionRow()
    check(row.models==listOf("MiniMax-M3.1-Flash","MiniMax-M4","DeepSeek-Flash"))
    val flash=row.modelSettings.single { it.modelId=="DeepSeek-Flash" }
    check(flash.enabled && flash.supportsImageInput && flash.toJson().getJSONArray("effortOptions").getString(0)=="none" && !flash.toJson().has("limit"))
    check(GuestProviderCatalog.encode(listOf(row),row.providerId,"DeepSeek-Flash").contains("DeepSeek-Flash"))
    broker(2056,model="DeepSeek-Flash")
    check(BunnyMmx.credentialSource(false,null,false){"mmx-active"}=="mmx-active")
    check(BunnyMmx.credentialSource(false,"mmx-old",true){null}==null)
    check(BunnyMmx.credentialSource(false,"mmx-old",true){"mmx-active"}=="mmx-active")
    check(BunnyMmx.credentialSource(false,"custom",true){error("unexpected")}=="custom")
    check(BunnyMmx.credentialSource(false,null,true){error("unexpected")}==null)
    check(BunnyMmx.credentialSource(true,"custom",true){error("unexpected")}==null)
    profiles();media();panel();broker(2056);broker(401);broker(2056,true);broker(2056,true,true)
    println("PASS profile isolation, MMX grant, panel, quota retry and auth rejection")
}
