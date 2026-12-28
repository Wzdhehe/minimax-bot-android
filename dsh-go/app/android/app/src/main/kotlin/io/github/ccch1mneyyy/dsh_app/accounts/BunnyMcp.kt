// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.accounts

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.net.Uri
import android.widget.Toast
import io.github.ccch1mneyyy.dsh_app.model.publicWebClient
import okhttp3.FormBody
import okhttp3.Request
import org.json.JSONObject

internal fun rebindError(e:Exception):String = when(e){
    is McpRejected -> e.code
    else -> "failed"
}
internal object BunnyMcp {
    private val approvals = DeviceApproval()
    private val http=publicWebClient()
    private lateinit var registry:McpRegistry
    private lateinit var exchange:McpExchange
    @Synchronized private fun init(context:Context){
        if(::registry.isInitialized)return
        val app=context.applicationContext
        registry=McpRegistry(AndroidVault(app,"bunny.mcp.v1","bunny-mcp.v1"),{AccountBroker.mcpProfile(app)},::form)
        exchange=McpExchange(registry,http)
    }
    private fun form(url:String,fields:Map<String,String>):JSONObject{
        val data=FormBody.Builder().apply{fields.forEach{(k,v)->add(k,v)}}.build()
        val req=Request.Builder().url(url).post(data).header("Accept","application/json").build()
        return http.newCall(req).execute().use { res->
            check(res.isSuccessful)
            if(fields.containsKey("token"))return@use JSONObject()
            val src=requireNotNull(res.body).source()
            require(!src.request(65537))
            JSONObject(src.readUtf8())
        }
    }
    fun settings(ctx:Context,args:Map<*,*>):Map<String,Any>{
        init(ctx)
        val op=args["op"] as String
        if(op=="deviceApprove" || op=="deviceRevoke"){
            if(op=="deviceApprove") approvals.approve(args) else approvals.revoke(args["id"] as String)
            return mapOf("ok" to true)
        }
        if(op.startsWith("calendar")) ReadCalendar.control(ctx,args)
        else if(op.startsWith("clock") || op.startsWith("location")) DeviceConnectors.control(ctx,args)
        else if(op!="list"){
            val launch=try {registry.control(args)}
            catch(_:RemoteRevokeIncomplete){
                exchange.invalidate(args["owner"] as String,args["id"] as String)
                return settings(ctx,mapOf("op" to "list"))+("revocationIncomplete" to true)
            }
            catch(e:Exception){
                if(op!="rebind")throw e
                val owner=args["owner"] as? String
                val id=args["id"] as? String
                if(owner!=null && id!=null)exchange.invalidate(owner,id)
                return settings(ctx,mapOf("op" to "list"))+("rebindError" to rebindError(e))
            }
            exchange.invalidate(args["owner"] as String,args["id"] as String)
            if(launch!=null)ctx.startActivity(Intent(Intent.ACTION_VIEW,Uri.parse(launch))
                .addCategory(Intent.CATEGORY_BROWSABLE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
        val catalog=registry.catalog(true)
        return catalog+DeviceConnectors.status(ctx,catalog["owner"] as String)+("calendar" to ReadCalendar.status(ctx,catalog["owner"] as String))
    }
    fun finishLogin(ctx:Context,url:String){init(ctx);registry.complete(url)}
    fun command(ctx:Context,body:JSONObject,cancelled:()->Boolean):JSONObject {
        init(ctx)
        return JSONObject().put("mcp",try{
            val q=body.getJSONObject("mcp")
            if(q.getString("op") in setOf("calendar","clock","alarm","location")) approvals.consume(q)
            if(q.getString("op")=="calendar") ReadCalendar.read(ctx,q,cancelled)
            else if(q.getString("op") in setOf("clock","alarm","location")) DeviceConnectors.command(ctx,q,cancelled)
            else exchange.command(q,cancelled).also { result ->
                if(q.getString("op")=="catalog"){
                    DeviceConnectors.status(ctx,result.getString("owner")).forEach { (k,v)-> result.put(k,JSONObject(v)) }
                    result.put("calendar",JSONObject(ReadCalendar.status(ctx,result.getString("owner"))))
                }
            }
        }
            catch(e:Exception){
                // Only stable codes cross the bridge. Never forward exception text.
                val code=when {
                    cancelled() -> "cancelled"
                    e is McpAuthorizationRequired -> "auth_required"
                    e is java.io.InterruptedIOException -> "timeout"
                    e is java.io.IOException -> "connection_failed"
                    e is IllegalStateException -> "service_changed"
                    else -> "service_unavailable"
                }
                JSONObject().put("ok",false).put("error",code)
            })
    }
}
class McpCallbackActivity:Activity(){
    override fun onCreate(savedInstanceState:Bundle?){
        super.onCreate(savedInstanceState)
        val url=intent.dataString
        if(intent.action!=Intent.ACTION_VIEW || url==null){finish();return}
        intent.data=null
        Thread({
            val success=try{BunnyMcp.finishLogin(applicationContext,url);true}catch(_:Exception){false}
            runOnUiThread{
                Toast.makeText(applicationContext,if(success)"MCP 已授权" else "MCP 授权未完成",Toast.LENGTH_SHORT).show()
                finish()
            }
        },"mcp-oauth").start()
    }
}
