// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.runtime

import java.util.concurrent.CompletableFuture
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit

/** Relative waits use monotonic executor time. Recompute wall deadlines after each snapshot. */
internal class BunnyPollCadence {
    private var delay=0L
    private var localDeadline=0L
    fun observe(plan:BunnyWakePlan?) {
        // A successful empty snapshot cancels an old hint. A failed read cannot.
        if(plan!=null) localDeadline=plan.at
    }
    fun next(now:Long, plan:BunnyWakePlan?, urgent:Boolean, changed:Boolean, pending:Boolean):Long {
        observe(plan)
        delay=when {
            plan==null -> 5000L // never back off a failed read as though it were empty
            urgent -> 2000L // collect publication after a wake tick
            changed || pending || plan.active || delay<5000L -> 5000L
            else -> minOf(30000L,delay*2)
        }
        // Keep one opportunity at a known future local deadline, including
        // approval expiry. Once due, ordinary error backoff prevents a spin.
        if(plan==null) return if(localDeadline>now) minOf(delay,localDeadline-now) else delay
        return when {
            plan.at in 1..now -> minOf(2000L,delay)
            plan.at>now -> minOf(delay,plan.at-now)
            else -> delay
        }
    }
}

internal data class BunnySnapshot(val plan:BunnyWakePlan, val changed:Boolean, val pending:Boolean)

/** One in-flight read plus at most one queued refresh. A wake arriving during HTTP
 * cannot be acknowledged by the older request. No fixed-rate catch-up bursts. */
internal class BunnyPollLoop(
    private val read:(Boolean)->BunnySnapshot?,
    private val now:()->Long=System::currentTimeMillis
) : AutoCloseable {
    private val executor=ScheduledThreadPoolExecutor(1) { Thread(it,"bunny-notices") }.apply {
        removeOnCancelPolicy=true
    }
    private val cadence=BunnyPollCadence()
    private var timer:ScheduledFuture<*>?=null
    private var generation=0L
    private var started=false
    private var closed=false
    private var pending:CompletableFuture<Boolean>?=null
    private var running:CompletableFuture<Boolean>?=null
    private var confirmation:CompletableFuture<Boolean>?=null
    private var confirming:CompletableFuture<Boolean>?=null
    private var wake=false

    // Observe the already scheduled publication read, without racing it
    // with a second Worker timer. Attach before the first tick can finish.
    @Synchronized fun wakeAndConfirm():CompletableFuture<Boolean> =
        signal(true).thenCompose { ok ->
            if(!ok) CompletableFuture.completedFuture(false)
            else confirmation ?: CompletableFuture<Boolean>().also { confirmation=it }
        }

    @Synchronized fun start(){
        if(!started && !closed) { started=true; schedule(1000L) }
    }
    private fun schedule(delay:Long){
        timer?.cancel(false)
        val id=++generation
        timer=executor.schedule({ tick(id) },delay,TimeUnit.MILLISECONDS)
    }
    @Synchronized fun signal(clock:Boolean=false):CompletableFuture<Boolean> {
        if(!started || closed) return CompletableFuture.completedFuture(false)
        wake=wake || clock
        pending?.let { return it }
        return CompletableFuture<Boolean>().also {
            pending=it
            schedule(0)
        }
    }
    private fun tick(id:Long){
        val clock:Boolean
        val completion:CompletableFuture<Boolean>?
        val observer:CompletableFuture<Boolean>?
        synchronized(this) {
            if(closed || generation!=id)return
            timer=null
            clock=wake
            wake=false
            observer=confirmation
            confirming=observer
            confirmation=null
            completion=pending
            pending=null
            running=completion
        }
        val sample=try { read(clock) } catch (_:Exception) { null }
        synchronized(this) {
            running=null
            confirming=null
            if(!closed) {
                if(timer==null) schedule(cadence.next(now(),sample?.plan,clock,
                    sample?.changed==true,sample?.pending==true))
                else cadence.observe(sample?.plan) // a queued signal supersedes only the timer
            }
            observer?.complete(!closed && sample!=null)
            completion?.complete(!closed && sample!=null)
        }
    }
    @Synchronized override fun close(){
        if(closed)return
        closed=true
        timer?.cancel(false)
        confirmation?.complete(false)
        confirming?.complete(false)
        pending?.complete(false)
        running?.complete(false)
        executor.shutdownNow()
    }
    fun awaitStopped(timeoutMs:Long)=executor.awaitTermination(timeoutMs,TimeUnit.MILLISECONDS)
}

/** A fresh *previous* poll is not proof this read completed. */
internal class BunnyWakeProgress {
    private var quiet=0
    private var nextAt=1L
    fun clock(now:Long)=nextAt in 1..now
    fun settled(snapshot:BunnySnapshot?, fresh:Boolean, due:Boolean):Boolean {
        if(snapshot!=null)nextAt=snapshot.plan.at
        quiet=if(snapshot!=null && fresh && !due)quiet+1 else 0
        return quiet>=4
    }
}
