// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.runtime

import android.content.Context
import android.os.SystemClock
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** WorkManager owns the wake lock. Do not launch a foreground service from a receiver. */
class BunnyWakeWorker(context:Context,parameters:WorkerParameters):Worker(context,parameters){
    private val stop=CountDownLatch(1)
    private val cancelled=java.util.concurrent.CompletableFuture<Boolean>()
    @Volatile private var reader:BunnyNotifications?=null
    override fun onStopped(){
        stop.countDown()
        cancelled.complete(false)
        reader?.close(false)
    }
    override fun doWork():Result {
        val app=applicationContext
        if(isStopped || !BunnyBackground.enabled(app))return Result.success()
        if(!inputData.getBoolean("run",false)){
            return try {
                if(BunnyBackground.due(app) || BunnyBackground.orphan(app))
                    BunnyBackground.pulse(app)?.result?.get(8,TimeUnit.SECONDS)
                Result.success()
            } catch(_:Exception){Result.retry()}
        }
        val owner=id.toString()
        val deadline=SystemClock.elapsedRealtime()+8*60000
        var settled=false
        try {
            if(!BunnyBackground.enabled(app))return Result.success()
            // An alarm and delayed work can race, even after KEEP's winner has finished.
            if(!BunnyBackground.due(app) && !BunnyBackground.orphan(app))
                return Result.success()
            val started=BotRuntimeManager.beginWake(app,owner)
            val progress=BunnyWakeProgress()
            while(!isStopped && BunnyBackground.enabled(app) && SystemClock.elapsedRealtime()<deadline){
                if(started && BotRuntimeManager.ownsWake(owner)){
                    val source=reader ?: BunnyNotifications(app,owner).also { reader=it }
                    if(isStopped)break
                    val snapshot=source.poll(progress.clock(System.currentTimeMillis()))
                    // Only a successful snapshot counts. An earlier read being
                    // younger than 10 seconds does not validate this one.
                    if(progress.settled(snapshot,BunnyBackground.fresh(),BunnyBackground.due(app))){
                        settled=true
                        return Result.success()
                    }
                } else {
                    reader?.close(false)
                    reader=null
                    // A resident foreground service, including one taking over
                    // from us, must consume the wake even during a long idle gap.
                    val ack=BunnyNotifications.wakeAndConfirm()
                    if(ack!=null && ack.applyToEither(cancelled){it}.get(25,TimeUnit.SECONDS) && BunnyBackground.fresh()){
                        // The FGS owns polling. Preserve WorkManager coverage
                        // while the runtime reports active work.
                        while(!isStopped && BunnyBackground.enabled(app) && BunnyBackground.due(app)){
                            if(!BunnyBackground.fresh() || SystemClock.elapsedRealtime()>=deadline)return Result.retry()
                            if(stop.await(2,TimeUnit.SECONDS))break
                        }
                        return Result.success()
                    }
                    if(BotRuntimeManager.status()["phase"] in setOf("failed","stopped"))return Result.retry()
                }
                if(BotRuntimeManager.status()["phase"]=="failed")return Result.retry()
                if(stop.await(2,TimeUnit.SECONDS))break
            }
            return if(BunnyBackground.enabled(app))Result.retry() else Result.success()
        } catch(_:Exception){return Result.retry()}
        finally{
            reader?.close(false)
            reader=null
            BotRuntimeManager.endWake(owner,settled)
        }
    }
}
