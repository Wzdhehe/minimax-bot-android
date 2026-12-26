// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.runtime

import android.content.Context
import android.os.SystemClock
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

/** WorkManager holds the wake lock. Never start an FGS from boot or from
 * background work. A visible app can take over this runtime without restart. */
class BunnyWakeWorker(context:Context,parameters:WorkerParameters):Worker(context,parameters){
    override fun doWork():Result {
        val app=applicationContext
        if(!BunnyBackground.enabled(app))return Result.success()
        if(!inputData.getBoolean("run",false)){
            if(BunnyBackground.due(app) || BunnyBackground.orphan(app))
                BunnyBackground.pulse(app)?.result?.get(8,TimeUnit.SECONDS)
            return Result.success()
        }
        val owner=id.toString()
        val deadline=SystemClock.elapsedRealtime()+8*60000
        var reader:BunnyNotifications?=null
        try {
            if(!BunnyBackground.enabled(app))return Result.success()
            val started=BotRuntimeManager.beginWake(app,owner)
            var quiet=0
            while(!isStopped && BunnyBackground.enabled(app) && SystemClock.elapsedRealtime()<deadline){
                if(started && BotRuntimeManager.ownsWake(owner)){
                    if(reader==null)reader=BunnyNotifications(app)
                    reader.poll(true)
                } else {
                    reader?.close(false)
                    reader=null
                    if(BotRuntimeManager.status()["phase"] in setOf("failed","stopped"))return Result.retry()
                }
                if(BotRuntimeManager.status()["phase"]=="failed")return Result.retry()
                // Allow a second poll after the tick for publication and any
                // review/approval notices. Never finish on an old snapshot.
                if(BunnyBackground.fresh() && !BunnyBackground.due(app))quiet++ else quiet=0
                if(quiet>=4)return Result.success()
                Thread.sleep(2000)
            }
            return if(BunnyBackground.enabled(app))Result.retry() else Result.success()
        } catch(_:Exception){return Result.retry()}
        finally{
            reader?.close(false)
            BotRuntimeManager.endWake(owner)
        }
    }
}
