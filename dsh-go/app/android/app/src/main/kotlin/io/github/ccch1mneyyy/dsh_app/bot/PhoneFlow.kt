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
internal data class PhonePoint(val x: Int, val y: Int) {
    init { ensurePhone(x in 0..999 && y in 0..999,"invalid_point") }
    fun hits(width: Int, height: Int, left: Int, top: Int, right: Int, bottom: Int): Boolean {
        val px = x.toLong()*width/1000
        val py = y.toLong()*height/1000
        return width > 0 && height > 0 && px >= left && px < right && py >= top && py < bottom
    }
}
internal data class PhoneStep(val op: String, val target: String, val value: String? = null,
    val point: PhonePoint? = null)
internal class PhonePlan(json: JSONObject) {
    val app = json.get("app") as String
    val mode = json.get("mode") as String
    val select = mode == "task"
    val vision = if (json.has("vision")) json.get("vision") as String else null
    val steps: List<PhoneStep>
    val question: String
    init {
        val fields = mutableListOf("app","mode","steps")
        if (select) fields.add("goal")
        if (vision != null) {
            ensurePhone(vision.matches(Regex("[A-Za-z0-9_.-]{1,128} / [A-Za-z0-9._:/-]{1,256}")))
            fields.add("vision")
        }
        json.exact(*fields.toTypedArray())
        ensurePhone(app.length <= 120 && app.matches(Regex("[a-zA-Z][a-zA-Z0-9_]*(\\.[a-zA-Z0-9_]+)+")))
        ensurePhone(mode in setOf("observe","watch","act","apply","task"))
        val actions = json.getJSONArray("steps")
        ensurePhone(actions.length() <= 8 && (mode == "observe") == (actions.length() == 0))
        val lines = mutableListOf("Phone Use · $app · $mode")
        if (select) lines.add("目标「${json.label("goal")}」· 模型可依序选做以下步骤，另计模型用量")
        var seeks = 0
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
            ensurePhone(op != "scroll" || target in setOf("up","down","left","right"))
            if (op == "seek" || op == "seek_up") {
                // One search replaces up to three individual scrolls.
                ensurePhone(++seeks == 1 && actions.length() <= 6)
            }
            val title = when (op) {
                "seek" -> "向下查找（最多滚动3次）"
                "seek_up" -> "向上查找（最多滚动3次）"
                "tap" -> "点击"
                "long_press" -> "长按"
                "input" -> "填入"
                "scroll" -> "滚动"
                "wait" -> "等待"
                "expect" -> "核对"
                else -> throw PhoneStop("invalid_phone_plan")
            }
            lines.add("${i+1}. $title「$target」" + (value?.let { " ←「$it」" } ?: ""))
            PhoneStep(op,target,value)
        }
        if (vision != null) lines.add("本次可将所选应用窗口截图发送给 $vision，不再逐张询问。")
        lines.add("本次将打开应用并向当前会话模型提供可见文字。只允许这一次？")
        question = lines.joinToString("\n")
        ensurePhone(question.length <= 490)
    }
}

internal interface PhoneSurface {
    fun begin(app: String, check: () -> Unit): List<String>
    fun beginForeground(app: String, check: () -> Unit): List<String> = throw PhoneStop("app_not_visible")
    fun inspect(app: String, check: () -> Unit): List<String>
    fun step(app: String, step: PhoneStep, check: () -> Unit): List<String>
    fun observeFrame(app: String, check: () -> Unit, labels: (List<String>) -> Unit) = screenshot(app,check)
    fun screenshot(app: String, check: () -> Unit): ByteArray? = null
    fun close()
}

// All moves use the same checked accessibility path and the same session
// deadline. A search never clicks, reverses, or repeats a page.
internal fun PhoneSurface.seek(app: String, action: PhoneStep, check: () -> Unit): List<String> {
    ensurePhone(action.op == "seek" || action.op == "seek_up")
    val scroll = PhoneStep("scroll", if (action.op == "seek") "down" else "up")
    val seen = mutableSetOf<List<String>>()
    check()
    var labels = inspect(app,check)
    for (moves in 0..3) {
        check()
        if (action.target in labels) return labels
        ensurePhone(seen.add(labels.toList()),"seek_stalled")
        ensurePhone(moves < 3,"target_missing")
        labels = step(app,scroll,check)
    }
    throw PhoneStop("target_missing")
}

// Only the Flutter channel can approve. The isolated process may select an
// ordered subset in task mode, but never supply new parameters after start.
internal class PhoneGate(private val now: () -> Long, private val id: () -> String = { UUID.randomUUID().toString() }) {
    private class Session(val plan: PhonePlan, val surface: PhoneSurface, val key: String, val deadline: Long) {
        var frame: String? = null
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
        previous?.frame = null
        previous?.surface?.close()
    }
    @Synchronized fun expire() {
        if ((grant?.until ?: Long.MAX_VALUE) <= now()) grant = null
        if ((active?.deadline ?: Long.MAX_VALUE) <= now()) stop()
    }
    @Synchronized fun busy(): Boolean { expire(); return active != null || grant != null }

    // The isolated task only gets a single-use reference. Pixels go straight
    // into the approved model request in Main, never through tool events.
    fun capture(key: String, vision: String, app: () -> String?, cancelled: () -> Boolean, labels: (List<String>) -> Unit = {}): ByteArray? =
        synchronized(serial) {
            val owner = synchronized(this) {
                expire()
                val current = active ?: throw PhoneStop("phone_stopped")
                ensurePhone(current.frame == key && current.plan.vision == vision,"frame_invalid")
                current.frame = null
                current
            }
            val check = {
                ensurePhone(!cancelled() && app() == owner.plan.app,"phone_stopped")
                synchronized(this) {
                    expire()
                    ensurePhone(active === owner,"phone_stopped")
                }
            }
            var data: ByteArray? = null
            var annotations: List<String>? = null
            try {
                check()
                data = owner.surface.observeFrame(owner.plan.app,check) { annotations = it }
                // Late pixels and OCR are one delivery. Never publish annotations
                // from a read which lost its session during capture.
                synchronized(this) {
                    check()
                    if (data != null) annotations?.let(labels)
                    if (!owner.plan.select) stop(owner.surface)
                    data
                }
            } catch (e: Exception) {
                data?.fill(0)
                stop(owner.surface)
                throw e
            }
        }

    fun handle(web: JSONObject, app: () -> String?, surface: () -> PhoneSurface, cancelled: () -> Boolean,
               vision: String? = null): JSONObject {
        val reply = JSONObject().put("phone",true)
        var owner: Session? = null
        try {
            val command = web.get("phone") as String
            if (command == "status") {
                web.exact("phone")
                return if (busy()) reply.put("busy",true) else reply.put("app",app()).put("vision",vision != null)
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
                        ensurePhone(plan.vision == null || plan.vision == vision,"model_changed")
                        Session(plan,surface(),id(),now()+60_000).also { active = it }
                    } else {
                        val s = active ?: throw PhoneStop("phone_stopped")
                        ensurePhone(s.key == web.get("session"),"phone_stopped")
                        s
                    }
                }
                owner = session
                session.frame = null
                ensurePhone(command == "end" || session.plan.vision == null || session.plan.vision == vision,"model_changed")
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
                        if (web.getString("approval").startsWith("perm_sky-"))
                            session.surface.beginForeground(session.plan.app,check)
                        else session.surface.begin(session.plan.app,check)
                    }
                    "inspect" -> {
                        web.exact("phone","session")
                        ensurePhone(session.plan.select && session.last > 0 && ++session.reads <= 2,"wrong_step")
                        session.surface.inspect(session.plan.app,check)
                    }
                    "step" -> {
                        val pointed = web.has("x") || web.has("y")
                        if (pointed) web.exact("phone","session","index","x","y")
                        else web.exact("phone","session","index")
                        val index = web.get("index") as Int
                        ensurePhone(index > session.last && index <= session.plan.steps.size &&
                            (session.plan.select || index == session.last + 1),"wrong_step")
                        session.last = index
                        val step = session.plan.steps[index-1]
                        val selected = if (pointed) {
                            ensurePhone(session.plan.select && session.plan.vision != null && step.op == "tap","wrong_step")
                            step.copy(point = PhonePoint(web.get("x") as Int,web.get("y") as Int))
                        } else step
                        if (selected.op == "seek" || selected.op == "seek_up")
                            session.surface.seek(session.plan.app,selected,check)
                        else session.surface.step(session.plan.app,selected,check)
                    }
                    "end" -> {
                        web.exact("phone","session")
                        synchronized(this) { if (active === session) stop() }
                        return reply.put("ok",true)
                    }
                    else -> throw PhoneStop("invalid_phone_plan")
                }
                check()
                val planning = session.plan.select && (command == "start" || command == "inspect")
                val result = !session.plan.select && session.last == session.plan.steps.size
                if (session.plan.vision != null && (planning || result)) {
                    session.frame = UUID.randomUUID().toString()
                    reply.put("frame",session.frame)
                }
                reply.put("ok",true).put("screen",JSONArray(labels.take(48).map { it.take(100) }))
            }
        } catch (e: Exception) {
            synchronized(this) { if (owner != null && active === owner) stop() }
            return reply.put("ok",false).put("error",(e as? PhoneStop)?.reason ?: "phone_unavailable")
        }
    }
}
