// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.runtime

/** Absolute instants only. Zero means no outstanding work of this kind. */
internal data class BunnyWakePlan(val at:Long, val network:Long, val active:Boolean, val recheck:Boolean=false) {
    val pending get() = at>0 || network>0 || active
    fun due(now:Long, online:Boolean) = active || at in 1..now || (online && network in 1..now)
    fun updated(now:Long, previous:Long, wasActive:Boolean):Long {
        if(!active)return at
        // A fixed checkpoint must not slide forward with every notification poll.
        val checkpoint=if(wasActive && previous>now) minOf(previous,now+120000) else now+120000
        return if(at>0) minOf(at,checkpoint) else checkpoint
    }
}

/** Approval expiry is another clock hint, never an instruction to run a task. */
internal fun BunnyWakePlan.withExpiry(expiry:Long?):BunnyWakePlan =
    if(expiry!=null && expiry>0 && (at<=0 || expiry<at)) copy(at=expiry) else this

/** WorkManager timers depend only on their own deadline. Exact permission and
 * the active watchdog affect the alarm, not the network constraint. */
internal class BunnyMirrorChange(old:BunnyWakePlan,next:BunnyWakePlan,precision:Boolean,force:Boolean) {
    val local=force || old.at!=next.at
    val network=force || old.network!=next.network
    val alarm=local || old.active!=next.active || (precision && next.at>0 && !next.active)
    val persist=old!=next || precision
    val any=local || network || alarm || persist
}

internal fun bunnyFresh(last:Long, elapsed:Long)=last>0 && elapsed-last in 0L until 10000L
