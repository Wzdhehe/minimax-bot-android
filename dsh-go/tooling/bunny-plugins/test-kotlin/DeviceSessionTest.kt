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

fun main(){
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
