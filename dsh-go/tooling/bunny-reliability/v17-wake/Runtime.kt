// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.runtime
import android.content.Context
internal object BunnyBackground {
    val plans=mutableListOf<BunnyWakePlan>()
    fun enabled(app:Context)=true
    fun online(app:Context)=true
    fun sync(app:Context,plan:BunnyWakePlan) { plans.add(plan) }
}
object BotRuntimeEndpoint {
    var port=0
    fun descriptor()=mapOf("baseUrl" to "http://127.0.0.1:$port","token" to "fixture")
}
object BotRuntimeManager {
    var owner="worker"
    fun ownsWake(id:String)=owner==id
}
class BunnyNoticePreferences(app:Context) { fun muted()=emptySet<String>() }
