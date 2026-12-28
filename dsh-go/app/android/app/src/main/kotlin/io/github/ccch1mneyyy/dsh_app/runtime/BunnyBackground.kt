// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.runtime

import android.app.*
import android.content.*
import android.net.*
import android.os.*
import android.provider.Settings
import androidx.work.*
import java.util.concurrent.TimeUnit

/** Durable hints only. No prompt, URL, session, credentials or executable payload. */
internal object BunnyBackground {
    const val PACKAGE="io.github.ccch1mneyyy.dsh_app.bunny.preview"
    private const val WAKE="bunny.clock"
    private const val NETWORK="bunny.online"
    private const val RECOVER="bunny.recover"
    private const val PULSE="bunny.pulse"
    private fun prefs(c:Context)=c.getSharedPreferences("bunny_wake_v1",Context.MODE_PRIVATE)
    fun enabled(c:Context)=c.packageName==PACKAGE && prefs(c).getBoolean("enabled",false)
    fun online(c:Context):Boolean {
        val cm=c.getSystemService(ConnectivityManager::class.java) ?: return false
        return cm.getNetworkCapabilities(cm.activeNetwork)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)==true
    }
    private fun exact(c:Context)=Build.VERSION.SDK_INT<31 ||
        c.getSystemService(AlarmManager::class.java)?.canScheduleExactAlarms()==true
    private fun alarm(c:Context)=PendingIntent.getBroadcast(c,73,Intent(c,BunnyWakeReceiver::class.java)
        .setAction(WAKE),PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    private fun read(c:Context)=prefs(c).let {
        BunnyWakePlan(it.getLong("at",0),it.getLong("network",0),it.getBoolean("active",false),it.getBoolean("recheck",false))
    }
    @Volatile private var lastPoll=0L
    fun fresh()=bunnyFresh(lastPoll,android.os.SystemClock.elapsedRealtime())
    fun orphan(c:Context)= (prefs(c).getBoolean("running",false) || prefs(c).getBoolean("recheck",false)) && BotRuntimeManager.status()["phase"] in setOf("failed","stopped")
    fun running(c:Context,value:Boolean){
        lastPoll=0L
        val p=prefs(c)
        if(p.getBoolean("running",false)!=value)p.edit().putBoolean("running",value).commit()
    }
    fun due(c:Context):Boolean {
        if(!enabled(c))return false
        val plan=read(c)
        val now=System.currentTimeMillis()
        return plan.due(now,false) || (plan.network in 1..now && online(c))
    }

    @Synchronized fun enable(c:Context, value:Boolean) {
        if(c.packageName!=PACKAGE)return
        val prefs=prefs(c)
        if(prefs.getBoolean("enabled",false)!=value)prefs.edit().putBoolean("enabled",value).commit()
        val wm=WorkManager.getInstance(c)
        if(!value){
            for(name in listOf(WAKE,NETWORK,RECOVER,PULSE))wm.cancelUniqueWork(name)
            c.getSystemService(AlarmManager::class.java)?.cancel(alarm(c))
            return
        }
        // Repair a lost mirror after a crash between a Node commit and its first poll.
        wm.enqueueUniquePeriodicWork(RECOVER,ExistingPeriodicWorkPolicy.KEEP,
            PeriodicWorkRequest.Builder(BunnyWakeWorker::class.java,15,TimeUnit.MINUTES)
                .setInitialDelay(15,TimeUnit.MINUTES).build())
        restore(c)
    }
    @Synchronized fun sync(c:Context,plan:BunnyWakePlan,force:Boolean=false){
        if(!enabled(c))return
        val now=System.currentTimeMillis()
        val old=read(c)
        val next=plan.copy(at=plan.updated(now,old.at,old.active))
        val precise=exact(c)
        val p=prefs(c)
        val change=BunnyMirrorChange(old,next,p.getBoolean("exact",false)!=precise,force)
        if(!change.any) {
            lastPoll=android.os.SystemClock.elapsedRealtime()
            return
        }
        val wm=WorkManager.getInstance(c)
        val am=requireNotNull(c.getSystemService(AlarmManager::class.java))
        val pi by lazy { alarm(c) }
        fun later(name:String, at:Long, network:Boolean){
            if(at<=0){wm.cancelUniqueWork(name);return}
            val req=OneTimeWorkRequest.Builder(BunnyWakeWorker::class.java)
                .setInitialDelay(maxOf(0L,at-now),TimeUnit.MILLISECONDS)
            if(network)req.setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            wm.enqueueUniqueWork(name,ExistingWorkPolicy.REPLACE,req.build())
        }
        // Delayed workers only signal the single execution worker. Replacing
        // a deadline therefore never cancels the worker performing the check.
        if(change.local)later(WAKE,next.at,false)
        if(change.network)later(NETWORK,next.network,true)
        if(change.alarm && next.at<=0)am.cancel(pi)
        else if(change.alarm) {
            val at=maxOf(now+1000,next.at)
            try {
                if(precise && !next.active)am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP,at,pi)
                else am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP,at,pi)
            } catch(_:SecurityException){am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP,at,pi)}
        }
        if(change.persist) check(p.edit().putLong("at",next.at).putLong("network",next.network)
            .putBoolean("recheck",next.recheck).putBoolean("active",next.active).putBoolean("exact",precise).commit())
        if(!force)lastPoll=android.os.SystemClock.elapsedRealtime()
    }
    @Synchronized fun restore(c:Context) {
        if(enabled(c))sync(c,read(c),true)
    }
    fun pulse(c:Context):Operation? {
        if(!enabled(c))return null
        val req=OneTimeWorkRequest.Builder(BunnyWakeWorker::class.java)
            .setInputData(Data.Builder().putBoolean("run",true).build())
            .apply { if(Build.VERSION.SDK_INT>=31)setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST) }.build()
        return WorkManager.getInstance(c).enqueueUniqueWork(PULSE,ExistingWorkPolicy.KEEP,req)
    }
    fun receive(c:Context,action:String?) {
        if(!enabled(c))return
        if(action!=WAKE) {
            restore(c)
            if(!due(c)) {
                BunnyNotifications.signal(true)
                return
            }
        }
        if(due(c))pulse(c)
    }
    fun settings(c:Context,op:String):Map<String,Any>{
        require(c.packageName==PACKAGE)
        val uri=Uri.parse("package:"+c.packageName)
        val detail=Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val target=when(op){
            "exact" -> if(Build.VERSION.SDK_INT>=31)Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,uri) else detail
            "battery" -> Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
            "app" -> detail
            else -> null
        }
        if(target!=null)try{c.startActivity(target.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))}
        catch(_:ActivityNotFoundException){c.startActivity(detail)}
        val power=requireNotNull(c.getSystemService(PowerManager::class.java))
        return mapOf("brand" to Build.MANUFACTURER,"exact" to exact(c),"enabled" to enabled(c),
            "restricted" to (Build.VERSION.SDK_INT>=28 && c.getSystemService(ActivityManager::class.java)?.isBackgroundRestricted==true),
            "saver" to power.isPowerSaveMode,"idle" to power.isDeviceIdleMode,
            "optimized" to !power.isIgnoringBatteryOptimizations(c.packageName),"online" to online(c))
    }
}

class BunnyWakeReceiver:BroadcastReceiver(){
    override fun onReceive(context:Context,intent:Intent){
        val pending=goAsync()
        Thread({
            try{BunnyBackground.receive(context.applicationContext,intent.action)}
            finally{pending.finish()}
        },"bunny-rearm").start()
    }
}
