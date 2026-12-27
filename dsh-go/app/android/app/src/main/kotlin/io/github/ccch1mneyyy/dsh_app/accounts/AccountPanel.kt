// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.accounts

import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.security.MessageDigest
import java.net.URLEncoder

internal class AccountPanel(private val read:(Request)->JSONObject) {
    private fun request(token:String,path:String,post:Boolean=false,user:String="0",group:String?=null):JSONObject{
        val platform=path.startsWith("/backend/")
        val url=HttpUrl.Builder().scheme("https").host(if(platform) "www.minimaxi.com" else "agent.minimax.cn")
            .encodedPath(path)
        val time=System.currentTimeMillis()
        if(!platform) {
            url.addQueryParameter("user_id",user).addQueryParameter("lang","zh")
                .addQueryParameter("unix",time.toString())
                .addQueryParameter("timezone_offset",(java.util.TimeZone.getDefault().getOffset(time)/1000).toString())
                .addQueryParameter("biz_id","3").addQueryParameter("app_id","3001")
                .addQueryParameter("sys_language","zh").addQueryParameter("device_id","0")
                .addQueryParameter("client","bunny").addQueryParameter("is_desktop","0")
                .addQueryParameter("device_platform","android")
        } else if(path.endsWith("usage_summary")) url.addQueryParameter("token_type","5").addQueryParameter("heatmap_days","365")
        val req=Request.Builder().url(url.build()).header("Authorization","Bearer $token").header("Accept","application/json")
        if(!platform) {
            val target=url.build()
            gatewayHeaders(target.encodedPath+"?"+target.encodedQuery,time,post).forEach { (k,v)->req.header(k,v) }
        }
        if(platform && group!=null) req.header("X-Group-Id",group)
        if(post) req.post("{}".toRequestBody("application/json".toMediaType()))
        val body=read(req.build())
        require((body.optJSONObject("base_resp")?.optInt("status_code") ?: 0)==0)
        return body.optJSONObject("data") ?: body
    }
    fun identity(token:String):Pair<String,String?> {
        val data=request(token,"/v1/api/user/info")
        val user=data.optJSONObject("userInfo") ?: data.getJSONObject("user_info")
        val raw=user.opt("realUserID") ?: user.opt("real_user_id")
        require(raw is String || raw is Long || raw is Int)
        val id=raw.toString()
        require(id.matches(Regex("[a-zA-Z0-9_-]{1,100}")) && id !in setOf("0","null","undefined","-1",token))
        val name=sequenceOf("nickname","nickName","nick_name","displayName","display_name","userName","user_name","name")
            .mapNotNull { (user.opt(it) as? String)?.trim() }
            .firstOrNull { it.length in 1..48 && it!=id && it!=token && '@' !in it &&
                !it.matches(Regex("[+0-9 ()-]{7,}")) && it.none { c->c.isISOControl() || Character.getType(c)==Character.FORMAT.toInt() } }
        return id to name
    }
    fun load(token:String, claim:Boolean):Map<String,Any> {
        val result=mutableMapOf<String,Any>()
        fun field(obj:JSONObject?,key:String,out:String){
            val value=obj?.optString(key).orEmpty()
            if(value!=token && value.matches(Regex("[0-9.,%+ -]{1,35}"))) result[out]=value
        }
        val id=runCatching { identity(token).first }.getOrNull()
        if(claim){
            val body=request(token,"/minimax-cloud/api/v1/signin/claim",true,requireNotNull(id))
            require(body.getInt("claim_result") in 1..2)
            return mapOf("claimed" to true)
        }
        if(id!=null) runCatching {
            val days=request(token,"/minimax-cloud/api/v1/signin/status",user=id).getJSONArray("days")
            require(days.length()==7)
            val week=(0..6).map { days.getJSONObject(it) }
            require(week.map { it.getInt("day_no") }.toSet()==(1..7).toSet())
            require(week.all { it.getInt("points")>=0 && it.getInt("status") in 1..4 && it.get("is_today") is Boolean })
            require(week.count {it.getInt("status")==2}<=1)
            val today=week.single {it.optBoolean("is_today")}
            val status=today.getInt("status")
            require(status in 1..4)
            result["claimable"]=status==2
            result["claimed"]=status==3
            field(today,"points","points")
        }
        val group=runCatching {
            val user=id ?: "0"
            val workspace=runCatching {
                val list=request(token,"/matrix/api/v1/user/get_user_extra_info",true,user).getJSONArray("workspaces")
                (0 until list.length()).map {list.getJSONObject(it)}.single {it.optInt("workspace_type",-1)==0}
            }.getOrElse { request(token,"/matrix/api/v1/commerce/get_membership_info",true,user) }
            field(workspace.optJSONObject("op_credit_summary"),"total_remaining_amount","credits")
            if("credits" !in result) field(workspace,"opcredit_balance","credits")
            workspace.optString("op_group_id").takeIf {it.matches(Regex("[A-Za-z0-9_-]{1,80}"))}
        }.getOrNull()
        runCatching {
            val rows=request(token,"/backend/account/token_plan/remains_percent",group=group).getJSONArray("model_remains")
            val row=(0 until rows.length()).map {rows.getJSONObject(it)}.first {it.optString("model_name")=="general"}
            field(row,"current_interval_used_percent","interval")
            field(row,"current_weekly_used_percent","weekly")
        }
        runCatching {
            val body=request(token,"/backend/account/token_plan/usage_summary",group=group)
            field(body,"total_token_consumed","tokens")
            val days=body.getJSONArray("date_model_usage")
            val last=(0 until days.length()).map {days.getJSONObject(it)}
                .filter {it.optString("date").matches(Regex("[0-9]{4}-[0-9]{2}-[0-9]{2}"))}
                .sortedByDescending {it.getString("date")}.take(7)
            val recent=linkedMapOf<String,String>()
            for(day in last) day.optLong("total_token",-1).takeIf {it>=0}?.let { recent[day.getString("date")]=it.toString() }
            result["recent"]=recent
        }
        return result
    }
}

// Public request formatting from subscription-quota/transport.ts and WebUI
// signing.ts. Only the OAuth bearer authorizes the request. No desktop identity.
internal fun gatewayHeaders(path:String,now:Long,post:Boolean):Map<String,String>{
    fun digest(text:String)=MessageDigest.getInstance("MD5").digest(text.toByteArray())
        .joinToString("") { "%02x".format(it) }
    // Fixed query names, decimal timestamps and validated ASCII identifiers.
    val encoded=URLEncoder.encode(path,"UTF-8").replace("+","%20").replace("%7E","~")
    val seconds=(now/1000).toString()
    val body=if(post) "{}" else ""
    return mapOf("yy" to digest(encoded+"_{}"+digest(now.toString())+"ooui"),
        "x-timestamp" to seconds,
        "x-signature" to digest(seconds+"I*7Cf%WZ#S&%1RlZJ&C2"+body))
}
