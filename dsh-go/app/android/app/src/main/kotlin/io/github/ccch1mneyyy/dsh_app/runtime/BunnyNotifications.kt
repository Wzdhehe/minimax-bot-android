// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.runtime
import io.github.ccch1mneyyy.dsh_app.diagnostics.BunnyServiceFacts

import android.content.Context
import android.os.Handler
import android.os.Looper
import io.github.ccch1mneyyy.dsh_app.MainActivity
import io.github.ccch1mneyyy.dsh_app.notify.ChatNotifier
import io.github.ccch1mneyyy.dsh_app.notify.NotifyPlugin
import okhttp3.OkHttpClient
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.net.Proxy
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** Service owned. Flutter pages may be absent or paused. */
internal class BunnyNotifications(private val app: Context) {
    private val ui = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadScheduledExecutor()
    private val notifier = ChatNotifier(app)
    private val ledger = BunnyNoticeLedger()
    private val history=app.getSharedPreferences("bunny_delivery_v1",Context.MODE_PRIVATE)
    private fun encode(events:Set<BunnyNotice>)=events.map {
        org.json.JSONArray(listOf(it.session,it.kind,it.id)).toString()
    }.toSet()
    private fun decode(key:String)=history.getStringSet(key,emptySet()).orEmpty().mapNotNull{
        runCatching{
            val a=org.json.JSONArray(it)
            BunnyNotice(a.getString(0),a.getString(1),a.getString(2))
        }.getOrNull()
    }.toSet()
    private fun persist(){
        val done=encode(ledger.delivered())
        val shown=encode(ledger.displayed())
        if(done!=history.getStringSet("seen",emptySet()) || shown!=history.getStringSet("posted",emptySet()))
            history.edit().putStringSet("seen",done).putStringSet("posted",shown).apply()
    }
    init { ledger.restore(decode("seen"),decode("posted")) }
    private val preferences = BunnyNoticePreferences(app)
    private val client = OkHttpClient.Builder().proxy(Proxy.NO_PROXY)
        .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
        .callTimeout(5, TimeUnit.SECONDS).build()
    private val labels = mapOf(
        "reminder" to ("定时提醒已到，请查看计划" to "A reminder is due"),
        "missed" to ("工作任务已错过，请重新安排" to "Missed task · reschedule to run"),
        "scheduleUnknown" to ("定时任务派发结果待核对" to "Check scheduled task status"),
        "scheduleFailed" to ("定时任务派发失败" to "Scheduled work could not start"),
        "completed" to ("工作任务已完成" to "Task completed"),
        "failed" to ("工作任务失败" to "Task failed"),
        "ask" to ("工作任务等你回答" to "A task needs your answer"),
        "permission" to ("工作任务需要审批" to "A task needs approval"),
        "mainAsk" to ("Bunny 等你回答" to "Bunny needs your answer"),
        "mainPermission" to ("Bunny 需要审批" to "Bunny needs approval"),
        "chat" to ("Bunny 有新回复" to "Bunny replied"),
    )
    @Volatile private var closed = false

    fun start() {
        worker.scheduleWithFixedDelay({
            try { poll() } catch (_: Exception) { /* retry reads only, never an action */ }
        }, 1, 5, TimeUnit.SECONDS)
    }

    fun poll(wake:Boolean=false) {
        val live = BotRuntimeEndpoint.descriptor() ?: return
        BunnyServiceFacts.noticePolls.incrementAndGet()
        val request = Request.Builder().url(live.getValue("baseUrl") + "/bunny/notifications")
            .header("Authorization", "Bearer " + live.getValue("token"))
            .post(JSONObject().put("online",BunnyBackground.online(app)).put("wake",wake).toString().toRequestBody("application/json".toMediaType())).build()
        val json = client.newCall(request).execute().use {
            if (!it.isSuccessful) return
            val bytes = it.peekBody(1048577).bytes()
            if (bytes.size > 1048576) return
            JSONObject(String(bytes, Charsets.UTF_8))
        }
        if(closed || live!=BotRuntimeEndpoint.descriptor())return
        json.optJSONObject("wake")?.let {
            BunnyBackground.sync(app,BunnyWakePlan(it.optLong("nextAtMs"),it.optLong("networkAtMs"),it.optBoolean("active")))
        }
        fun entries(name: String): List<BunnyNotice> {
            val rows = json.getJSONArray(name)
            return (0 until minOf(rows.length(), 2048)).mapNotNull {
                val row = rows.optJSONObject(it) ?: return@mapNotNull null
                val session = row.opt("sessionId") as? String ?: return@mapNotNull null
                val kind = row.opt("kind") as? String ?: return@mapNotNull null
                val id = row.opt("id") as? String ?: return@mapNotNull null
                BunnyNotice(session, kind, id)
                    .takeIf { event -> event.kind in labels && event.session.length in 1..128 &&
                        event.id.length in 1..160 && event.attention == (name == "pending") }
            }
        }
        val events = entries("events")
        val pending = entries("pending")
        ui.post {
            if (!closed && live == BotRuntimeEndpoint.descriptor()) {
                val changed = ledger.update(events, pending, MainActivity.inForeground,
                    show = { event -> if (!show(event)) ledger.retry(event) },
                    cancel = ::cancel,
                    muted = preferences.muted(),
                    inApp = { event ->
                        event.category != "schedule" ||
                            NotifyPlugin.foregroundSchedule(event.session, event.kind, event.id)
                    })
                if (changed) persist()
            }
        }
    }

    private fun show(event: BunnyNotice): Boolean {
        val label = labels.getValue(event.kind)
        val text = if (app.resources.configuration.locales[0].language == "zh") label.first else label.second
        return runCatching {
            val status = notifier.status()
            val channel = if (event.attention) "attention" else "done"
            if (status["enabled"] != true || status[channel] != true) return false
            notifier.show(ChatNotifier.Post(event.group, event.key, event.attention, "Bunny", text, text,
                event.session, """{"kind":"local","id":"local"}""", "bunny.${event.kind}", event.id))
        }.isSuccess
    }

    private fun cancel(event: BunnyNotice) {
        runCatching { notifier.cancel(event.group, event.key) }
    }

    fun close(retire:Boolean=true) {
        closed = true
        worker.shutdownNow()
        client.dispatcher.cancelAll()
        if(retire){
            val completed=ledger.delivered().filterNot{it.attention}.toSet()
            ledger.retire(::cancel)
            ledger.restore(completed,emptySet())
            persist()
        }
    }
}
