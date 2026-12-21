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

internal object BunnyMcp {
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
        if(args["op"]!="list"){
            val launch=registry.control(args)
            exchange.invalidate(args["owner"] as String,args["id"] as String)
            if(launch!=null)ctx.startActivity(Intent(Intent.ACTION_VIEW,Uri.parse(launch))
                .addCategory(Intent.CATEGORY_BROWSABLE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
        return registry.catalog(true)
    }
    fun finishLogin(ctx:Context,url:String){init(ctx);registry.complete(url)}
    fun command(ctx:Context,body:JSONObject,cancelled:()->Boolean):JSONObject {
        init(ctx)
        return JSONObject().put("mcp",try{exchange.command(body.getJSONObject("mcp"),cancelled)}
            catch(_:Exception){JSONObject().put("ok",false)})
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
