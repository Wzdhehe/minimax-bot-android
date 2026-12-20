// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.accounts

import org.json.JSONObject
import java.util.UUID

// One encrypted AtomicFile. Always mutate a copy, including on token rotation.
internal class Profiles(private val disk:Vault,
    private val post:(String,Map<String,String>)->JSONObject, private val open:(String)->Unit,
    private val clearSubscription:()->Unit = {}) {
    private var root=disk.read()?.let {
        if(it.has("access")) JSONObject().put("active","legacy").put("rows",JSONObject()
            .put("legacy",JSONObject().put("login",it).put("name","账号 1"))) else it
    } ?: JSONObject().put("rows",JSONObject())
    private val rows get()=root.getJSONObject("rows")
    val active get()=root.optString("active")
    private var pending:DeviceSession?=null
    private var linking=false
    private var epoch=UUID.randomUUID().toString()
    private var ticket:String?=null
    private fun persist(change:(JSONObject,JSONObject)->Unit){
        val next=JSONObject(root.toString())
        change(next,next.getJSONObject("rows"))
        disk.write(if(next.getJSONObject("rows").length()==0) null else next)
        root=next
    }
    private fun invalidate(){
        epoch=UUID.randomUUID().toString()
        ticket=null
        pending?.cancel()
        pending=null
    }
    fun signedIn() = rows.optJSONObject(active)?.optJSONObject("login") != null
    private fun slot(id:String,media:Boolean=false):DeviceSession {
        val field=if(media) "media" else "login"
        return DeviceSession(object:Vault {
            override fun read()=rows.optJSONObject(id)?.optJSONObject(field)
            override fun write(record:JSONObject?){
                persist { r,list ->
                    if(!list.has(id)){
                        require(!media && record!=null)
                        // Replace only an invalid active row, and only after a successful login.
                        if(list.has(active) && !signedIn()) list.remove(active)
                        require(list.length()<8)
                        val number=r.optInt("counter",list.length())+1
                        r.put("counter",number)
                        list.put(id,JSONObject().put("name","账号 $number"))
                        r.put("active",id).put("auto",false)
                    }
                    val row=list.getJSONObject(id)
                    if(record==null) {
                        row.remove(field)
                        if(!media) row.remove("media")
                    } else {
                        if(media && !row.has(field)) row.put("linkId", UUID.randomUUID().toString())
                        row.put(field,record)
                    }
                }
                if(record==null && !media && id==active) {
                    invalidate()
                    clearSubscription()
                }
            }
        },{path,data->post(if(media) "media/$path" else path,data)},open,media=media)
    }
    fun lease()=slot(active).lease()
    fun mediaId()=if(rows.optJSONObject(active)?.has("media")==true) "mmx-"+rows.getJSONObject(active).getString("linkId") else null
    fun media(id:String):Pair<String,String>{
        require(id==mediaId())
        val token=slot(active,true).lease()
        return rows.getJSONObject(active).getJSONObject("media").getString("host") to token
    }
    private fun ids()=rows.keys().asSequence().toList().sortedBy { rows.getJSONObject(it).getString("name") }
    fun status():Map<String,Any>{
        pending?.let {
            val prompt=it.status()
            if(prompt["pending"]==true) return prompt+mapOf("linking" to linking,"epoch" to epoch)
            pending=null
        }
        return mapOf("activeName" to (rows.optJSONObject(active)?.getString("name") ?: ""),"active" to active,"epoch" to epoch,"authenticated" to signedIn(),
            "auto" to root.optBoolean("auto"),"media" to (mediaId()!=null),
            "profiles" to ids().map {id->mapOf("id" to id,"name" to rows.getJSONObject(id).getString("name"),
                "valid" to rows.getJSONObject(id).has("login"))})
    }
    fun verificationUrl(a:Map<*,*>):String {
        checkEpoch(a["epoch"] as String)
        return (pending ?: throw AccountError("STALE")).verificationUrl(a["userCode"] as String)
    }
    fun action(op:String,a:Map<*,*>):Map<String,Any>{
        if(op=="status") return status()
        checkEpoch(a["epoch"] as String)
        if(op in setOf("open","poll","cancel")) {
            val current=pending ?: throw AccountError("STALE")
            val expected=current.status()["userCode"] ?: throw AccountError("expired_token")
            if(a["userCode"]!=expected) throw AccountError("STALE")
        }
        var revoked=true
        when(op){
            "login","link" -> {
                require(pending==null)
                linking=op=="link"
                if(linking) require(rows.getJSONObject(active).has("login") && mediaId()==null)
                else require(rows.length()<8 || (rows.has(active) && !signedIn()))
                val s=slot(if(linking) active else UUID.randomUUID().toString(),linking)
                s.begin()
                pending=s
            }
            "open" -> checkNotNull(pending).browser()
            "poll" -> {
                val s=checkNotNull(pending)
                if(s.poll()["authenticated"]==true) invalidate()
            }
            "cancel" -> invalidate()
            "switch" -> {
                val id=a["id"] as String
                require(rows.has(id))
                if(!rows.getJSONObject(id).has("login")) clearSubscription()
                persist {r,_->r.put("active",id)}
                invalidate()
            }
            "auto" -> {
                require(rows.length()>1)
                persist {r,_->r.put("auto",a["enabled"]==true)}
                invalidate()
            }
            "unlink" -> {
                persist {_,list->list.getJSONObject(active).remove("media")}
                invalidate()
            }
            "logout" -> {
                val id=active
                val refresh=rows.getJSONObject(id).optJSONObject("login")?.getString("refresh")
                persist {r,list->
                    list.remove(id)
                    r.put("active",ids().firstOrNull {it!=id && list.getJSONObject(it).has("login")} ?: ids().firstOrNull {it!=id} ?: "").put("auto",false)
                }
                invalidate()
                clearSubscription()
                if(refresh!=null) revoked=runCatching { !post("revoke",mapOf("client_id" to "mcode-public",
                    "token_type_hint" to "refresh_token","token" to refresh)).has("error") }.getOrDefault(false)
            }
            else -> error("unknown")
        }
        return status()+("revoked" to revoked)
    }
    fun checkEpoch(value:String){if(value!=epoch) throw AccountError("STALE")}
    fun authorize(value:String,claim:Boolean):String {
        checkEpoch(value)
        if(claim){require(ticket==epoch); ticket=null}
        return lease()
    }
    fun checked(value:String,canClaim:Boolean){
        checkEpoch(value)
        ticket=if(canClaim) epoch else null
    }
    fun modelRoute():Route {
        val first=active
        val version=epoch
        require(rows.optJSONObject(first)?.has("login")==true)
        val candidates=if(root.optBoolean("auto") && pending==null) listOf(first)+ids().filter {it!=first && rows.getJSONObject(it).has("login")} else listOf(first)
        return Route(candidates,{id-> synchronized(this){
            checkEpoch(version)
            slot(id).lease()
        }},{id->synchronized(this){
            checkEpoch(version)
            if(id!=active){
                require(pending==null)
                persist {r,_->r.put("active",id)}
                invalidate()
            }
        }})
    }
}
internal class Route(val ids:List<String>,val token:(String)->String,val accept:(String)->Unit)
