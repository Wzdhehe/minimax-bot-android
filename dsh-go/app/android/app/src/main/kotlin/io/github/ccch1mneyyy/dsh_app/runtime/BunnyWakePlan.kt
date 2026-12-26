// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.runtime

/** Absolute instants only. Zero means no outstanding work of this kind. */
internal data class BunnyWakePlan(val at:Long, val network:Long, val active:Boolean) {
    val pending get() = at>0 || network>0 || active
    fun due(now:Long, online:Boolean) = active || at in 1..now || (online && network in 1..now)
    fun updated(now:Long, previous:Long, wasActive:Boolean):Long {
        if(!active)return at
        // A fixed checkpoint must not slide forward with every notification poll.
        val checkpoint=if(wasActive && previous>now) previous else now+120000
        return if(at>0) minOf(at,checkpoint) else checkpoint
    }
}
