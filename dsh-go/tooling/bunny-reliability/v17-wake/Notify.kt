// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.notify
object NotifyPlugin {
    fun foregroundSchedule(session:String,kind:String,id:String)=false
}
class ChatNotifier(app:android.content.Context) {
    companion object { var shown=0; var cancelled=0; var enabled=true }
    class Post(group:String,key:String,attention:Boolean,title:String,text:String,summary:String,
               session:String,source:String,kind:String,id:String,expiresAtMs:Long?)
    fun status()=mapOf("enabled" to enabled,"attention" to true,"done" to true)
    fun show(post:Post) { shown++ }
    fun cancel(group:String,key:String) { cancelled++ }
}
