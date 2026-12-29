// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

/** Main looper. Waiting is an intent to request approval, never a grant.
 * No page, thread, model call or automation lock is held by a waiter. */
internal class BrowserQueue(private val clock: () -> Long) {
    class Request(val task:String, val token:String, val turn:String, val id:String,
                  val question:String, val mode:String, var until:Long)
    private val requests=linkedMapOf<String,Request>()
    val nextExpiry get()=requests.values.minOfOrNull { it.until }
    fun expire():List<String> = requests.values.filter { it.until<=clock() }.map { it.id }.also {
        it.forEach(requests::remove)
    }
    fun add(task:String, token:String, turn:String, id:String, question:String, mode:String, ttl:Long) {
        require(requests.size<32 && requests.values.none { it.task==task } && id !in requests)
        require(task.matches(Regex("[A-Za-z0-9_-]{1,128}")) && token.matches(Regex("[a-f0-9-]{36}")))
        require(turn.matches(Regex("[A-Za-z0-9_-]{1,128}")) && id.matches(Regex("perm_[a-zA-Z0-9-]{8,64}")))
        require(mode in setOf("default","auto","bypassPermissions") && ttl in 1..60000L)
        requests[id]=Request(task,token,turn,id,question,mode,clock()+ttl)
    }
    fun pending(task:String,token:String)=requests.values.any {
        it.task==task && it.token==token && it.until>clock()
    }
    fun get(id:String?)=requests[id]?.takeIf { it.until>clock() }
    fun head(owner:String?):Request?=requests.values.firstOrNull { it.until>clock() && (owner==null || it.task==owner) }
    fun remove(id:String)=requests.remove(id)
    fun remove(task:String,token:String):Request? {
        val entry=requests.values.firstOrNull { it.task==task && it.token==token } ?: return null
        return remove(entry.id)
    }
    fun events()=requests.values.map { mapOf("task" to it.task,"turn" to it.turn,"request" to it.id) }
    fun clear()=requests.clear()
}

/** A measured WebView may still answer DOM requests during a view transfer.
 * Never synthesize a viewport, a gesture, or permission to capture pixels. */
internal object BrowserSurface {
    fun usable(shown:Boolean, measured:Boolean, action:String) =
        measured && (shown || (action!="play" && action!="locate"))
}
