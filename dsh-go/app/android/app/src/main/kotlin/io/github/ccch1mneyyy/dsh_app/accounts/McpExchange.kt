// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.accounts

import io.github.ccch1mneyyy.dsh_app.model.PublicWeb
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.Base64
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit

internal class McpExchange(private val registry:McpRegistry,private val client:Call.Factory) {
    private val watchdog=ScheduledThreadPoolExecutor(1) { r->Thread(r,"mcp-timeout").apply{isDaemon=true} }.apply {
        removeOnCancelPolicy=true
        setKeepAliveTime(1,TimeUnit.SECONDS)
        allowCoreThreadTimeOut(true)
    }
    internal fun pendingTimers()=watchdog.queue.size
    private class Pending(val owner:String,val id:String,val generation:String,val call:Call) {
        @Volatile var response:Response?=null
        var deadline:ScheduledFuture<*>?=null
        fun stop(){deadline?.cancel(false);call.cancel();response?.close()}
    }
    private val streams=ConcurrentHashMap<String,Pending>()
    fun invalidate(owner:String?=null,id:String?=null){
        for((handle,p) in streams){
            if((owner==null || (owner==p.owner && id==p.id)) && streams.remove(handle,p))p.stop()
        }
    }
    private val routes=mapOf("tool_search" to "tools/list","mcp_invoke" to "tools/call",
        "mcp_resources_list" to "resources/list","mcp_resource_templates_list" to "resources/templates/list",
        "mcp_resources_read" to "resources/read","mcp_prompts_list" to "prompts/list","mcp_prompts_get" to "prompts/get")
    fun command(q:JSONObject,cancelled:()->Boolean):JSONObject {
        val op=q.getString("op")
        val result=JSONObject().put("ok",true)
        if(op=="catalog"){
            val catalog=JSONObject(registry.catalog(false))
            val current=catalog.getString("owner")
            for((handle,p) in streams){
                if(p.owner!=current && streams.remove(handle,p))p.stop()
            }
            return catalog.put("ok",true)
        }
        val owner=q.getString("owner")
        val id=q.getString("service")
        val gen=q.getString("revision")
        if(op=="read" || op=="close"){
            val key=q.getString("handle")
            val pending=streams[key] ?: return result.put("done",true)
            require(pending.owner==owner && pending.id==id && pending.generation==gen)
            if(op=="close"){streams.remove(key)?.stop();return result}
            val timer=watchdog.scheduleWithFixedDelay({if(cancelled())pending.call.cancel()},50,50,TimeUnit.MILLISECONDS)
            try{
                check(!cancelled() && streams[key]===pending)
                registry.service(owner,id,gen)
                val buf=ByteArray(12288)
                val count=synchronized(pending){requireNotNull(pending.response?.body).source().read(buf)}
                registry.service(owner,id,gen)
                check(!cancelled() && streams[key]===pending)
                if(count<0){streams.remove(key)?.stop();return result.put("done",true)}
                return result.put("bytes",Base64.getEncoder().encodeToString(buf.copyOf(count)))
            }catch(e:Exception){streams.remove(key)?.stop();throw e}
            finally{timer.cancel(false)}
        }
        require(op=="open" && streams.size<16 && !cancelled())
        val service=registry.service(owner,id,gen)
        val base=service.getString("url")
        val url=q.getString("url")
        val legacy=service.getString("transport")=="sse"
        require(PublicWeb.host(base)==PublicWeb.host(url) && (base==url || legacy))
        val action=routes.getValue(q.getString("action"))
        require(q.getString("approval").matches(Regex("perm_[a-zA-Z0-9-]{8,64}")))
        val request=Request.Builder().url(url)
        val raw=q.getString("body")
        if(q.getString("method")=="POST"){
            require(raw.length in 1..65536)
            val rpc=JSONObject(raw)
            require(rpc.getString("jsonrpc")=="2.0" &&
                rpc.getString("method") in setOf("initialize","notifications/initialized",action))
            request.post(raw.toRequestBody("application/json".toMediaType()))
        } else require(legacy && q.getString("method")=="GET" && base==url && raw.isEmpty())
        val headers=q.getJSONObject("headers")
        for(key in headers.keys()){
            require(key in setOf("accept","mcp-session-id","mcp-protocol-version","content-type"))
            if(key!="content-type")request.header(key,headers.getString(key))
        }
        val auth=registry.service(owner,id,gen,true)
        if(auth.has("access")) request.header("Authorization","Bearer "+auth.getString("access"))
        val handle=UUID.randomUUID().toString()
        val p=Pending(owner,id,gen,client.newCall(request.build()))
        synchronized(streams){
            require(streams.size<16)
            p.deadline=watchdog.schedule({if(streams.remove(handle,p))p.stop()},35,TimeUnit.SECONDS)
            streams[handle]=p
        }
        val timer=watchdog.scheduleWithFixedDelay({if(cancelled())p.call.cancel()},50,50,TimeUnit.MILLISECONDS)
        try{
            check(!cancelled() && streams[handle]===p)
            registry.service(owner,id,gen)
            val response=p.call.execute()
            p.response=response
            registry.service(owner,id,gen)
            check(!cancelled() && streams[handle]===p)
            if(response.code==401 && auth.has("access")){
                registry.reject(owner,id,gen,auth.getString("access"))
                throw McpAuthorizationRequired()
            }
            val h=JSONObject()
            for(k in listOf("content-type","mcp-session-id"))response.header(k)?.let {h.put(k,it)}
            return result.put("status",response.code).put("headers",h).put("handle",handle)
        }catch(e:Exception){streams.remove(handle);p.stop();throw e}
        finally{timer.cancel(false)}
    }
}
