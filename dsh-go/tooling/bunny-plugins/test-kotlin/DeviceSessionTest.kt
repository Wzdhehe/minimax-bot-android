// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.accounts

import java.security.MessageDigest
import java.util.Base64
import org.json.JSONObject
import java.util.concurrent.CountDownLatch
import kotlin.concurrent.thread

private class Memory:Vault {
    var value:JSONObject?=null
    override fun read()=value
    override fun write(record:JSONObject?){value=record}
}
private fun prompt()=JSONObject().put("user_code","test-code").put("device_code","private")
    .put("verification_uri","https://account.minimax.cn/check").put("expires_in",600).put("interval",1)
private fun grant()=JSONObject().put("access_token","fixture").put("refresh_token","fixture2")
    .put("expires_in",120).put("scope","agent.default").put("token_type","Bearer")

private fun races(){
    var time=1800000000000L
    val disk=Memory()
    val entered=CountDownLatch(1)
    val release=CountDownLatch(1)
    var user="first"
    val p=Profiles(disk,{path,_->if(path=="device/code") prompt() else grant()},{},
        clock={time}, identify={
            entered.countDown()
            release.await(5,java.util.concurrent.TimeUnit.SECONDS)
            user to "Same name"
        })
    fun begin(owner:String)=p.action("login",p.status()+("owner" to owner))
    fun finish(request:Map<String,Any>){ time+=1001;p.action("poll",request) }
    val first=begin("old")
    var stale=false
    val t=thread { stale=runCatching { finish(first) }.exceptionOrNull() is AccountError }
    check(entered.await(3,java.util.concurrent.TimeUnit.SECONDS))
    p.action("cancel",first)
    val next=begin("new")
    check(runCatching { p.action("cancel",first) }.isFailure)
    release.countDown();t.join()
    check(stale && disk.value==null)
    finish(next)
    val id=p.active
    p.action("remark",p.status()+mapOf("id" to id,"remark" to "Personal"))
    repeat(7){user="other$it";finish(begin(user))}
    user="extra"
    check((runCatching { finish(begin(user)) }.exceptionOrNull() as AccountError).code=="ACCOUNT_LIMIT")
    user="first";finish(begin("again"))
    check(p.active==id && p.status()["activeName"]=="Personal")
    check((p.status()["profiles"] as List<*>).size==8)
    p.action("auto",p.status()+("enabled" to true))
    val abandoned=begin("orphan")
    check(p.modelRoute().ids.size==1)
    time+=601000
    check(p.modelRoute().ids.size==8)
    check((runCatching { finish(abandoned) }.exceptionOrNull() as AccountError).code=="expired_token")
    val renewals=java.util.concurrent.atomic.AtomicInteger()
    val restored=Profiles(disk,{_,_->renewals.incrementAndGet();grant()},{},clock={time})
    time+=200000
    val workers=List(4){java.util.concurrent.FutureTask { restored.lease() }.also { thread { it.run() } }}
    check(workers.all { it.get()=="fixture" } && renewals.get()==1)
}
fun main(){
    races()
    val legacy=Memory()
    fun old()=JSONObject().put("access","fixture").put("refresh","old").put("expires",Long.MAX_VALUE)
    legacy.value=JSONObject().put("active","a").put("auto",true).put("rows",JSONObject()
        .put("a",JSONObject().put("name","账号 1").put("login",old()).put("linkId","keep").put("media",old()))
        .put("b",JSONObject().put("name","账号 2").put("login",old())))
    var user="stable-id"
    val profiles=Profiles(legacy,{path,_->if(path=="device/code") prompt() else grant()},{},
        identify={ user to "小兔" })
    val version=profiles.status()["epoch"] as String
    for(id in listOf("a","b")) profiles.resolve(version,id)
    check(profiles.status()["activeName"]=="小兔" && !profiles.status().toString().contains(user))
    check(profiles.modelRoute().ids==listOf("a"))
    val abandoned=profiles.action("login",profiles.status())
    check(profiles.action("status",emptyMap<String,Any>())["authenticated"]==true)
    check(profiles.verificationUrl(abandoned).startsWith("https:"))
    profiles.action("cancel",abandoned)
    check(runCatching { profiles.action("poll",abandoned) }.isFailure)
    fun addAccount(){
        val challenge=profiles.action("login",profiles.status())
        Thread.sleep(1050)
        profiles.action("poll",challenge)
    }
    addAccount()
    check(profiles.active=="a" && profiles.mediaId()=="mmx-keep")
    check(legacy.value!!.getJSONObject("rows").length()==2)
    check(legacy.value!!.getJSONObject("rows").getJSONObject("a").getJSONObject("login").getString("refresh")=="fixture2")
    user="different-id"
    addAccount()
    check(legacy.value!!.getJSONObject("rows").length()==3 && profiles.active!="a")
    val offline=Profiles(Memory(),{path,_->if(path=="device/code") prompt() else grant()},{},identify={error("offline")})
    val offlineChallenge=offline.action("login",offline.status())
    Thread.sleep(1050)
    check(offline.action("poll",offlineChallenge)["activeName"]=="账号 1")
    var now=1000L
    val vault=Memory()
    val phone=Profiles(vault,{_,_->prompt()},{error("must not open browser")})
    val login=phone.action("login",phone.status())
    check(phone.verificationUrl(login)=="https://account.minimax.cn/check")
    check(runCatching { phone.verificationUrl(login+("userCode" to "other")) }.isFailure)
    phone.action("cancel",login)
    check(runCatching { phone.verificationUrl(login) }.isFailure)
    for(query in listOf("user_code=test-code","device_code=private","x=pr%69vate","access_token=secret")){
        val url="https://account.minimax.cn/check?$query"
        val flow=DeviceSession(vault,{_,_->prompt().put("verification_uri_complete",url)},{},{now})
        flow.begin()
        check((runCatching { flow.verificationUrl("test-code") }.getOrNull()==url)==query.startsWith("user_code"))
        now+=601000
        check(runCatching { flow.verificationUrl("test-code") }.isFailure)
    }
    now=1000L
    var count=0
    var challenge=""
    var opens=0
    fun session()=DeviceSession(vault,{path,args->
        check(args["client_id"]=="mcode-public")
        when(path){
            "device/code"->{challenge=args.getValue("code_challenge");prompt()}
            "token"->{
                if(args["grant_type"]=="refresh_token"){
                    check(args["refresh_token"]=="fixture2")
                    grant().apply {remove("refresh_token");put("access_token","renewed")}
                }else{
                    check(args["device_code"]=="private")
                    val hash=MessageDigest.getInstance("SHA-256").digest(args.getValue("code_verifier").toByteArray())
                    check(Base64.getUrlEncoder().withoutPadding().encodeToString(hash)==challenge)
                    when(++count){
                        1 -> JSONObject().put("status","pending")
                        2 -> JSONObject().put("error","slow_down")
                        else -> grant()
                    }
                }
            }
            "revoke"->JSONObject()
            else -> error("unexpected")
        }
    },{opens++},{now})
    val s=session()
    check(s.begin()==s.begin() && s.begin().keys==setOf("pending","userCode"))
    s.browser();check(opens==1)
    s.poll();check(count==0)
    repeat(2){now+=1000;s.poll()}
    now+=5000;s.poll();check(count==2)
    now+=1000;check(s.poll()["authenticated"]==true)
    check(!s.status().toString().contains("fixture"))
    val restored=session()
    check(restored.lease()=="fixture")
    now+=100000
    check(restored.lease()=="renewed")
    check(restored.logout() && vault.read()==null)
    val invalid=DeviceSession(vault,{_,_->prompt().put("verification_uri","https://account.minimax.cn.invalid/")},{},{now})
    check(runCatching{invalid.begin()}.isFailure)
    val event=CountDownLatch(1);val resume=CountDownLatch(1)
    val racing=DeviceSession(vault,{path,_->
        if(path=="device/code")prompt() else {event.countDown();resume.await();grant()}
    },{},{now})
    racing.begin();now+=1000
    val t=thread {runCatching{racing.poll()}}
    event.await();racing.cancel();resume.countDown();t.join();check(vault.read()==null)
    val compat=DeviceSession(vault,{path,args->
        if(path=="device/code")prompt().apply {remove("device_code");remove("expires_in");put("expired_in",600);put("interval",1000)}
        else {check(args["user_code"]=="test-code");JSONObject().put("status","denied")}
    },{},{now})
    compat.begin();now+=1000
    check((runCatching{compat.poll()}.exceptionOrNull() as AccountError).code=="access_denied")
    check(vault.read()==null)
    println("PASS device login, PKCE, polling, refresh, logout, denied, host validation and cancellation")
}
