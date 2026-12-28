// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.runtime

import android.app.Activity
import android.app.Application
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Bundle
import io.github.ccch1mneyyy.dsh_app.MainActivity

/** Only while the service is alive. Never start it from a network callback. */
internal class BunnyNoticeSignals(private val app:Application):Application.ActivityLifecycleCallbacks,AutoCloseable {
    private val cm=app.getSystemService(ConnectivityManager::class.java)
    @Volatile private var closed=false
    private var registered=false
    private val network=object:ConnectivityManager.NetworkCallback(){
        private var current:Network?=null
        private var validated:Boolean?=null
        private fun changed(value:Boolean){
            if(closed || validated==value)return
            val reconnect=validated==false && value
            validated=value
            BunnyNotifications.signal(reconnect)
        }
        override fun onCapabilitiesChanged(n:Network,c:NetworkCapabilities) {
            current=n
            changed(c.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED))
        }
        override fun onLost(n:Network){
            if(current==n){current=null;changed(false)}
        }
    }
    fun start(){
        app.registerActivityLifecycleCallbacks(this)
        cm?.let { manager -> registered=runCatching { manager.registerDefaultNetworkCallback(network) }.isSuccess }
    }
    private fun refresh(a:Activity){
        if(!closed && a is MainActivity)BunnyNotifications.signal()
    }
    override fun onActivityResumed(a:Activity)=refresh(a)
    override fun onActivityPaused(a:Activity)=refresh(a)
    override fun onActivityCreated(a:Activity,b:Bundle?) {}
    override fun onActivitySaveInstanceState(a:Activity,b:Bundle) {}
    override fun onActivityStarted(a:Activity) {}
    override fun onActivityStopped(a:Activity) {}
    override fun onActivityDestroyed(a:Activity) {}
    override fun close(){
        closed=true
        app.unregisterActivityLifecycleCallbacks(this)
        if(registered)runCatching { cm?.unregisterNetworkCallback(network) }
    }
}
