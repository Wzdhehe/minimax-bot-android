// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

internal class PhoneStop(val reason: String) : Exception(reason)
internal fun ensurePhone(ok: Boolean, reason: String = "invalid_phone_plan") {
    if (!ok) throw PhoneStop(reason)
}
private fun JSONObject.exact(vararg keys: String) = ensurePhone(keys().asSequence().toSet() == keys.toSet())
private val forbidden = Regex("[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}「」]")
private fun JSONObject.label(key: String): String {
    val text = get(key) as String
    ensurePhone(text.length in 1..72 && text.trim() == text && !forbidden.containsMatchIn(text))
    return text
}
internal class PhoneStep(val op: String, val target: String, val value: String? = null)
internal class PhonePlan(json: JSONObject) {
    val app = json.get("app") as String
    val mode = json.get("mode") as String
    val select = mode == "task"
    val steps: List<PhoneStep>
    val question: String
    init {
        if (select) json.exact("app","mode","steps","goal") else json.exact("app","mode","steps")
        ensurePhone(app.length <= 120 && app.matches(Regex("[a-zA-Z][a-zA-Z0-9_]*(\\.[a-zA-Z0-9_]+)+")))
        ensurePhone(mode in setOf("observe","watch","act","apply","task"))
        val actions = json.getJSONArray("steps")
        ensurePhone(actions.length() <= 8 && (mode == "observe") == (actions.length() == 0))
        val lines = mutableListOf("Phone Use · $app · $mode")
        if (select) lines.add("目标「${json.label("goal")}」· 模型可依序选做以下步骤，另计模型用量")
        steps = List(actions.length()) { i ->
            val item = actions.getJSONObject(i)
            val op = item.get("op") as String
            if (op == "input") item.exact("op","target","value") else item.exact("op","target")
            val target = item.label("target")
            ensurePhone(!PhoneSafety.protected(target),"protected_screen")
            val value = if (op == "input") item.label("value") else null
            ensurePhone(value == null || !PhoneSafety.sensitiveValue(value),"protected_action")
            ensurePhone(!select || value == null)
            ensurePhone(mode != "watch" || op in setOf("expect","wait"))
            ensurePhone(op != "scroll" || target in setOf("up","down"))
            val title = when (op) {
                "tap" -> "点击"
                "input" -> "填入"
                "scroll" -> "滚动"
                "wait" -> "等待"
                "expect" -> "核对"
                else -> throw PhoneStop("invalid_phone_plan")
            }
            lines.add("${i+1}. $title「$target」" + (value?.let { " ←「$it」" } ?: ""))
            PhoneStep(op,target,value)
        }
        lines.add("本次将打开应用并向任务模型提供可见文字。只允许这一次？")
        question = lines.joinToString("\n")
        ensurePhone(question.length <= 490)
    }
}

internal interface PhoneSurface {
    fun begin(app: String, check: () -> Unit): List<String>
    fun inspect(app: String, check: () -> Unit): List<String>
    fun step(app: String, step: PhoneStep, check: () -> Unit): List<String>
    fun close()
}

// Only the Flutter channel can approve. The isolated process may select an
// ordered subset in task mode, but never supply new parameters after start.
internal class PhoneGate(private val now: () -> Long, private val id: () -> String = { UUID.randomUUID().toString() }) {
    private class Session(val plan: PhonePlan, val surface: PhoneSurface, val key: String, val deadline: Long) {
        var reads = 0
        var last = 0
    }
    private class Grant(val request: String, val question: String, val app: String, val until: Long)
    private val seen = mutableMapOf<String,Long>()
    private var grant: Grant? = null
    private var active: Session? = null
    private val serial = Any()

    @Synchronized fun approve(request: String, question: String, app: String) {
        expire()
        seen.entries.removeAll { it.value <= now() }
        ensurePhone(request.matches(Regex("perm_[A-Za-z0-9-]{8,64}")) && request !in seen &&
            question.length <= 490 && question.startsWith("Phone Use · $app · ") && seen.size < 64)
        ensurePhone(active == null && grant == null,"phone_busy")
        seen[request] = now()+120_000
        grant = Grant(request,question,app,now()+30_000)
    }

    // Only a still-pending grant can be rolled back. Consumed requests stay in seen.
    @Synchronized fun revoke(request: String, question: String): Boolean {
        expire()
        val g = grant ?: return false
        if (g.request != request || g.question != question) return false
        grant = null
        seen.remove(request)
        return true
    }

    @Synchronized fun stop(owner: PhoneSurface) {
        if (active?.surface === owner) stop()
    }

    @Synchronized fun stop() {
        grant = null
        val previous = active
        active = null
        previous?.surface?.close()
    }
    @Synchronized fun expire() {
        if ((grant?.until ?: Long.MAX_VALUE) <= now()) grant = null
        if ((active?.deadline ?: Long.MAX_VALUE) <= now()) stop()
    }
    @Synchronized fun busy(): Boolean { expire(); return active != null || grant != null }

    fun handle(web: JSONObject, app: () -> String?, surface: () -> PhoneSurface, cancelled: () -> Boolean): JSONObject {
        val reply = JSONObject().put("phone",true)
        var owner: Session? = null
        try {
            val command = web.get("phone") as String
            if (command == "status") {
                web.exact("phone")
                return if (busy()) reply.put("busy",true) else reply.put("app",app())
            }
            return synchronized(serial) {
                val session = synchronized(this) {
                    expire()
                    if (command == "start") {
                        web.exact("phone","approval","plan")
                        ensurePhone(active == null,"phone_busy")
                        val g = grant ?: throw PhoneStop("approval_required")
                        ensurePhone(g.request == web.get("approval"),"approval_required")
                        grant = null
                        val plan = PhonePlan(web.getJSONObject("plan"))
                        ensurePhone(g.app == plan.app && g.question == plan.question && app() == plan.app,"plan_changed")
                        Session(plan,surface(),id(),now()+60_000).also { active = it }
                    } else {
                        val s = active ?: throw PhoneStop("phone_stopped")
                        ensurePhone(s.key == web.get("session"),"phone_stopped")
                        s
                    }
                }
                owner = session
                val check = {
                    synchronized(this) {
                        expire()
                        ensurePhone(active === session && app() == session.plan.app && !cancelled(),"phone_stopped")
                    }
                }
                check()
                val labels = when (command) {
                    "start" -> {
                        reply.put("session",session.key)
                        session.surface.begin(session.plan.app,check)
                    }
                    "inspect" -> {
                        web.exact("phone","session")
                        ensurePhone(session.plan.select && session.last > 0 && ++session.reads <= 2,"wrong_step")
                        session.surface.inspect(session.plan.app,check)
                    }
                    "step" -> {
                        web.exact("phone","session","index")
                        val index = web.get("index") as Int
                        ensurePhone(index > session.last && index <= session.plan.steps.size &&
                            (session.plan.select || index == session.last + 1),"wrong_step")
                        session.last = index
                        session.surface.step(session.plan.app,session.plan.steps[index-1],check)
                    }
                    "end" -> {
                        web.exact("phone","session")
                        synchronized(this) { if (active === session) stop() }
                        return reply.put("ok",true)
                    }
                    else -> throw PhoneStop("invalid_phone_plan")
                }
                check()
                reply.put("ok",true).put("screen",JSONArray(labels.take(48).map { it.take(100) }))
            }
        } catch (e: Exception) {
            synchronized(this) { if (owner != null && active === owner) stop() }
            return reply.put("ok",false).put("error",(e as? PhoneStop)?.reason ?: "phone_unavailable")
        }
    }
}
