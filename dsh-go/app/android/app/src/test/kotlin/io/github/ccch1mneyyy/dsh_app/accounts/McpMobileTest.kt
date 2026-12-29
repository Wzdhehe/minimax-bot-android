// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.accounts

import java.net.URI
import okhttp3.*
import okhttp3.ResponseBody.Companion.toResponseBody
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class McpMobileTest {
    private var owner="local"
    private var clock=0L
    private val log=mutableListOf<String>()
    private val disk=object:Vault{
        var value:JSONObject?=null
        override fun read()=value
        override fun write(record:JSONObject?){value=record}
    }
    private var offline=false
    private var renewable=true
    private val registry=McpRegistry(disk,{owner},{_,fields->
        log+=fields["grant_type"]?:"revoke"
        check(!offline)
        JSONObject().put("access_token","mock-access").put("expires_in",60).also{
            if(renewable)it.put("refresh_token","mock-refresh")
        }
    },{clock})
    private val config=mapOf("owner" to owner,"id" to "demo","transport" to "http","op" to "add",
        "url" to "https://demo.example/mcp","clientId" to "public-test",
        "authorize" to "https://id.example/authorize","token" to "https://id.example/token","revoke" to "https://id.example/revoke")
    private fun generation()=disk.value!!.getJSONObject(owner).getJSONObject("demo").getString("generation")
    private fun op(name:String)=registry.control(config+mapOf("op" to name,"generation" to generation()))
    private fun login():String {
        registry.control(config)
        val url=op("login")!!
        assertTrue(url.contains("code_challenge_method=S256"))
        val state=URI(url).query.split('&').single{it.startsWith("state=")}
        return "$MCP_CALLBACK?$state&code=example"
    }
    @Test fun failedRevocationRetiresLocalAccess(){
        registry.complete(login())
        val before=generation()
        offline=true
        assertTrue(runCatching{op("revoke")}.exceptionOrNull() is RemoteRevokeIncomplete)
        assertEquals(2,log.count{it=="revoke"})
        assertNotEquals(before,generation())
        assertFalse(disk.value.toString().contains("mock-"))
        assertTrue(runCatching{registry.service(owner,"demo",before,true)}.isFailure)
    }
    @Test fun expiredAccessWithoutRefreshAllowsNewLogin(){
        renewable=false
        registry.complete(login())
        clock=70000
        assertFalse(registry.catalog(false).toString().contains("enabled=true"))
        assertNotNull(op("login"))
    }
    @Test fun pkceAndIsolation(){
        val callback=login()
        assertTrue(runCatching{registry.complete(callback+"&state=other")}.isFailure)
        owner="second"
        assertTrue(runCatching{registry.complete(callback)}.isFailure)
        owner="local"
        registry.complete(callback)
        assertTrue(runCatching{registry.complete(callback)}.isFailure)
        assertFalse(registry.catalog(true).toString().contains("mock-"))
        assertFalse(registry.catalog(false).toString().contains("token"))
        val old=generation()
        clock=55000
        registry.service(owner,"demo",old,true)
        assertEquals(listOf("authorization_code","refresh_token"),log)
        op("disable")
        assertTrue(runCatching{registry.service(owner,"demo",old,true)}.isFailure)
        op("revoke")
        assertEquals(2,log.count{it=="revoke"})
        op("remove")
        assertFalse(disk.value.toString().contains("mock-"))
    }
    @Test fun expiryAndInvalidDestinations(){
        for(url in listOf("http://demo.example","https://127.0.0.1/mcp","https://demo.example/?key=secret"))
            assertTrue(runCatching{registry.control(config+("url" to url))}.isFailure)
        val callback=login()
        clock=301000
        assertTrue(runCatching{registry.complete(callback)}.isFailure)
        assertTrue(log.isEmpty())
    }
    @Test fun nativeTransportUsesOnlyRegisteredTargetAndMethod(){
        registry.complete(login())
        val client=OkHttpClient.Builder().addInterceptor{ chain->
            assertEquals("Bearer mock-access",chain.request().header("Authorization"))
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .header("content-type","application/json").body("{}".toResponseBody()).build()
        }.build()
        val io=McpExchange(registry,client)
        val q=JSONObject(config).put("op","open").put("service","demo").put("revision",generation())
            .put("action","tool_search").put("approval","perm_12345678").put("method","POST")
            .put("headers",JSONObject()).put("body","{\"jsonrpc\":\"2.0\",\"method\":\"tools/list\"}")
        assertTrue(runCatching{io.command(JSONObject(q.toString()).put("url","https://other.example/")){false}}.isFailure)
        assertTrue(runCatching{io.command(JSONObject(q.toString()).put("action","mcp_invoke")){false}}.isFailure)
        val handle=io.command(q){false}.getString("handle")
        q.put("op","read").put("handle",handle)
        assertEquals("e30=",io.command(q){false}.getString("bytes"))
        op("disable")
        assertTrue(runCatching{io.command(q){false}}.isFailure)
        io.invalidate()
        assertEquals(0,io.pendingTimers())
    }
    @Test fun deniedCallbackConsumesStateEvenAcrossRestart(){
        val callback=login()
        assertTrue(runCatching{registry.complete(callback.substringBefore("&code")+"&error=access_denied")}.isFailure)
        val restarted=McpRegistry(disk,{owner},{_,_->error("unexpected")},{clock})
        assertFalse(restarted.catalog(true).toString().contains("pending=true"))
        assertTrue(runCatching{registry.complete(callback)}.isFailure)
        assertTrue(log.isEmpty())
    }
    @Test fun cancelledReadDoesNotLeakBytes(){
        registry.complete(login())
        val client=OkHttpClient.Builder().addInterceptor{ chain->
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body("private".toResponseBody()).build()
        }.build()
        val io=McpExchange(registry,client)
        val q=JSONObject(config).put("op","open").put("service","demo").put("revision",generation())
            .put("action","tool_search").put("approval","perm_12345678").put("method","POST")
            .put("headers",JSONObject()).put("body","{\"jsonrpc\":\"2.0\",\"method\":\"tools/list\"}")
        val handle=io.command(q){false}.getString("handle")
        q.put("op","read").put("handle",handle)
        assertTrue(runCatching{io.command(q){true}}.isFailure)
        assertTrue(io.command(q){false}.getBoolean("done"))
        io.invalidate()
        assertEquals(0,io.pendingTimers())
    }
    @Test fun restoredAuthStatusIsLocalAndRedacted(){
        val callback=login()
        fun status()=registry.catalog(true).toString()
        assertTrue(status().contains("state=authorizing"))
        registry.complete(callback)
        val restarted=McpRegistry(disk,{owner},{_,_->error("no probes")},{clock})
        val before=generation()
        assertTrue(restarted.catalog(true).toString().contains("state=authorized"))
        clock=55000
        repeat(10){assertTrue(restarted.catalog(true).toString().contains("state=refresh_required"))}
        assertEquals(listOf("authorization_code"),log)
        assertFalse(status().contains("mock-"))
        owner="another"
        assertTrue(runCatching{restarted.service("local","demo",before,true)}.isFailure)
        assertFalse(restarted.catalog(true).toString().contains("demo"))
    }
    @Test fun ownerSwitchClosesIdleResponseAndDeadline(){
        registry.complete(login())
        val client=OkHttpClient.Builder().addInterceptor{ chain->
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body("private".toResponseBody()).build()
        }.build()
        val io=McpExchange(registry,client)
        val q=JSONObject(config).put("op","open").put("service","demo").put("revision",generation())
            .put("action","tool_search").put("approval","perm_12345678").put("method","POST")
            .put("headers",JSONObject()).put("body","{\"jsonrpc\":\"2.0\",\"method\":\"tools/list\"}")
        val handle=io.command(q){false}.getString("handle")
        assertEquals(1,io.pendingTimers())
        owner="other"
        io.command(JSONObject().put("op","catalog")){false}
        assertEquals(0,io.pendingTimers())
        assertTrue(io.command(q.put("op","read").put("handle",handle)){false}.getBoolean("done"))
    }

    @Test fun rejectedAccessRequiresFreshConsentWithoutReplaying(){
        registry.complete(login())
        val old=generation()
        var calls=0
        val client=OkHttpClient.Builder().addInterceptor{chain->
            calls++
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(401).message("Denied")
                .body("private".toResponseBody()).build()
        }.build()
        val io=McpExchange(registry,client)
        val q=JSONObject(config).put("op","open").put("service","demo").put("revision",old)
            .put("action","tool_search").put("approval","perm_12345678").put("method","POST")
            .put("headers",JSONObject()).put("body","""{"jsonrpc":"2.0","method":"tools/list"}""")
        assertTrue(runCatching{io.command(q){false}}.exceptionOrNull() is McpAuthorizationRequired)
        assertTrue(runCatching{io.command(q){false}}.isFailure)
        assertEquals(1,calls)
        assertEquals(0,io.pendingTimers())
        assertFalse(registry.catalog(false).toString().contains("enabled=true"))
        assertTrue(registry.catalog(true).toString().contains("state=authorization_rejected"))
        assertNotNull(op("login"))
    }

    @Test fun cancellationChecksOnlyWhileExecutingAndNoTimerAfterAbort() {
        registry.complete(login())
        val armedAt = java.util.concurrent.atomic.AtomicLong()
        val checks = java.util.concurrent.atomic.AtomicInteger()
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val until = System.nanoTime() + java.util.concurrent.TimeUnit.SECONDS.toNanos(3)
            armedAt.set(System.nanoTime())
            while (!chain.call().isCanceled() && System.nanoTime() < until) Thread.sleep(1)
            check(chain.call().isCanceled())
            throw java.io.IOException("mock cancelled")
        }.build()
        val exchange = McpExchange(registry, client)
        val q = JSONObject(config).put("op","open").put("service","demo").put("revision", generation())
            .put("action","tool_search").put("approval","perm_12345678").put("method","POST")
            .put("headers",JSONObject()).put("body","{\"jsonrpc\":\"2.0\",\"method\":\"tools/list\"}")
        repeat(6) { sample ->
            assertEquals(0, exchange.pendingTimers())
            armedAt.set(0L)
            checks.set(0)
            assertThrows(java.io.IOException::class.java) {
                exchange.command(q) {
                    val cancel = armedAt.get() != 0L
                    if (cancel) checks.incrementAndGet()
                    cancel
                }
            }
            val elapsed = System.nanoTime() - armedAt.get()
            assertTrue(checks.get() > 0)
            assertEquals(0, exchange.pendingTimers())
            if (sample > 0) println("MCP ${checks.get()} $elapsed")
        }
        val count = checks.get()
        Thread.sleep(120)
        assertEquals(count, checks.get())
        assertEquals(0, exchange.pendingTimers())
    }
}
