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
import java.util.concurrent.FutureTask
import java.util.concurrent.atomic.AtomicReference
import java.util.concurrent.TimeUnit

/** Service owned. Flutter pages may be absent or paused. */
internal class BunnyNotifications(private val app: Context, private val owner:String?=null) {
    companion object {
        private val service=AtomicReference<BunnyPollLoop?>()
        fun wakeAndConfirm()=service.get()?.wakeAndConfirm()
        fun signal(clock:Boolean=false)=service.get()?.signal(clock)
    }
    private val ui = Handler(Looper.getMainLooper())
    private val loop=if(owner==null) BunnyPollLoop(::poll) else null
    private val notifier = ChatNotifier(app)
    // Only the main looper mutates delivery state. Load on first use so a
    // Worker finishing just before the FGS takes over is included.
    private val ledger by lazy { BunnyNoticeLedger().also { it.restore(decode("seen"),decode("posted")) } }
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

    // Polls are serial per reader. Never infer an empty delivery history on
    // startup or takeover: the first snapshot must reconcile persisted posts.
    // Only retain a bounded, already-consumed ID list with no system posts
    // to retract. Null means unknown, including after a rejected UI handoff.
    private var settledEvents: List<BunnyNotice>? = null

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
    @Volatile private var activeCall:okhttp3.Call?=null
    @Volatile private var closed = false

    fun start() {
        val reader=requireNotNull(loop)
        reader.start()
        service.set(reader)
    }

    private fun current() = !closed && BunnyBackground.enabled(app) &&
        (owner==null || BotRuntimeManager.ownsWake(owner))

    fun poll(wake:Boolean):BunnySnapshot? {
        if(!current())return null
        val live = BotRuntimeEndpoint.descriptor() ?: return null
        BunnyServiceFacts.noticePolls.incrementAndGet()
        val request = Request.Builder().url(live.getValue("baseUrl") + "/bunny/notifications")
            .header("Authorization", "Bearer " + live.getValue("token"))
            .post(JSONObject().put("online",BunnyBackground.online(app)).put("wake",wake).toString().toRequestBody("application/json".toMediaType())).build()
        val call=client.newCall(request)
        activeCall=call
        val json = try {
            if(!current())return null
            call.execute().use {
                if (!it.isSuccessful) return null
                val bytes = it.peekBody(1048577).bytes()
                if (bytes.size > 1048576) return null
                JSONObject(String(bytes, Charsets.UTF_8))
            }
        } finally { activeCall=null }
        if(!current() || live!=BotRuntimeEndpoint.descriptor())return null
        val wakeState=json.getJSONObject("wake")
        val deadlines=mutableMapOf<BunnyNotice,Long>()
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
                    ?.also { if(it.attention) {
                        val expiry=row.optLong("expiresAtMs")
                        if(expiry>0)deadlines[it]=expiry
                    } }
            }
        }
        val events = entries("events")
        val pending = entries("pending")
        val plan=BunnyWakePlan(wakeState.optLong("nextAtMs"),wakeState.optLong("networkAtMs"),
            wakeState.optBoolean("active"))
        val snapshot = if(pending.isEmpty() && events==settledEvents) {
            BunnySnapshot(plan,false,false)
        } else {
            // A rejected post, timeout or late publication requires reconciliation.
            settledEvents=null
            val (result,settled)=deliver(live,events,pending,deadlines,plan) ?: return null
            if(settled) settledEvents=events
            result
        }
        if(!current() || live!=BotRuntimeEndpoint.descriptor())return null
        BunnyBackground.sync(app,snapshot.plan)
        return snapshot
    }

    private fun deliver(live:Map<String,String>,events:List<BunnyNotice>,pending:List<BunnyNotice>,
                        deadlines:Map<BunnyNotice,Long>,plan:BunnyWakePlan):Pair<BunnySnapshot,Boolean>? {
        // Never acknowledge a wake or let the Worker stop its runtime while
        // publication is merely queued. A cancelled callback cannot post later.
        val delivery=FutureTask {
            if(!current() || live!=BotRuntimeEndpoint.descriptor())return@FutureTask null
            val now=System.currentTimeMillis()
            val valid=pending.filter { (deadlines[it] ?: Long.MAX_VALUE)>now }
            val before=ledger.delivered()
            val posted=ledger.postedCount
            var blocked=false
            val status by lazy { notifier.status() }
            ledger.update(events, valid, MainActivity.inForeground,
                show = { event ->
                    if(!runCatching { show(event,status,deadlines[event]) }.getOrDefault(false)){
                        blocked=true
                        ledger.retry(event)
                    }
                }, cancel = ::cancel, muted = preferences.muted(),
                inApp = { event -> event.category!="schedule" ||
                    NotifyPlugin.foregroundSchedule(event.session,event.kind,event.id) })
            val delivered=ledger.delivered()
            val changed=before!=delivered || posted!=ledger.postedCount
            if(changed) persist()
            val next=plan.copy(recheck=blocked || valid.any { it !in deadlines })
                .withExpiry(valid.mapNotNull { deadlines[it] }.minOrNull())
            val settled=pending.isEmpty() && ledger.postedCount==0 && events.all { it in delivered }
            BunnySnapshot(next,changed,valid.isNotEmpty()) to settled
        }
        if(!ui.post(delivery))return null
        return try { delivery.get(5,TimeUnit.SECONDS) } finally {
            delivery.cancel(false)
            ui.removeCallbacks(delivery)
        }
    }

    private fun show(event: BunnyNotice,status:Map<String,Any>,expiry:Long?): Boolean {
        val label = labels.getValue(event.kind)
        val text = if (app.resources.configuration.locales[0].language == "zh") label.first else label.second
        return runCatching {
            val channel = if (event.attention) "attention" else "done"
            if (status["enabled"] != true || status[channel] != true) return false
            notifier.show(ChatNotifier.Post(event.group, event.key, event.attention, "Bunny", text, text,
                event.session, """{"kind":"local","id":"local"}""", "bunny.${event.kind}", event.id,expiresAtMs=expiry))
        }.isSuccess
    }

    private fun cancel(event: BunnyNotice) {
        runCatching { notifier.cancel(event.group, event.key) }
    }

    fun close(retire:Boolean=true) {
        closed = true
        loop?.let { service.compareAndSet(it,null); it.close() }
        activeCall?.cancel()
        client.connectionPool.evictAll()
        if(retire){
            val completed=ledger.delivered().filterNot{it.attention}.toSet()
            ledger.retire(::cancel)
            ledger.restore(completed,emptySet())
            persist()
        }
    }
}
