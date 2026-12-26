// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.accounts

import android.Manifest
import android.app.Activity
import android.content.ContentUris
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.provider.CalendarContract.Instances
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.temporal.ChronoUnit
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

// Permission and connector consent are separate. A system grant alone exposes no tool.
class CalendarPermissionActivity: Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        if (state == null) requestPermissions(arrayOf(Manifest.permission.READ_CALENDAR), 71)
    }
    override fun onRequestPermissionsResult(code:Int, names:Array<out String>, grants:IntArray) {
        super.onRequestPermissionsResult(code,names,grants)
        finish()
    }
}

internal class CalendarWindow(start:String, end:String, val zone:ZoneId) {
    private val from=LocalDate.parse(start)
    private val to=LocalDate.parse(end)
    init {
        require(from.year in 1900..2200 && ChronoUnit.DAYS.between(from,to) in 1L..7L)
    }
    private fun bounds(z:ZoneId)=from.atStartOfDay(z).toInstant().toEpochMilli() to
        to.atStartOfDay(z).toInstant().toEpochMilli()
    private val local=bounds(zone)
    private val utc=bounds(ZoneOffset.UTC)
    val begin=minOf(local.first,utc.first)
    val finish=maxOf(local.second,utc.second)
    fun item(a:Long,b:Long,allDay:Boolean,title:String?):JSONObject? {
        val (low,high)=if(allDay) utc else local
        if(a>=high || b<a || (if(a==b) a<low else b<=low))return null
        fun render(time:Long):String {
            val instant=Instant.ofEpochMilli(time)
            return if(allDay)instant.atZone(ZoneOffset.UTC).toLocalDate().toString()
                else instant.atZone(zone).toOffsetDateTime().toString()
        }
        return JSONObject().put("title",title.orEmpty().take(120).trimEnd { it.isHighSurrogate() })
            .put("start",render(a)).put("end",render(b)).put("allDay",allDay)
    }
}

internal object ReadCalendar {
    private fun prefs(ctx:Context)=ctx.getSharedPreferences("bunny_calendar_v1",Context.MODE_PRIVATE)
    private fun granted(ctx:Context)=ctx.checkSelfPermission(Manifest.permission.READ_CALENDAR)==PackageManager.PERMISSION_GRANTED
    @Synchronized fun status(ctx:Context,owner:String):Map<String,Any>{
        val allowed=granted(ctx)
        val store=prefs(ctx)
        if(!allowed && store.contains(owner))check(store.edit().remove(owner).commit())
        return mapOf("granted" to allowed,"generation" to store.getString(owner,"").orEmpty(),
            "zone" to ZoneId.systemDefault().id,"today" to LocalDate.now().toString())
    }
    @Synchronized fun control(ctx:Context,args:Map<*,*>){
        val owner=AccountBroker.mcpProfile(ctx)
        check(owner==args["owner"] && status(ctx,owner)["generation"]==args["generation"])
        when(args["op"]){
            "calendarPermission" -> ctx.startActivity(Intent(ctx,CalendarPermissionActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            "calendarEnable" -> {
                check(granted(ctx))
                check(prefs(ctx).edit().putString(owner,UUID.randomUUID().toString()).commit())
            }
            "calendarDisable" -> check(prefs(ctx).edit().remove(owner).commit())
            else -> error("unknown")
        }
    }
    fun read(ctx:Context,q:JSONObject,cancelled:()->Boolean):JSONObject{
        val owner=q.getString("owner")
        val revision=q.getString("revision")
        val zone=ZoneId.systemDefault()
        fun verify(){
            check(!cancelled() && owner==AccountBroker.mcpProfile(ctx) && revision.isNotEmpty() &&
                granted(ctx) && prefs(ctx).getString(owner,null)==revision && q.getString("zone")==zone.id)
        }
        verify()
        require(q.getString("approval").matches(Regex("perm_[a-zA-Z0-9-]{8,64}")))
        val range=CalendarWindow(q.getString("start"),q.getString("end"),zone)
        val uri=Instances.CONTENT_URI.buildUpon()
        ContentUris.appendId(uri,range.begin)
        ContentUris.appendId(uri,range.finish)
        val rows=JSONArray()
        var more=false
        val columns=arrayOf(Instances.BEGIN,Instances.END,Instances.ALL_DAY,Instances.TITLE)
        val filter="${Instances.VISIBLE}=1 AND (${Instances.STATUS} IS NULL OR ${Instances.STATUS}!=${Instances.STATUS_CANCELED})"
        requireNotNull(ctx.contentResolver.query(uri.build(),columns,filter,null,Instances.BEGIN+" ASC")).use { cursor->
            var scanned=0
            while(cursor.moveToNext()){
                check(!cancelled())
                if(++scanned>512){more=true;break}
                val item=range.item(cursor.getLong(0),cursor.getLong(1),cursor.getInt(2)!=0,cursor.getString(3)) ?: continue
                if(rows.length()==25){more=true;break}
                rows.put(item)
            }
        }
        verify()
        return JSONObject().put("ok",true).put("events",rows).put("truncated",more)
    }
}
