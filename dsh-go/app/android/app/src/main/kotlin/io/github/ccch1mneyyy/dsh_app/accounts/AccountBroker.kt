// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.accounts

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.security.KeyStore
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import okhttp3.*
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject

internal class AndroidVault(ctx:Context, private val alias:String="bunny.mcode.cn.v1", fileName:String="bunny-subscription.cn"):Vault {
    private val file=AtomicFile(File(ctx.noBackupFilesDir,fileName))
    private fun cipher(write:Boolean, iv:ByteArray?=null):Cipher {
        val store=KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val key=store.getKey(alias,null) as? SecretKey ?: run {
            check(write)
            KeyGenerator.getInstance("AES","AndroidKeyStore").apply {
                init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes("GCM").setEncryptionPaddings("NoPadding").setKeySize(256).build())
            }.generateKey()
        }
        return Cipher.getInstance("AES/GCM/NoPadding").apply {
            if(write) init(Cipher.ENCRYPT_MODE,key) else init(Cipher.DECRYPT_MODE,key,GCMParameterSpec(128,iv))
            updateAAD(alias.toByteArray())
        }
    }
    override fun read():JSONObject? {
        val bytes=try {file.readFully()} catch(_:java.io.FileNotFoundException){return null}
        require(bytes.size in 29..524288)
        return JSONObject(String(cipher(false,bytes.copyOf(12)).doFinal(bytes,12,bytes.size-12),Charsets.UTF_8))
    }
    override fun write(record:JSONObject?) {
        if(record==null) {
            file.delete()
            KeyStore.getInstance("AndroidKeyStore").apply {load(null);deleteEntry(alias)}
            return
        }
        val c=cipher(true)
        val bytes=c.iv+c.doFinal(record.toString().toByteArray())
        require(c.iv.size==12 && bytes.size<=524288)
        val stream=file.startWrite()
        try {stream.write(bytes);file.finishWrite(stream)}
        catch(e:Exception){file.failWrite(stream);throw e}
    }
}

internal fun Profiles.pluginBinding(): String = synchronized(this) {
    val owner = if (signedIn()) "profile-" + active else "local"
    owner + "|" + version()
}

// Mirrors owner-store.mjs. The ticket only checks freshness. Authorization
// still uses Profiles.authorize and the final epoch check after the download.
internal fun Profiles.pluginDownloadEpoch(ticket: Any?): String = synchronized(this) {
    val epoch = version()
    val owner = pluginBinding().substringBefore('|')
    val input = org.json.JSONArray().put("session-v12").put(owner).put(epoch).toString()
    val expected = java.security.MessageDigest.getInstance("SHA-256")
        .digest(input.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
    if (ticket != expected) throw AccountError("STALE")
    epoch
}

internal object AccountBroker {
    private val http=OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
        .retryOnConnectionFailure(false).callTimeout(20,TimeUnit.SECONDS).build()
    private const val api="https://agent.minimax.cn/minimax-cloud/api/v1"
    private val infoHttp=http.newBuilder().callTimeout(3,TimeUnit.SECONDS).build()
    private var session:Profiles?=null
    private fun fetch(req:Request, max:Long=2097152, oauth:Boolean=false,client:OkHttpClient=http):ByteArray =
        client.newCall(req).execute().use { response ->
            if(!response.isSuccessful && !(oauth && response.code in listOf(400,401,403))) {
                throw AccountError(if(response.code==401) "LOGIN_REQUIRED" else "request_failed")
            }
            val source=checkNotNull(response.body).source()
            require(!source.request(max+1))
            val bytes=source.readByteArray()
            if(!response.isSuccessful) require(JSONObject(String(bytes,Charsets.UTF_8)).has("error"))
            bytes
        }
    private fun form(path:String,values:Map<String,String>):JSONObject {
        val body=FormBody.Builder().apply {values.forEach { (k,v)->add(k,v) }}.build()
        val base=if(path.startsWith("media/")) "account.minimaxi.com" else "account.minimax.cn"
        val bytes=fetch(Request.Builder().url("https://$base/oauth2/"+path.removePrefix("media/")).post(body).build(),524288,true)
        return if(bytes.isEmpty() && path=="revoke") JSONObject() else JSONObject(String(bytes,Charsets.UTF_8))
    }
    @Synchronized private fun account(ctx:Context):Profiles =
        session ?: Profiles(AndroidVault(ctx.applicationContext),::form,{url->
            ctx.applicationContext.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        },{ disableSubscription(ctx.applicationContext) }, identify=AccountPanel { req->JSONObject(String(fetch(req,client=infoHttp),Charsets.UTF_8)) }::identity).also {session=it}

    // Installed by the application host. The standalone broker has no runtime or MMX cache.
    @Volatile internal var onSubscriptionDisabled: ((Context) -> Unit)? = null

    private fun disableSubscription(context:Context) {
        val prefs=context.getSharedPreferences("minimax_bot_provider",Context.MODE_PRIVATE)
        val update=prefs.edit().putBoolean("subscription_enabled",false)
        if(!prefs.contains("subscription_choice"))
            update.putBoolean("subscription_choice",prefs.getBoolean("subscription_enabled",false))
        if(prefs.getString("default_provider_v2",null)=="bunny-subscription")
            update.remove("default_provider_v2").remove("default_model_v2")
        check(update.commit())
        // Do not acquire runtime or model locks while holding the profile lock.
        android.os.Handler(context.mainLooper).post {
            onSubscriptionDisabled?.invoke(context)
        }
    }

    // Read both values under the same lock as switch/logout. No token, account
    // label, network request or model selection is needed to read the binding.
    fun pluginBinding(ctx:Context):String = account(ctx).pluginBinding()

    fun mcpProfile(ctx:Context)=account(ctx).let { s-> synchronized(s){ if(s.signedIn()) "profile-"+s.active else "local" } }
    fun signedIn(ctx:Context)=account(ctx).let {s->synchronized(s){s.signedIn()}}
    private fun json(req:Request):JSONObject {
        val obj=JSONObject(String(fetch(req),Charsets.UTF_8))
        require((obj.optJSONObject("base_resp")?.optInt("status_code") ?: 0)==0)
        return obj
    }
    private fun segment(a:Map<*,*>,key:String)= (a[key] as String).also {
        require(it.matches(Regex("[a-zA-Z0-9][a-zA-Z0-9_.+-]{0,99}")))
    }
    fun route(ctx:Context)=account(ctx).let {s-> synchronized(s){s.modelRoute()} }
    fun mediaId(ctx:Context)=account(ctx).let {s-> synchronized(s){s.mediaId()} }
    fun media(ctx:Context,id:String)=account(ctx).media(id)
    private fun verificationImage(url:String):ByteArray {
        val matrix=com.google.zxing.qrcode.QRCodeWriter().encode(
            url,com.google.zxing.BarcodeFormat.QR_CODE,0,0)
        val width=matrix.width
        val pixels=IntArray(width*width) { if(matrix[it%width,it/width]) -0x1000000 else -1 }
        val image=android.graphics.Bitmap.createBitmap(pixels,width,width,android.graphics.Bitmap.Config.ARGB_8888)
        return try {
            val out=java.io.ByteArrayOutputStream()
            check(image.compress(android.graphics.Bitmap.CompressFormat.PNG,100,out))
            out.toByteArray()
        } finally { image.recycle() }
    }
    fun handle(ctx:Context,op:String,a:Map<*,*>):Any {
        val s=account(ctx)
        val prefs=ctx.getSharedPreferences("minimax_bot_provider",Context.MODE_PRIVATE)
        return when(op){
            "status","login","link","unlink","open","poll","cancel","logout","auto","switch","remark" ->
                run{
                    val state=s.action(op,a)
                    synchronized(s) {
                        if(!s.signedIn() && prefs.getBoolean("subscription_enabled",false))
                            disableSubscription(ctx.applicationContext)
                        if(op=="poll" && state["authenticated"]==true && state["epoch"]==s.version() &&
                            prefs.getBoolean("subscription_choice",false) && !prefs.getBoolean("subscription_enabled",false)) {
                            check(prefs.edit().putBoolean("subscription_enabled",true).commit())
                            android.os.Handler(ctx.mainLooper).post { onSubscriptionDisabled?.invoke(ctx.applicationContext) }
                        }
                        state+("models" to (prefs.getBoolean("subscription_enabled",false) && prefs.getBoolean("subscription_choice",true)))
                    }
                }
            "identify" -> {
                s.resolve(a["epoch"] as String,a["id"] as String,a["force"]==true)
                synchronized(s){s.status()+("models" to (prefs.getBoolean("subscription_enabled",false) && prefs.getBoolean("subscription_choice",true)))}
            }
            "models" -> {
                if(a["enabled"]==true) s.authorize(a["epoch"] as String,false)
                synchronized(s) {
                s.checkEpoch(a["epoch"] as String)

                // Hiding a picker row must not revoke an in-flight turn. Sign-out,
                // unlink and account switches still invalidate native authorization.
                val visible = a["enabled"] as Boolean
                val editor = prefs.edit().putBoolean("subscription_choice",visible)
                if (visible) editor.putBoolean("subscription_enabled",true)
                check(editor.commit())
                s.status()+("models" to (prefs.getBoolean("subscription_enabled",false) && prefs.getBoolean("subscription_choice",true)))
            }
            }
            "usage","claim" -> {
                val epoch=a["epoch"] as String
                val token=s.authorize(epoch,op=="claim")
                val result=AccountPanel(::json).load(token,op=="claim")
                synchronized(s){s.checked(epoch,result["claimable"]==true)}
                result
            }
            "catalog" -> {
                val cursor=(a["cursor"] as? String).orEmpty()
                require(cursor.length<=2048)
                val url=HttpUrl.Builder().scheme("https").host("agent.minimax.cn")
                    .addPathSegments("minimax-cloud/api/v1/marketplace/plugins")
                    .addQueryParameter("source","1").addQueryParameter("limit","50").addQueryParameter("skill_limit","1")
                if(cursor.isNotEmpty()) url.addQueryParameter("cursor",cursor)
                json(Request.Builder().url(url.build()).build()).toString()
            }
            "detail" -> json(Request.Builder().url("$api/marketplace/plugins/${segment(a,"name")}?source=1").build()).toString()
            "download" -> {
                val epoch=s.pluginDownloadEpoch(a["pluginSession"])
                val name=segment(a,"name")
                val version=segment(a,"version")
                val auth=json(Request.Builder().url("$api/plugins/$name/versions/$version/download-authorization")
                    .header("Authorization","Bearer "+s.authorize(epoch,false)).post(ByteArray(0).toRequestBody()).build()).getJSONObject("authorization")
                val ref=auth.getJSONObject("package")
                require(ref.getString("name")==name && ref.getString("version")==version)
                val expires=auth.getLong("expires_at_ms")
                require(expires>System.currentTimeMillis())
                val request=Request.Builder().url(auth.getString("download_url")).build()
                val u=request.url
                require(u.isHttps && u.port==443 && u.username.isEmpty() && u.password.isEmpty() &&
                    u.host in setOf("cdn.hailuoai.com","agent.minimax.cn","cdn.minimax.cn"))
                // A fresh request carries no account header to object storage.
                val data=fetch(request,8388608)
                require(expires>System.currentTimeMillis())
                synchronized(s){s.checkEpoch(epoch)}
                mapOf("bytes" to data,"expires" to expires,"sha" to ref.getString("archive_sha256"),
                    "digest" to ref.getString("content_digest"))
            }
            "verificationImage" -> synchronized(s){ verificationImage(s.verificationUrl(a)) }
            else -> throw AccountError("unsupported")
        }
    }
}
