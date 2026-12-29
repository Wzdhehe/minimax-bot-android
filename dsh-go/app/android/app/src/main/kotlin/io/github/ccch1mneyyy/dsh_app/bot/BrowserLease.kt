// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import io.github.ccch1mneyyy.dsh_app.model.PublicWeb
import org.json.JSONObject

internal class BrowserCommand(val session: String, val action: String, val input: JSONObject) {
    val flow=if(action=="flow") BrowserFlow(input) else null
    companion object {
        const val SITE_NOTICE="\n允许本会话在此站点阅读、滚动、点击、搜索、选择、导航和控制播放？页面文字将发给任务模型。"
    }
    val sessionQuestion get() = "Browser · "+input.getString("url")+SITE_NOTICE
    val question: String?
    val ref get() = input.optString("ref")
    init {
        require(session.matches(Regex("[A-Za-z0-9_-]{1,128}")))
        val keys = input.keys().asSequence().toSet()
        if (action in setOf("play","pause","click","fill","select","select_option")) require(ref.matches(Regex("e[0-9]{1,10}_[0-9]{1,4}")))
        fun publicText() {
            val text=input.get("text") as String
            require(text.length in 1..72 && text.trim()==text && !PhoneSafety.sensitiveValue(text) &&
                !Regex("""[\p{Cc}\p{Cf}\p{Zl}\p{Zp}「」]""").containsMatchIn(text))
        }
        question = when (action) {
            "navigate" -> {
                require(keys == setOf("url"))
                val url = input.get("url") as String
                require(url.length <= 320 && url.all { it.code in 33..126 })
                BrowserUrls.check(url,PublicWeb.host(url))
                "Browser · $url\n允许此任务打开网页、读取可见内容并滚动？页面文字将发给任务模型。"
            }
            "locate" -> {
                require(keys==setOf("vision"))
                val model=input.get("vision") as String
                require(model.matches(Regex("[a-zA-Z0-9_.:-]{1,80} / [a-zA-Z0-9_./:-]{1,120}")))
                "Browser · 图标定位\n允许发送当前公开网页的图标截图给 $model 识别一次？"
            }
            "play","pause" -> {
                require(keys == setOf("ref"))
                val verb=if(action=="play") "播放视频" else "暂停视频"
                "Browser · $verb $ref"
            }
            "click" -> {
                require(keys == setOf("ref"))
                "Browser · 点击同站链接 $ref"
            }
            "fill" -> {
                require(keys == setOf("ref","text"))
                val text = input.get("text") as String
                require(text.length in 1..100 && text.trim() == text && !PhoneSafety.sensitiveValue(text) &&
                    !Regex("[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}「」]").containsMatchIn(text))
                "Browser · 填写搜索框 $ref「$text」"
            }
            "select","select_option" -> {
                require(keys == setOf("ref","values"))
                val values = input.getJSONArray("values")
                require(values.length()==1)
                val value = values.get(0) as String
                require(value.length in 1..80 && value.trim()==value && !PhoneSafety.sensitiveValue(value) &&
                    !Regex("[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}「」]").containsMatchIn(value))
                "Browser · 选择选项 $ref「$value」"
            }
            "query" -> {
                if(input.get("kind")=="semantic") {
                    require(keys==setOf("kind","text"))
                    publicText()
                } else require(keys==setOf("kind") && input.get("kind") in setOf("text","rows"))
                null
            }
            "back","forward","reload" -> {
                require(keys.isEmpty())
                val name = when(action) { "back" -> "后退"; "forward" -> "前进"; else -> "重新加载" }
                "Browser · $name\n仅限当前网站的公开页面"
            }
            "scroll" -> { require(keys == setOf("direction") && input.get("direction") in setOf("up","down")); null }
            "flow" -> null // BrowserFlow already checked the entire plan.
            "wait" -> {
                if(input.optString("kind")=="text") {
                    require(keys==setOf("kind","text") || keys==setOf("kind","text","timeout"))
                    publicText()
                    if(input.has("timeout")) require((input.get("timeout") as? Int ?: -1) in 0..3000)
                } else if(keys.isNotEmpty()) {
                    require(keys==setOf("kind","timeout") && input.get("kind")=="timeout")
                    require((input.get("timeout") as? Int ?: -1) in 0..3000)
                }
                null
            }
            "inspect" -> { require(keys.isEmpty()); null }
            else -> error("unknown_browser_action")
        }
    }
}

// Main looper only. A delayed click must check the generation again after animation.
internal class BrowserLease(private val clock: () -> Long) {
    private data class Grant(val task:String, val id:String, val question:String, val until:Long, val request:BrowserQueue.Request?)
    private data class Scope(val id:String,val mode:String,val turn:String)
    private var scope:Scope? = null
    var origin:String? = null
        private set
    val scopeId get() = scope?.id
    val scopeMode get() = scope?.mode
    val scopeTurn get() = scope?.turn
    fun readable(host:String) = origin==host
    fun canReuse(task:String, token:String, mode:String, host:String) =
        scope!=null && scopeMode==mode && matches(task,token) && !manual && !needsInspect && readable(host)
    private var grant: Grant? = null
    private var needsInspect = false
    private val used = mutableSetOf<String>()
    var owner: String? = null
        private set
    var manual = false
        private set
    var generation = 0L
        private set

    // The previous approval may be acknowledged by Node but not yet
    // consumed by the WebView. Never replace it with another grant.
    fun occupied(task: String) = (owner != null && owner != task) ||
        (grant?.until ?: -1) > clock()

    fun approve(task:String, id:String, question:String, request:BrowserQueue.Request?=null) {
        require(!needsInspect && !manual && (owner == null || owner == task))
        require(task.matches(Regex("[A-Za-z0-9_-]{1,128}")) && id.matches(Regex("perm_[a-zA-Z0-9-]{8,64}")))
        require(question.startsWith("Browser · ") && question.length <= 490 && id !in used)
        require((grant?.until ?: -1) <= clock())
        if (request!=null) {
            require(request.task==task && request.id==id && request.question==question && request.until>clock())
            request.until=minOf(request.until,clock()+30000)
        }
        grant = Grant(task,id,question,request?.until ?: (clock()+30000),request)
    }
    fun revoke(id:String) { if (grant?.id == id) grant = null }
    private var token: String? = null
    fun matches(task:String, lease:String) = owner == task && token == lease
    fun release(task:String, lease:String, terminal:Boolean=false):Boolean {
        // A terminal release may beat the first claim. Legacy grants lack a
        // token before navigation, so cancel those conservatively by task.
        val pending=grant
        if (terminal && pending?.task==task) {
            val expected=pending.request?.token ?: token
            if(expected==null || expected==lease) grant=null
        }
        if (!matches(task, lease) || (manual && !terminal)) return false
        clear()
        return true
    }
    fun claim(cmd: BrowserCommand, id:String?, lease:String? = null, reuse:String?=null): Long {
        require(!manual && (cmd.session == owner || (owner == null && cmd.action == "navigate")))
        require(owner == null || token == lease)
        require(!needsInspect || cmd.action=="inspect")
        val site=if (cmd.action=="navigate") PublicWeb.host(cmd.input.getString("url")) else origin
        var approved:BrowserQueue.Request?=null
        if (reuse!=null) {
            require(id==null && cmd.question!=null && cmd.action!="locate" && scope?.id==reuse)
            require(site==origin && !occupied(cmd.session) && !needsInspect)
            if(cmd.action=="navigate") BrowserUrls.ordinary(cmd.input.getString("url"))
        } else if (cmd.question != null) {
            val g = requireNotNull(grant)
            require(g.task == cmd.session && g.id == id && clock() < g.until)
            approved=g.request
            if(approved!=null) require(cmd.action=="navigate" && approved.token==lease && g.question==cmd.sessionQuestion)
            else require(g.question == cmd.question)
            grant = null
            used.add(g.id)
        } else require(id == null)
        if(cmd.action=="navigate") {
            origin=site
            if(reuse==null) scope=approved?.let { Scope(it.id,it.mode,it.turn) }
        }
        token = lease
        owner = cmd.session
        return ++generation
    }
    fun controls(ticket: Long) = !manual && owner != null && generation == ticket
    fun inspected(ticket:Long) {
        require(controls(ticket))
        needsInspect=false
    }
    fun handoff(toUser:Boolean) {
        require(owner != null && manual != toUser)
        needsInspect = true
        manual = toUser
        invalidate()
    }
    fun invalidate() { generation++; grant = null }
    fun clear() { invalidate(); scope=null; origin=null; owner = null; token = null; manual = false; needsInspect = false }
}

/** Invalidate queued work on the calling thread, then dispose the UI on Main.
 * An earlier close must not reopen a second pending retirement. */
internal class BrowserRetirement {
    private val generation=java.util.concurrent.atomic.AtomicLong()
    @Volatile private var settled=0L
    val active get()=generation.get()==settled
    fun ticket()=settled
    fun accepts(ticket:Long)=ticket==generation.get() && ticket==settled
    fun invalidate(post:(()->Unit)->Unit,close:()->Unit) {
        val next=generation.incrementAndGet()
        post {
            if(generation.get()==next) {
                close()
                settled=next
            }
        }
    }
}
