// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.accounts

import java.net.URI
import java.net.URLDecoder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class McpRebindTest {
    private var owner="profile-A"
    private var clock=0L
    private var offline=false
    private var failWrites=0
    private var writes=0
    private var posts=0
    private var tokenSeq=0
    private val calls=mutableListOf<Pair<String,Map<String,String>>>()
    private val disk=object:Vault{
        var value:JSONObject?=null
        override fun read()=value
        override fun write(record:JSONObject?){
            if(failWrites>0){failWrites--;throw IllegalStateException("disk_full")}
            writes++
            value=record
        }
    }
    private val registry=McpRegistry(disk,{owner},{url,fields->
        calls+=url to fields
        posts++
        check(!offline)
        if(!fields.containsKey("grant_type"))JSONObject() else {
            val n=++tokenSeq
            JSONObject().put("token_type","Bearer").put("access_token","access-$n")
                .put("refresh_token","refresh-$n").put("expires_in",3600)
        }
    },{clock})
    private val plugin="rebind-demo"
    private val service="rebind-demo.api"
    private val urlA="https://old.example/mcp"
    private val urlB="https://new.example/mcp"
    private fun row(account:String=owner)=disk.value!!.getJSONObject(account).getJSONObject(service)
    private fun generation()=row().getString("generation")
    private fun add(revision:String="r1",url:String=urlA,transport:String="streamable-http",oauth:Boolean=true){
        val args=linkedMapOf<String,Any?>("op" to "add","owner" to owner,"id" to service,
            "url" to url,"transport" to transport,"plugin" to plugin,"revision" to revision)
        if(oauth){
            args["clientId"]="public-client"
            args["authorize"]="https://id.example/authorize"
            args["token"]="https://id.example/token"
            args["revoke"]="https://id.example/revoke"
            args["scope"]="mcp:read"
        }
        registry.control(args)
    }
    private fun login(expectResource:String=urlA):String{
        val launch=registry.control(linkedMapOf("op" to "login","owner" to owner,"id" to service,
            "generation" to generation()))!!
        val query=URI(launch).rawQuery
        val resource=URLDecoder.decode(query.split('&').single{it.startsWith("resource=")}.substringAfter('='),"UTF-8")
        assertEquals(expectResource,resource)
        val state=query.split('&').single{it.startsWith("state=")}
        return "$MCP_CALLBACK?$state&code=example"
    }
    private fun authorized(revision:String="r1",url:String=urlA,transport:String="streamable-http"){
        add(revision,url,transport)
        registry.complete(login(url))
    }
    private fun args(revision:String,url:String=urlA,transport:String="streamable-http",
        from:JSONObject=JSONObject(row().toString()),gen:String=from.getString("generation"),
        account:String=owner,pluginName:String=plugin,
        fromRevision:String=from.getString("revision"),fromUrl:String=from.getString("url"),
        fromTransport:String=from.getString("transport"))=linkedMapOf<String,Any?>(
        "op" to "rebind","owner" to account,"id" to service,"generation" to gen,
        "plugin" to pluginName,"revision" to revision,"url" to url,"transport" to transport,
        "fromRevision" to fromRevision,"fromUrl" to fromUrl,"fromTransport" to fromTransport)
    private fun rejected(expected:String,block:()->Unit){
        val e=runCatching(block).exceptionOrNull()
        assertTrue("expected McpRejected($expected) but $e",e is McpRejected && e.code==expected)
    }
    @Test fun upgradeAndRollbackRebindPreserveGrantAndInvalidateOldGeneration(){
        authorized("r1",urlA,"streamable-http")
        val before=JSONObject(row().toString())
        val oldGen=before.getString("generation")
        val access=before.getString("access")
        val refresh=before.getString("refresh")
        val postsBefore=posts
        assertNull(registry.control(args("r2",urlA,"streamable-http",before)))
        val upgraded=JSONObject(row().toString())
        assertEquals("r2",upgraded.getString("revision"))
        assertEquals(urlA,upgraded.getString("url"))
        assertEquals("streamable-http",upgraded.getString("transport"))
        assertTrue(upgraded.getBoolean("enabled"))
        assertNotEquals(oldGen,upgraded.getString("generation"))
        assertEquals(access,upgraded.getString("access"))
        assertEquals(refresh,upgraded.getString("refresh"))
        assertEquals("public-client",upgraded.getString("clientId"))
        assertEquals("mcp:read",upgraded.getString("scope"))
        assertEquals(postsBefore,posts)
        assertTrue(runCatching{registry.service(owner,service,oldGen,true)}.isFailure)
        assertEquals("r2",registry.service(owner,service,upgraded.getString("generation"),true).getString("revision"))
        assertTrue(registry.catalog(true).toString().contains("state=authorized"))
        val gen2=upgraded.getString("generation")
        assertNull(registry.control(args("r1",urlA,"streamable-http",upgraded)))
        val rolled=JSONObject(row().toString())
        assertEquals("r1",rolled.getString("revision"))
        assertNotEquals(gen2,rolled.getString("generation"))
        assertEquals(access,rolled.getString("access"))
        rejected("stale"){ registry.control(args("r2",urlA,"streamable-http",upgraded)) }
        assertEquals("r1",row().getString("revision"))
    }
    @Test fun oldOrInvalidRequestsAreRejectedWithoutMutation(){
        authorized("r1",urlA,"streamable-http")
        val current=JSONObject(row().toString())
        val before=disk.value.toString()
        val beforeWrites=writes
        rejected("stale"){ registry.control(args("r2",urlA,"streamable-http",current,gen="wrong")) }
        rejected("stale"){ registry.control(args("r2",urlA,"streamable-http",current,fromRevision="r0")) }
        rejected("stale"){ registry.control(args("r2",urlA,"streamable-http",current,fromUrl="https://old.example/other")) }
        rejected("stale"){ registry.control(args("r2",urlA,"streamable-http",current,fromTransport="sse")) }
        rejected("plugin_mismatch"){ registry.control(args("r2",urlA,"streamable-http",current,pluginName="other-plugin")) }
        rejected("declaration_invalid"){ registry.control(args("",urlA,"streamable-http",current)) }
        rejected("declaration_invalid"){ registry.control(args("r 2",urlA,"streamable-http",current)) }
        rejected("declaration_invalid"){ registry.control(args("r2","http://old.example/mcp","streamable-http",current)) }
        rejected("declaration_invalid"){ registry.control(args("r2","https://old.example/mcp?key=x","streamable-http",current)) }
        rejected("declaration_invalid"){ registry.control(args("r2",urlA,"ws",current)) }
        rejected("declaration_invalid"){ registry.control(args("r2",urlA,"streamable-http",current).also{it.remove("revision")}) }
        rejected("owner_changed"){ registry.control(args("r2",urlA,"streamable-http",current,account="profile-B")) }
        assertEquals(before,disk.value.toString())
        assertEquals(beforeWrites,writes)
        assertEquals("r1",row().getString("revision"))
    }
    @Test fun removedOrNonPluginServiceIsRejected(){
        registry.control(linkedMapOf("op" to "add","owner" to owner,"id" to service,
            "url" to urlA,"transport" to "streamable-http"))
        val manual=JSONObject(row().toString())
        rejected("plugin_mismatch"){ registry.control(linkedMapOf(
            "op" to "rebind","owner" to owner,"id" to service,"generation" to manual.getString("generation"),
            "plugin" to plugin,"revision" to "r2","url" to urlA,"transport" to "streamable-http",
            "fromRevision" to "r1","fromUrl" to urlA,"fromTransport" to "streamable-http")) }
        registry.control(linkedMapOf("op" to "remove","owner" to owner,"id" to service,
            "generation" to manual.getString("generation")))
        rejected("unavailable"){ registry.control(linkedMapOf(
            "op" to "rebind","owner" to owner,"id" to service,"generation" to manual.getString("generation"),
            "plugin" to plugin,"revision" to "r2","url" to urlA,"transport" to "streamable-http",
            "fromRevision" to "r1","fromUrl" to urlA,"fromTransport" to "streamable-http")) }
    }
    @Test fun endpointChangeRetiresGrantAndNeverSendsItToNewEndpoint(){
        authorized("r1",urlA,"streamable-http")
        val before=JSONObject(row().toString())
        val oldAccess=before.getString("access")
        val oldRefresh=before.getString("refresh")
        val oldGen=before.getString("generation")
        calls.clear()
        assertNull(registry.control(args("r2",urlB,"streamable-http",before)))
        val after=JSONObject(row().toString())
        assertEquals("r2",after.getString("revision"))
        assertEquals(urlB,after.getString("url"))
        assertNotEquals(oldGen,after.getString("generation"))
        for(k in listOf("access","refresh","expires","state","until","verifier","rejected")) assertFalse(after.has(k))
        assertEquals("public-client",after.getString("clientId"))
        assertEquals("https://id.example/token",after.getString("token"))
        assertEquals("mcp:read",after.getString("scope"))
        val revocations=calls.filter{it.first=="https://id.example/revoke"}
        assertEquals(2,revocations.size)
        assertEquals(setOf(oldAccess,oldRefresh),revocations.map{it.second["token"]}.toSet())
        assertTrue(revocations.all{it.second["client_id"]=="public-client"})
        assertFalse(disk.value.toString().contains(oldAccess))
        assertFalse(disk.value.toString().contains(oldRefresh))
        assertTrue(runCatching{registry.service(owner,service,after.getString("generation"),true)}.exceptionOrNull() is McpAuthorizationRequired)
        assertTrue(runCatching{registry.service(owner,service,oldGen,true)}.isFailure)
        assertTrue(registry.catalog(true).toString().contains("connected=false"))
        assertTrue(registry.catalog(true).toString().contains("state=login_required"))
        calls.clear()
        val callback=login(urlB)
        registry.complete(callback)
        val fresh=JSONObject(row().toString())
        assertNotEquals(oldAccess,fresh.getString("access"))
        assertNotEquals(oldRefresh,fresh.getString("refresh"))
        assertEquals("authorization_code",calls.single().second["grant_type"])
        assertEquals(urlB,calls.single().second["resource"])
        assertEquals("https://id.example/token",calls.single().first)
    }
    @Test fun endpointChangeCancelsPendingAuthorizationCallback(){
        add("r1",urlA)
        val callback=login(urlA)
        val pending=JSONObject(row().toString())
        assertTrue(pending.has("state") && pending.has("verifier"))
        assertNull(registry.control(args("r2",urlB,"streamable-http",pending)))
        val after=JSONObject(row().toString())
        for(k in listOf("state","until","verifier")) assertFalse(after.has(k))
        calls.clear()
        assertTrue(runCatching{registry.complete(callback)}.isFailure)
        assertTrue(calls.isEmpty())
        assertTrue(registry.catalog(true).toString().contains("state=login_required"))
    }
    @Test fun revisionOnlyRebindKeepsPendingLogin(){
        add("r1",urlA)
        val callback=login(urlA)
        val pending=JSONObject(row().toString())
        assertNull(registry.control(args("r2",urlA,"streamable-http",pending)))
        assertEquals(pending.getString("state"),row().getString("state"))
        registry.complete(callback)
        assertTrue(registry.catalog(true).toString().contains("state=authorized"))
    }
    @Test fun transportChangeSameEndpointKeepsGrant(){
        authorized("r1",urlA,"streamable-http")
        val before=JSONObject(row().toString())
        calls.clear()
        assertNull(registry.control(args("r2",urlA,"sse",before)))
        val after=JSONObject(row().toString())
        assertEquals("sse",after.getString("transport"))
        assertEquals(before.getString("access"),after.getString("access"))
        assertEquals(before.getString("refresh"),after.getString("refresh"))
        assertTrue(calls.isEmpty())
        assertEquals("sse",registry.service(owner,service,after.getString("generation"),true).getString("transport"))
    }
    @Test fun endpointChangeCommitsLocallyWhenRevokeFails(){
        authorized("r1",urlA,"streamable-http")
        val before=JSONObject(row().toString())
        val oldAccess=before.getString("access")
        offline=true
        val error=runCatching{registry.control(args("r2",urlB,"streamable-http",before))}.exceptionOrNull()
        assertTrue(error is RemoteRevokeIncomplete)
        val after=JSONObject(row().toString())
        assertEquals("r2",after.getString("revision"))
        assertEquals(urlB,after.getString("url"))
        assertNotEquals(before.getString("generation"),after.getString("generation"))
        for(k in listOf("access","refresh","expires","state","until","verifier","rejected")) assertFalse(after.has(k))
        assertFalse(disk.value.toString().contains(oldAccess))
        rejected("stale"){ registry.control(args("r2",urlB,"streamable-http",before)) }
    }
    @Test fun failedWriteLeavesOldStateAndRetrySucceeds(){
        authorized("r1",urlA,"streamable-http")
        val before=JSONObject(row().toString())
        val beforeDisk=disk.value.toString()
        val beforeWrites=writes
        failWrites=1
        val request=args("r2",urlB,"streamable-http",before)
        assertTrue(runCatching{registry.control(request)}.isFailure)
        assertEquals(beforeDisk,disk.value.toString())
        assertEquals(beforeWrites,writes)
        assertEquals("r1",row().getString("revision"))
        assertEquals(before.getString("generation"),row().getString("generation"))
        assertEquals(before.getString("access"),row().getString("access"))
        assertNull(registry.control(request))
        val after=JSONObject(row().toString())
        assertEquals("r2",after.getString("revision"))
        assertEquals(urlB,after.getString("url"))
        assertEquals(beforeWrites+1,writes)
        assertTrue(runCatching{registry.service(owner,service,before.getString("generation"),true)}.isFailure)
    }
    @Test fun accountSwitchRejectsOldOwnerRequest(){
        authorized("r1",urlA,"streamable-http")
        val before=JSONObject(row().toString())
        val request=args("r2",urlB,"streamable-http",before)
        val expected=before.toString()
        owner="profile-B"
        rejected("owner_changed"){ registry.control(request) }
        assertEquals(expected,disk.value!!.getJSONObject("profile-A").getJSONObject(service).toString())
        assertFalse(disk.value!!.optJSONObject("profile-B")?.has(service) ?: false)
        owner="profile-A"
        assertNull(registry.control(request))
        assertEquals("r2",row().getString("revision"))
    }
    @Test fun profileSwitchBeforeCommitAbortsWithoutWrite(){
        authorized("r1",urlA,"streamable-http")
        val before=JSONObject(row().toString())
        val beforeDisk=disk.value.toString()
        val request=args("r2",urlB,"streamable-http",before)
        var calls=0
        val racing=McpRegistry(disk,{ calls++; if(calls>=3)"profile-B" else "profile-A" },{_,_->error("no network")},{clock})
        val error=runCatching{racing.control(request)}.exceptionOrNull()
        assertTrue("expected owner_changed but $error",error is McpRejected && error.code=="owner_changed")
        assertEquals(beforeDisk,disk.value.toString())
        assertEquals("r1",disk.value!!.getJSONObject("profile-A").getJSONObject(service).getString("revision"))
        assertFalse(disk.value!!.toString().contains("profile-B"))
    }
    @Test fun concurrentDuplicateRebindHasSingleWinner(){
        authorized("r1",urlA,"streamable-http")
        val before=JSONObject(row().toString())
        val request=args("r2",urlA,"streamable-http",before)
        val beforeWrites=writes
        val pool=Executors.newFixedThreadPool(6)
        val start=CountDownLatch(1)
        val results=Array(6){pool.submit<Any>{
            start.await()
            runCatching{registry.control(request)}.fold({"ok"},{e->(e as? McpRejected)?.code ?: e.javaClass.simpleName})
        }}
        start.countDown()
        val outcomes=results.map{it.get(10,TimeUnit.SECONDS)}
        pool.shutdownNow()
        assertEquals(1,outcomes.count{it=="ok"})
        assertEquals(5,outcomes.count{it=="stale"})
        assertEquals(beforeWrites+1,writes)
        assertEquals("r2",row().getString("revision"))
        assertNotEquals(before.getString("generation"),row().getString("generation"))
    }
    @Test fun oldHandleIsRejectedAfterRebindAndNewEndpointGetsNoOldBearer(){
        authorized("r1",urlA,"streamable-http")
        val gen1=generation()
        var requests=0
        var lastAuth:String?=null
        val client=OkHttpClient.Builder().addInterceptor{chain->
            requests++
            lastAuth=chain.request().header("Authorization")
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .header("content-type","application/json").body("{}".toResponseBody()).build()
        }.build()
        val io=McpExchange(registry,client)
        fun query(gen:String,url:String,op:String="open")=JSONObject(linkedMapOf<String,Any>(
            "op" to op,"owner" to owner,"service" to service,"revision" to gen,"url" to url,
            "action" to "tool_search","approval" to "perm_12345678","method" to "POST",
            "headers" to JSONObject(),"body" to """{"jsonrpc":"2.0","method":"tools/list"}"""))
        val handle=io.command(query(gen1,urlA)){false}.getString("handle")
        assertEquals(1,requests)
        assertEquals("Bearer "+row().getString("access"),lastAuth)
        assertNull(registry.control(args("r2",urlA,"streamable-http")))
        val gen2=generation()
        val readOld=query(gen1,urlA,"read").put("handle",handle)
        assertTrue(runCatching{io.command(readOld){false}}.isFailure)
        assertEquals(0,io.pendingTimers())
        val handle2=io.command(query(gen2,urlA)){false}.getString("handle")
        assertEquals(2,requests)
        io.command(JSONObject(linkedMapOf<String,Any>("op" to "close","owner" to owner,"service" to service,
            "revision" to gen2,"handle" to handle2))){false}
        assertNull(registry.control(args("r3",urlB,"streamable-http")))
        val gen3=generation()
        val beforeCalls=requests
        val error=runCatching{io.command(query(gen3,urlB)){false}}.exceptionOrNull()
        assertTrue(error is McpAuthorizationRequired)
        assertEquals(beforeCalls,requests)
        assertTrue(runCatching{io.command(query(gen3,urlA)){false}}.isFailure)
        io.invalidate()
        assertEquals(0,io.pendingTimers())
    }
    @Test fun bunnyMcpRebindErrorsAreStableCodes(){
        assertEquals("owner_changed",rebindError(McpRejected("owner_changed")))
        assertEquals("stale",rebindError(McpRejected("stale")))
        assertEquals("unavailable",rebindError(McpRejected("unavailable")))
        assertEquals("declaration_invalid",rebindError(McpRejected("declaration_invalid")))
        assertEquals("plugin_mismatch",rebindError(McpRejected("plugin_mismatch")))
        assertEquals("failed",rebindError(IllegalStateException("secret detail")))
    }
}
