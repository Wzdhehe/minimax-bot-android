// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.accounts

import java.net.URI
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import org.json.JSONObject

internal interface Vault {
    fun read(): JSONObject?
    fun write(record: JSONObject?)
}

internal class AccountError(val code: String) : Exception(code)

// Main owns PKCE, both codes and token rotation. Only the user code reaches the view.
internal class DeviceSession(
    private val vault: Vault,
    private val post: (String, Map<String,String>) -> JSONObject,
    private val open: (String) -> Unit,
    private val now: () -> Long = System::currentTimeMillis,
    private val media:Boolean=false
) {
    private val client = if(media) "659cf4c1-615c-45f6-a5f6-4bf15eb476e5" else "mcode-public"
    private val common = if(media) mapOf("client_id" to client) else mapOf("client_id" to "mcode-public", "scope" to "agent.default", "audience" to "agent-backend")
    private class Attempt(val verifier:String, val user:String, val url:String, val code:Pair<String,String>,
                          val deadline:Long, var interval:Long, var next:Long)
    private var attempt:Attempt? = null
    private val enc = Base64.getUrlEncoder().withoutPadding()
    private fun text(o:JSONObject, k:String) = (o.opt(k) as? String)?.takeIf { it.isNotBlank() && it.length <= 16384 }
    private fun expiry(o:JSONObject): Long {
        val duration = o.optLong("expires_in",0)
        if (duration > 0) return now() + duration.coerceAtMost(31536000L)*1000
        val t = o.optLong("expired_in",0)
        return if(t >= 1000000000000L) t else now()+t.coerceIn(0,86400)*1000
    }
    private fun fail(code:String): Nothing {
        throw AccountError(if(code in setOf("access_denied","invalid_client","unauthorized_client","invalid_grant",
            "expired_token","invalid_scope","unsupported_grant_type")) code else "authorization_failed")
    }

    @Synchronized fun begin():Map<String,Any> {
        attempt?.takeIf { it.deadline > now() }?.let { return prompt(it) }
        check(vault.read()==null)
        val verifier=enc.encodeToString(ByteArray(32).also { SecureRandom().nextBytes(it) })
        val challenge=enc.encodeToString(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray()))
        val state=enc.encodeToString(ByteArray(16).also { SecureRandom().nextBytes(it) })
        val params=if(media) common+mapOf("state" to state,"scope" to "openid profile coding_plan") else common
        val res=post("device/code",params + mapOf("code_challenge" to challenge,"code_challenge_method" to "S256"))
        text(res,"error")?.let { fail(it) }
        if(media) require(res.optString("state")==state && !res.has("device_code"))
        val user=text(res,"user_code") ?: fail("")
        val url=text(res,"verification_uri_complete") ?: text(res,"verification_uri") ?: text(res,"verification_url") ?: fail("")
        val uri=URI(url)
        require(uri.scheme=="https" && uri.host in (if(media) setOf("account.minimaxi.com","www.minimaxi.com","platform.minimaxi.com","account.minimax.cn") else setOf("account.minimax.cn","agent.minimax.cn","www.minimax.cn","www.minimaxi.com")) &&
            uri.port in setOf(-1,443) && uri.rawUserInfo==null && user.length<=128)
        val device=text(res,"device_code")
        val deadline=expiry(res)
        require(deadline>now() && (device!=null || res.has("expired_in")))
        val interval=(if(device==null) res.optLong("interval",5000) else res.optLong("interval",5)*1000).coerceIn(1000,120000)
        val active=Attempt(verifier,user,url,if(device!=null) "device_code" to device else "user_code" to user,
            deadline,interval,now()+interval)
        attempt=active
        return prompt(active)
    }
    private fun prompt(a:Attempt)=mapOf<String,Any>("pending" to true,"userCode" to a.user)
    // Only encode the official browser destination for the current user code.
    @Synchronized fun verificationUrl(userCode:String):String {
        val current=attempt ?: throw AccountError("STALE")
        if(now()>=current.deadline) throw AccountError("expired_token")
        if(current.user!=userCode) throw AccountError("STALE")
        val url=current.url
        val decoded=java.net.URLDecoder.decode(url,"UTF-8")
        require(url.length<=1024 && url.all { it.code in 33..126 })
        require(current.code.first!="device_code" || !decoded.contains(current.code.second))
        require(!decoded.contains(current.verifier))
        require(!Regex("(?i)(device_code|access_token|refresh_token|code_verifier)=").containsMatchIn(decoded))
        return url
    }
    @Synchronized fun browser() { val a=checkNotNull(attempt);check(now()<a.deadline);open(a.url) }
    @Synchronized fun cancel(){ attempt=null }

    private fun save(body:JSONObject, previous:String?=null) {
        val access=text(body,"access_token") ?: fail("")
        val refresh=text(body,"refresh_token") ?: previous ?: if(media) "" else fail("")
        if(media){
            require(body.optString("status")=="success" && body.optLong("expired_in")>now())
            val host=body.optString("resource_url").trimEnd('/').ifBlank { vault.read()?.optString("host") ?: "https://api.minimax.cn" }
            require(host in setOf("https://api.minimax.cn","https://api.minimaxi.com"))
            vault.write(JSONObject().put("access",access).put("refresh",refresh).put("expires",body.getLong("expired_in")).put("host",host))
            return
        }
        val claims=runCatching { JSONObject(String(Base64.getUrlDecoder().decode(access.split('.')[1]), Charsets.UTF_8)) }.getOrNull()
        val scopes=body.opt("scope") ?: claims?.opt("scope") ?: claims?.opt("scp")
        val allowed=when(scopes){
            is String -> "agent.default" in scopes.split(" ")
            is org.json.JSONArray -> (0 until scopes.length()).any { scopes.optString(it)=="agent.default" }
            else -> false
        }
        if(!allowed || !body.optString("token_type").equals("bearer",true) || body.optLong("expires_in",0)<=0) fail("")
        vault.write(JSONObject().put("access",access).put("refresh",refresh).put("expires",expiry(body)))
    }

    // Poll at most one network request per UI tick. A cancelled attempt cannot commit.
    fun poll():Map<String,Any> {
        val a=synchronized(this) {
            val current=attempt ?: return status()
            if(now()>=current.deadline){attempt=null;fail("expired_token")}
            if(now()<current.next) return prompt(current)
            current.next=Long.MAX_VALUE
            current
        }
        val body=try {
            post("token",mapOf("client_id" to client,"grant_type" to "urn:ietf:params:oauth:grant-type:device_code",
                a.code,"code_verifier" to a.verifier))
        } catch(e:Exception){ synchronized(this){if(attempt===a) a.next=now()+a.interval}; throw e }
        synchronized(this) {
            if(attempt!==a) throw AccountError("cancelled")
            if(now()>=a.deadline){attempt=null;fail("expired_token")}
            val error=text(body,"error") ?: when(text(body,"status")) {
                "pending" -> "authorization_pending"
                "slow_down" -> "slow_down"
                "denied","access_denied" -> "access_denied"
                "expired","expired_token" -> "expired_token"
                else -> null
            }
            if(error=="authorization_pending" || error=="slow_down"){
                if(error=="slow_down") a.interval+=5000
                a.next=now()+a.interval
                return prompt(a)
            }
            attempt=null
            if(error!=null) fail(error)
            save(body)
            return mapOf("authenticated" to true)
        }
    }
    @Synchronized fun lease():String {
        val record=vault.read() ?: throw AccountError("LOGIN_REQUIRED")
        if(record.getLong("expires")>now()+30000) return record.getString("access")
        val refresh=record.getString("refresh")
        if(refresh.isBlank()) { vault.write(null); fail("expired_token") }
        val response=post("token",common+mapOf("grant_type" to "refresh_token","refresh_token" to refresh))
        text(response,"error")?.let {
            if(it=="invalid_grant") vault.write(null)
            fail(it)
        }
        save(response,refresh)
        return checkNotNull(vault.read()).getString("access")
    }
    @Synchronized fun status():Map<String,Any> {
        attempt?.let { if(now()<it.deadline) return prompt(it); attempt=null }
        val signed=vault.read()!=null
        if(signed) lease()
        return mapOf("authenticated" to signed,"mobile" to true)
    }
    @Synchronized fun logout():Boolean {
        attempt=null
        val token=runCatching { vault.read()?.getString("refresh") }.getOrNull()
        vault.write(null)
        if(token==null) return true
        return runCatching { !post("revoke",mapOf("client_id" to "mcode-public","token_type_hint" to "refresh_token","token" to token)).has("error") }.getOrDefault(false)
    }
}
