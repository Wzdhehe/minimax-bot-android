// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import io.github.ccch1mneyyy.dsh_app.model.PublicWeb
import org.json.JSONObject

internal class BrowserCommand(val session: String, val action: String, val input: JSONObject) {
    val question: String?
    val ref get() = input.optString("ref")
    init {
        require(session.matches(Regex("[A-Za-z0-9_-]{1,128}")))
        val keys = input.keys().asSequence().toSet()
        if (action in setOf("click","fill")) require(ref.matches(Regex("e[0-9]{1,10}_[0-9]{1,4}")))
        question = when (action) {
            "navigate" -> {
                require(keys == setOf("url"))
                val url = input.get("url") as String
                require(url.length <= 320 && url.all { it.code in 33..126 })
                PublicWeb.host(url)
                "Browser · $url\n允许此任务打开网页、读取可见内容并滚动？页面文字将发给任务模型。"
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
            "scroll" -> { require(keys == setOf("direction") && input.get("direction") in setOf("up","down")); null }
            "inspect","wait" -> { require(keys.isEmpty()); null }
            else -> error("unknown_browser_action")
        }
    }
}

// Main looper only. A delayed click must check the generation again after animation.
internal class BrowserLease(private val clock: () -> Long) {
    private data class Grant(val task:String, val id:String, val question:String, val until:Long)
    private var grant: Grant? = null
    private val used = mutableSetOf<String>()
    var owner: String? = null
        private set
    var manual = false
        private set
    var generation = 0L
        private set

    fun approve(task:String, id:String, question:String) {
        require(!manual && (owner == null || owner == task))
        require(task.matches(Regex("[A-Za-z0-9_-]{1,128}")) && id.matches(Regex("perm_[a-zA-Z0-9-]{8,64}")))
        require(question.startsWith("Browser · ") && question.length <= 490 && id !in used)
        require((grant?.until ?: -1) <= clock())
        grant = Grant(task,id,question,clock()+30000)
    }
    fun revoke(id:String) { if (grant?.id == id) grant = null }
    fun claim(cmd: BrowserCommand, id:String?): Long {
        require(!manual && (cmd.session == owner || (owner == null && cmd.action == "navigate")))
        if (cmd.question != null) {
            val g = requireNotNull(grant)
            require(g.task == cmd.session && g.id == id && g.question == cmd.question && clock() < g.until)
            grant = null
            used.add(g.id)
        } else require(id == null)
        owner = cmd.session
        return ++generation
    }
    fun controls(ticket: Long) = !manual && owner != null && generation == ticket
    fun handoff(toUser:Boolean) {
        require(owner != null && manual != toUser)
        manual = toUser
        invalidate()
    }
    fun invalidate() { generation++; grant = null }
    fun clear() { invalidate(); owner = null; manual = false }
}
