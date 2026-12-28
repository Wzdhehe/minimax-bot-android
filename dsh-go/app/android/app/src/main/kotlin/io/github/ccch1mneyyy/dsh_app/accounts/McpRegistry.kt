// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.accounts

import io.github.ccch1mneyyy.dsh_app.model.PublicWeb
import java.net.URI
import java.net.URLEncoder
import java.net.URLDecoder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.UUID
import org.json.JSONObject

internal class McpAuthorizationRequired:Exception()
internal class RemoteRevokeIncomplete:Exception()
internal class McpRejected(val code:String):Exception()

internal const val MCP_CALLBACK = "io.github.bunny.mobile://oauth/mcp"
private fun b64(bytes:ByteArray) = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
private fun nonce() = b64(ByteArray(32).also { SecureRandom().nextBytes(it) })
private fun version() = UUID.randomUUID().toString()
private fun endpoint(text:String):String {
    PublicWeb.host(text)
    val uri=URI(text)
    require(uri.rawQuery==null && uri.normalize()==uri && !text.contains('\\'))
    return if (uri.rawPath.isEmpty()) "$text/" else text
}

// Public-client OAuth only. The application owns all secrets, including the
// pending verifier. Changes are committed atomically in a separate vault.
internal class McpRegistry(
    private val disk:Vault, private val profile:()->String,
    private val post:(String,Map<String,String>)->JSONObject,
    private val now:()->Long=System::currentTimeMillis
) {
    private var root=disk.read() ?: JSONObject()
    private fun change(owner:String, id:String, item:JSONObject?) {
        check(owner==profile())
        val next=JSONObject(root.toString())
        val list=next.optJSONObject(owner) ?: JSONObject()
        if(item==null) list.remove(id) else list.put(id,item)
        require(list.length()<=32)
        next.put(owner,list)
        disk.write(next)
        root=next
    }
    private fun row(owner:String,id:String):JSONObject {
        check(owner==profile())
        return JSONObject(root.getJSONObject(owner).getJSONObject(id).toString())
    }
    @Synchronized fun catalog(ui:Boolean):Map<String,Any>{
        val owner=profile()
        val list=root.optJSONObject(owner) ?: JSONObject()
        val items=list.keys().asSequence().map { id->
            val s=list.getJSONObject(id)
            val result=mutableMapOf<String,Any>()
            for(k in listOf("id","url","transport","generation","enabled","plugin","revision"))
                if(s.has(k))result[k]=s.get(k)
            if(ui){
                result["requiresLogin"]=s.has("clientId")
                result["connected"]=!s.optBoolean("rejected") && s.has("access") && (s.has("refresh") || s.optLong("expires")>now()+15000)
                result["canRefresh"]=s.has("refresh")
                result["canRevoke"]=s.has("revoke")
                val pending=s.has("state") && s.optLong("until")>now()
                result["pending"]=pending
                result["state"]=when {
                    !s.getBoolean("enabled") -> "disabled"
                    !s.has("clientId") -> "configured"
                    pending -> "authorizing"
                    s.optBoolean("rejected") -> "authorization_rejected"
                    !s.has("access") -> if(s.has("state")) "authorization_expired" else "login_required"
                    s.optLong("expires")>now()+15000 -> "authorized"
                    s.has("refresh") -> "refresh_required"
                    else -> "expired"
                }
            }else if(s.has("clientId") && (s.optBoolean("rejected") || !s.has("access") || (!s.has("refresh") && s.optLong("expires")<=now()+15000)))result["enabled"]=false
            result
        }.toList()
        return mapOf("owner" to owner,"services" to items)
    }
    private fun exchange(s:JSONObject,fields:Map<String,String>){
        val result=post(s.getString("token"),fields+mapOf("client_id" to s.getString("clientId"),"resource" to s.getString("url")))
        require(result.optString("token_type","Bearer").equals("Bearer",true))
        val access=result.getString("access_token")
        require(access.matches(Regex("[!-~]{1,8192}")))
        s.remove("rejected")
        s.put("access",access)
        if(result.has("refresh_token")){
            val refresh=result.getString("refresh_token")
            require(refresh.matches(Regex("[!-~]{1,8192}")))
            s.put("refresh",refresh)
        }
        val seconds=result.optLong("expires_in",3600)
        require(seconds>0)
        s.put("expires",now()+seconds.coerceAtMost(31536000)*1000)
    }
    private fun refresh(s:JSONObject)=exchange(s,mapOf("grant_type" to "refresh_token","refresh_token" to s.getString("refresh")))
    @Synchronized fun control(args:Map<*,*>):String? {
        val owner=profile()
        val op=args["op"] as String
        if(owner!=args["owner"]){
            if(op=="rebind")throw McpRejected("owner_changed")
            check(false)
        }
        val id=args["id"] as? String
        if(id==null || !id.matches(Regex("[A-Za-z0-9_.-]{1,128}"))){
            if(op=="rebind")throw McpRejected("stale")
            throw IllegalArgumentException()
        }
        if(op=="add"){
            require(root.optJSONObject(owner)?.has(id)!=true)
            val url=endpoint(args["url"] as String)
            val transport=args["transport"] as String
            require(transport in listOf("sse","http","streamable-http"))
            val s=JSONObject().put("id",id).put("url",url).put("transport",transport)
                .put("generation",version()).put("enabled",true)
            if(args["plugin"]!=null){
                s.put("plugin",args["plugin"] as String).put("revision",args["revision"] as String)
            }
            if(args["clientId"]!=null){
                val client=args["clientId"] as String
                require(client.matches(Regex("[!-~]{1,512}")))
                s.put("clientId",client)
                for(k in listOf("authorize","token","revoke")){
                    if(k=="revoke" && args[k]==null) continue
                    s.put(k,endpoint(args[k] as String))
                }
                val scope=args["scope"] as? String ?: ""
                require(scope.matches(Regex("[ -~]{0,512}")))
                s.put("scope",scope)
            }
            change(owner,id,s)
            return null
        }
        val s=try { row(owner,id) } catch(e:Exception){
            if(op!="rebind")throw e
            throw McpRejected(if(owner!=profile())"owner_changed" else "unavailable")
        }
        if(s.getString("generation")!=args["generation"]){
            if(op=="rebind")throw McpRejected("stale")
            check(false)
        }
        val expired=s.has("access") && !s.has("refresh") && s.optLong("expires")<=now()+15000
        if(expired && op in setOf("remove","login","rebind")) {
            s.remove("access")
            s.remove("expires")
        }
        if(op=="rebind"){
            val plugin=args["plugin"] as? String
            val revision=args["revision"] as? String
            val transport=args["transport"] as? String
            if(plugin==null || !plugin.matches(Regex("[A-Za-z0-9_.-]{1,128}")) ||
                revision==null || !revision.matches(Regex("[!-~]{1,512}")) ||
                transport==null || transport !in listOf("sse","http","streamable-http"))
                throw McpRejected("declaration_invalid")
            val url=try { endpoint(args["url"] as? String ?: throw McpRejected("declaration_invalid")) }
                catch(e:McpRejected){throw e}
                catch(_:Exception){throw McpRejected("declaration_invalid")}
            if(!s.has("plugin") || !s.has("revision") || s.optString("plugin")!=plugin)
                throw McpRejected("plugin_mismatch")
            if(args["fromRevision"]!=s.getString("revision") ||
                args["fromUrl"]!=s.getString("url") ||
                args["fromTransport"]!=s.getString("transport"))
                throw McpRejected("stale")
            val oldUrl=s.getString("url")
            val oldRevoke=if(s.has("revoke"))s.getString("revoke") else null
            val oldClient=if(s.has("clientId"))s.getString("clientId") else null
            val tokens=if(url!=oldUrl) listOf("refresh","access").filter{s.has(it)}.map{s.getString(it)}.distinct() else emptyList()
            // A changed endpoint must never receive a grant issued for the old resource.
            if(url!=oldUrl)
                for(k in listOf("access","refresh","expires","state","until","verifier","rejected"))s.remove(k)
            try { change(owner,id,s.put("revision",revision).put("url",url).put("transport",transport)
                .put("enabled",true).put("generation",version())) }
            catch(e:Exception){ if(owner!=profile())throw McpRejected("owner_changed") else throw e }
            if(tokens.isNotEmpty() && oldRevoke!=null && oldClient!=null){
                var failed=false
                for(token in tokens) try {
                    post(oldRevoke,mapOf("client_id" to oldClient,"token" to token))
                } catch(_:Exception){failed=true}
                if(failed)throw RemoteRevokeIncomplete()
            }
            return null
        }
        when(op){
            "remove" -> {require(!s.has("access") || s.optBoolean("rejected"));change(owner,id,null);return null}
            "disable","enable" -> s.put("enabled",op=="enable")
            "login" -> {
                require(s.getBoolean("enabled") && (!s.has("access") || s.optBoolean("rejected")))
                val verifier=nonce()
                val state=nonce()
                val q=mapOf("client_id" to s.getString("clientId"),"response_type" to "code",
                    "redirect_uri" to MCP_CALLBACK,"scope" to s.getString("scope"),
                    "resource" to s.getString("url"),"state" to state,
                    "code_challenge_method" to "S256",
                    "code_challenge" to b64(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray())))
                change(owner,id,s.put("verifier",verifier).put("state",state).put("until",now()+300000))
                return s.getString("authorize")+"?"+q.entries.joinToString("&"){it.key+"="+URLEncoder.encode(it.value,"UTF-8")}
            }
            "refresh" -> {require(s.getBoolean("enabled"));refresh(s)}
            "revoke","forget" -> {
                val credentials=listOf("refresh","access").filter{s.has(it)}.map{s.getString(it)}.distinct()
                // Retire the local grant and every outstanding approval even if
                // the issuer is offline or this process dies during revocation.
                for(k in listOf("access","refresh","expires","state","until","verifier","rejected"))s.remove(k)
                change(owner,id,s.put("generation",version()))
                if(op=="revoke"){
                    var failed=false
                    for(token in credentials) try {
                        post(s.getString("revoke"),mapOf("client_id" to s.getString("clientId"),"token" to token))
                    } catch(_:Exception){failed=true}
                    if(failed)throw RemoteRevokeIncomplete()
                }
                return null
            }
            else -> error("unsupported")
        }
        for(k in listOf("state","until","verifier"))s.remove(k)
        change(owner,id,s.put("generation",version()))
        return null
    }
    @Synchronized fun complete(url:String){
        require(url.length<8192 && url.substringBefore('?')==MCP_CALLBACK && URI(url).rawFragment==null)
        val fields=mutableMapOf<String,String>()
        for(pair in URI(url).rawQuery.split('&')){
            val key=URLDecoder.decode(pair.substringBefore('='),"UTF-8")
            require(fields.put(key,URLDecoder.decode(pair.substringAfter('=',""),"UTF-8"))==null)
        }
        val state=fields.getValue("state")
        require(state.isNotEmpty())
        val owner=profile()
        val list=root.getJSONObject(owner)
        val id=list.keys().asSequence().single{list.getJSONObject(it).optString("state")==state}
        val s=row(owner,id)
        val valid=s.getBoolean("enabled") && s.getLong("until")>now()
        val verifier=s.getString("verifier")
        for(k in listOf("state","until","verifier"))s.remove(k)
        change(owner,id,JSONObject(s.toString()))
        // A matching denial or timeout is terminal, including after restart.
        val code=fields["code"]
        require(valid && !code.isNullOrBlank() && !fields.containsKey("error"))
        // A fresh login cannot inherit a rejected grant's refresh token.
        s.remove("refresh")
        exchange(s,mapOf("grant_type" to "authorization_code","redirect_uri" to MCP_CALLBACK,
            "code" to code,"code_verifier" to verifier))
        change(owner,id,s.put("generation",version()))
    }
    // A late 401 must not invalidate a newer login or a rotated token.
    @Synchronized fun reject(owner:String,id:String,generation:String,access:String) {
        val s=row(owner,id)
        if(s.optString("generation")==generation && s.optString("access")==access)
            change(owner,id,s.put("rejected",true).put("generation",version()))
    }
    @Synchronized fun service(owner:String,id:String,generation:String,access:Boolean=false):JSONObject {
        val s=row(owner,id)
        require(s.getString("generation")==generation && s.getBoolean("enabled"))
        if(s.optBoolean("rejected"))throw McpAuthorizationRequired()
        if(access && s.has("clientId")){
            if(!s.has("access"))throw McpAuthorizationRequired()
            if(s.getLong("expires")<=now()+15000){
                if(!s.has("refresh"))throw McpAuthorizationRequired()
                refresh(s)
                change(owner,id,s)
                if(s.getLong("expires")<=now())throw McpAuthorizationRequired()
            }
        }
        return s
    }
}
