// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.accounts

import org.json.JSONObject
import java.util.UUID

// One encrypted AtomicFile. Always mutate a copy, including on token rotation.
internal class Profiles(private val disk:Vault,
    private val post:(String,Map<String,String>)->JSONObject, private val open:(String)->Unit,
    private val clearSubscription:()->Unit = {},
    private val clock:()->Long=System::currentTimeMillis,
    private val identify:(String)->Pair<String,String?>? = { null }) {
    private var root=disk.read()?.let {
        if(it.has("access")) JSONObject().put("active","legacy").put("rows",JSONObject()
            .put("legacy",JSONObject().put("login",it).put("name","账号 1"))) else it
    } ?: JSONObject().put("rows",JSONObject())
    private val rows get()=root.getJSONObject("rows")
    val active get()=root.optString("active")
    // Network work uses a detached vault. Only a matching attempt can publish it.
    private class Buffer(var record:JSONObject?=null):Vault {
        override fun read()=record
        override fun write(record:JSONObject?){ this.record=record }
    }
    private class Grant(val owner:String,val media:Boolean,val target:String,
                        val buffer:Buffer,val session:DeviceSession) {
        var code:String?=null
        var polling=false
    }
    private var pending:Grant?=null
        get() {
            val g=field ?: return null
            // An abandoned page must not block routing indefinitely. Only inspect idle prompts.
            if(g.code!=null && !g.polling && g.session.status()["pending"]!=true) field=null
            return field
        }
    private val refreshLocks=Array(16){Any()}
    private val retried=mutableMapOf<String,Long>()
    private var epoch=UUID.randomUUID().toString()
    private var ticket:String?=null
    private fun persist(change:(JSONObject,JSONObject)->Unit){
        val next=JSONObject(root.toString())
        change(next,next.getJSONObject("rows"))
        disk.write(if(next.getJSONObject("rows").length()==0) null else next)
        root=next
    }
    companion object {
        // Optional host hook. Must only invalidate tickets and enqueue disposal.
        @Volatile var onProfileInvalidated:(()->Unit)?=null
    }
    private fun invalidate(){
        onProfileInvalidated?.invoke()
        epoch=UUID.randomUUID().toString()
        ticket=null
        pending=null
    }
    @Synchronized fun signedIn() = rows.optJSONObject(active)?.optJSONObject("login") != null
    private fun JSONObject.subject()=optString("subject").takeIf { it.isNotBlank() }
    private fun JSONObject.label()=optString("remark").ifBlank { optString("nickname").ifBlank { getString("name") } }
    private fun JSONObject.bind(info:Pair<String,String?>){
        put("subject",info.first)
        if(info.second!=null) put("nickname",info.second)
    }
    // Resolve one legacy record at a time. Never hold the routing lock across this request.
    fun resolve(version:String,id:String,force:Boolean=false){
        synchronized(this){
            checkEpoch(version)
            val row=rows.optJSONObject(id) ?: return
            val now=System.nanoTime()
            if(pending!=null || !row.has("login") || (!force && (row.subject()!=null ||
                    retried[id]?.let { now-it < 600_000_000_000L }==true))) return
            retried[id]=now
        }
        val access=credential(version,id,false).getString("access")
        val info=runCatching { identify(access) }.getOrNull() ?: return
        synchronized(this){
            checkEpoch(version)
            val row=rows.optJSONObject(id) ?: return
            if(row.optJSONObject("login")?.optString("access")!=access || pending!=null) return
            if(row.subject()!=null && row.subject()!=info.first) throw AccountError("STALE")
            persist { _,list->list.getJSONObject(id).bind(info) }
        }
    }
    private fun session(buffer:Buffer,media:Boolean)=DeviceSession(buffer,
        { path,data->post(if(media) "media/$path" else path,data) },open,clock,media)

    // Serialize refresh per slot. Never hold the profile monitor during HTTP.
    private fun credential(version:String,id:String,media:Boolean):JSONObject {
        val field=if(media) "media" else "login"
        return synchronized(refreshLocks[(id+field).hashCode() and 15]){
            val original=synchronized(this){
                checkEpoch(version)
                rows.optJSONObject(id)?.optJSONObject(field)?.toString() ?: throw AccountError("LOGIN_REQUIRED")
            }
            val buffer=Buffer(JSONObject(original))
            val result=runCatching { session(buffer,media).lease() }
            synchronized(this){
                // Preserve rotated refresh tokens even after switching away. Never deliver to a stale caller.
                if(rows.optJSONObject(id)?.optJSONObject(field)?.toString()!=original) throw AccountError("STALE")
                val updated=buffer.record
                if(updated?.toString()!=original) {
                    persist { _,list->
                        val row=list.getJSONObject(id)
                        row.put(field,updated)
                        if(updated==null && !media) row.remove("media")
                    }
                    if(updated==null && !media && id==active) {
                        invalidate()
                        clearSubscription()
                    }
                }
                result.getOrThrow()
                checkEpoch(version)
                checkNotNull(updated)
            }
        }
    }
    fun lease():String=authorize(synchronized(this){epoch},false)
    @Synchronized fun mediaId()=if(rows.optJSONObject(active)?.has("media")==true) "mmx-"+rows.getJSONObject(active).getString("linkId") else null
    fun media(id:String):Pair<String,String>{
        val (version,target)=synchronized(this){require(id==mediaId());epoch to active}
        val token=credential(version,target,true)
        return token.getString("host") to token.getString("access")
    }
    private fun ids()=rows.keys().asSequence().toList().sortedBy { rows.getJSONObject(it).getString("name") }
    private fun uniqueIds()=(listOf(active)+ids()).distinct().filter { rows.optJSONObject(it)?.has("login")==true }
        .distinctBy { rows.getJSONObject(it).subject()?.let { key->"user:$key" } ?: "local:$it" }
    @Synchronized fun status():Map<String,Any>{
        val unique=uniqueIds()
        return mapOf("activeName" to (rows.optJSONObject(active)?.label() ?: ""),"active" to active,"epoch" to epoch,"authenticated" to signedIn(),
            "auto" to (unique.size>1 && root.optBoolean("auto")),"canAuto" to (unique.size>1),"media" to (mediaId()!=null),
            "profiles" to ids().map {id->mapOf("id" to id,"name" to rows.getJSONObject(id).label(),
                "localName" to rows.getJSONObject(id).getString("name"),
                "remark" to rows.getJSONObject(id).optString("remark"),
                "duplicate" to (rows.getJSONObject(id).has("login") && id !in unique),
                "unresolved" to (rows.getJSONObject(id).subject()==null),
                "valid" to rows.getJSONObject(id).has("login"))})
    }
    private fun grant(a:Map<*,*>):Grant {
        checkEpoch(a["epoch"] as String)
        val g=pending ?: throw AccountError("expired_token")
        if(a["owner"]!=g.owner || (g.code!=null && a["userCode"]!=null &&
            a["userCode"]!=g.code)) throw AccountError("STALE")
        return g
    }
    @Synchronized fun verificationUrl(a:Map<*,*>)=grant(a).session.verificationUrl(a["userCode"] as String)
    private fun login(op:String,a:Map<*,*>):Map<String,Any>{
        val begin=op!="poll"
        val g=synchronized(this){
            checkEpoch(a["epoch"] as String)
            if(begin){
                val media=op=="link"
                if(media) require(signedIn() && mediaId()==null)
                val owner=(a["owner"] as? String ?: UUID.randomUUID().toString()).also { require(it.length in 1..100) }
                if(pending?.owner==owner) throw AccountError("STALE")
                val buffer=Buffer()
                Grant(owner,media,active,buffer,session(buffer,media)).also { pending=it }
            } else grant(a).also {
                require(it.code!=null && !it.polling && a["userCode"]!=null)
                it.polling=true
            }
        }
        try {
            val res=if(begin) g.session.begin() else g.session.poll()
            val record=g.buffer.record
            val info=if(record!=null && !g.media) runCatching { identify(record.getString("access")) }.getOrNull() else null
            return synchronized(this){
                if(pending!==g || active!=g.target) throw AccountError("STALE")
                if(res["pending"]==true){
                    g.code=res["userCode"] as String
                    g.polling=false
                    return@synchronized res+mapOf("linking" to g.media,"epoch" to epoch,"owner" to g.owner)
                }
                require(record!=null && res["authenticated"]==true)
                persist { r,list->
                    if(g.media){
                        require(signedIn() && mediaId()==null)
                        list.getJSONObject(active).put("media",record).put("linkId",UUID.randomUUID().toString())
                    } else {
                        val existing=info?.let { identity->
                            (listOf(active)+ids()).firstOrNull { list.optJSONObject(it)?.subject()==identity.first }
                        }
                        val id=existing ?: UUID.randomUUID().toString()
                        if(existing==null){
                            if(list.length()>=8) throw AccountError("ACCOUNT_LIMIT")
                            val number=r.optInt("counter",list.length())+1
                            r.put("counter",number).put("auto",false)
                            list.put(id,JSONObject().put("name","账号 $number"))
                        }
                        val row=list.getJSONObject(id).put("login",record)
                        if(info!=null) row.bind(info)
                        r.put("active",id)
                    }
                }
                invalidate()
                status()
            }
        } catch(e:Exception){
            synchronized(this){ if(pending===g) pending=null }
            throw e
        }
    }
    fun action(op:String,a:Map<*,*>):Map<String,Any>{
        if(op=="status") return status()
        if(op in setOf("login","link","poll")) return login(op,a)
        var revoke:String?=null
        val state=synchronized(this){
            checkEpoch(a["epoch"] as String)
            when(op){
            "open" -> {
                val g=grant(a)
                g.session.verificationUrl(a["userCode"] as String)
                g.session.browser()
                return g.session.status()+mapOf("linking" to g.media,"epoch" to epoch,"owner" to g.owner)
            }
            "cancel" -> { grant(a); pending=null }
            "remark" -> {
                val id=a["id"] as String
                val text=(a["remark"] as String).trim()
                require(text.length<=48 && text.none { it.isISOControl() || Character.getType(it)==Character.FORMAT.toInt() })
                persist { _,list->list.getJSONObject(id).put("remark",text) }
            }
            "switch" -> {
                val id=a["id"] as String
                require(rows.has(id))
                if(!rows.getJSONObject(id).has("login")) clearSubscription()
                persist {r,_->r.put("active",id)}
                invalidate()
            }
            "auto" -> {
                require(uniqueIds().size>1)
                persist {r,_->r.put("auto",a["enabled"]==true)}
                invalidate()
            }
            "unlink" -> {
                persist {_,list->list.getJSONObject(active).remove("media")}
                invalidate()
            }
            "logout" -> {
                val id=active
                revoke=rows.getJSONObject(id).optJSONObject("login")?.getString("refresh")
                persist {r,list->
                    list.remove(id)
                    r.put("active",ids().firstOrNull {it!=id && list.getJSONObject(it).has("login")} ?: ids().firstOrNull {it!=id} ?: "").put("auto",false)
                }
                invalidate()
                clearSubscription()
                retried.remove(id)
            }
            else -> error("unknown")
        }
            status()
        }
        val revoked=revoke?.let { refresh->runCatching { !post("revoke",mapOf("client_id" to "mcode-public",
            "token_type_hint" to "refresh_token","token" to refresh)).has("error") }.getOrDefault(false) } ?: true
        return (if(revoke!=null) status() else state)+("revoked" to revoked)
    }
    fun checkEpoch(value:String){if(value!=epoch) throw AccountError("STALE")}
    fun authorize(value:String,claim:Boolean):String {
        val id=synchronized(this){
            checkEpoch(value)
            if(claim){require(ticket==epoch); ticket=null}
            active
        }
        return credential(value,id,false).getString("access")
    }
    @Synchronized fun version()=epoch
    fun checked(value:String,canClaim:Boolean){
        checkEpoch(value)
        ticket=if(canClaim) epoch else null
    }
    @Synchronized fun modelRoute():Route {
        val first=active
        val version=epoch
        require(rows.optJSONObject(first)?.has("login")==true)
        val candidates=if(root.optBoolean("auto") && pending==null) uniqueIds() else listOf(first)
        return Route(candidates,{id-> synchronized(this){ require(id in candidates && id in uniqueIds()) }
            val access=credential(version,id,false).getString("access")
            synchronized(this){ checkEpoch(version); require(id in uniqueIds()); access } },{id->synchronized(this){
            checkEpoch(version)
            require(id in candidates && id in uniqueIds())
            if(id!=active){
                require(pending==null)
                persist {r,_->r.put("active",id)}
                invalidate()
            }
        }})
    }
}
internal class Route(val ids:List<String>,val token:(String)->String,val accept:(String)->Unit)
