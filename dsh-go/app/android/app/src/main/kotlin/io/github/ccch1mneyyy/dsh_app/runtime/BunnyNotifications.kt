// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.runtime

import android.content.Context
import android.os.Handler
import android.os.Looper
import io.github.ccch1mneyyy.dsh_app.MainActivity
import io.github.ccch1mneyyy.dsh_app.notify.ChatNotifier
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
    private val client = OkHttpClient.Builder().proxy(Proxy.NO_PROXY)
        .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
        .callTimeout(5, TimeUnit.SECONDS).build()
    private val labels = mapOf(
        "reminder" to ("定时提醒已到，请查看计划" to "A reminder is due"),
        "missed" to ("工作任务已错过，请重新安排" to "Missed task · reschedule to run"),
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

    private fun poll() {
        val live = BotRuntimeEndpoint.descriptor() ?: return
        val request = Request.Builder().url(live.getValue("baseUrl") + "/bunny/notifications")
            .header("Authorization", "Bearer " + live.getValue("token"))
            .post("{}".toRequestBody("application/json".toMediaType())).build()
        val json = client.newCall(request).execute().use {
            if (!it.isSuccessful) return
            val bytes = it.peekBody(65537).bytes()
            if (bytes.size > 65536) return
            JSONObject(String(bytes, Charsets.UTF_8))
        }
        fun entries(name: String): List<BunnyNotice> {
            val rows = json.getJSONArray(name)
            require(rows.length() <= 64)
            return (0 until rows.length()).mapNotNull {
                val row = rows.getJSONObject(it)
                BunnyNotice(row.getString("sessionId"), row.getString("kind"), row.getString("id"))
                    .takeIf { event -> event.kind in labels && event.session.length in 1..128 &&
                        event.id.length in 1..160 && event.attention == (name == "pending") }
            }
        }
        val events = entries("events")
        val pending = entries("pending")
        ui.post {
            if (!closed && live == BotRuntimeEndpoint.descriptor()) {
                ledger.update(events, pending, MainActivity.inForeground, ::show, ::cancel)
            }
        }
    }

    private fun show(event: BunnyNotice) {
        val label = labels.getValue(event.kind)
        val text = if (app.resources.configuration.locales[0].language == "zh") label.first else label.second
        runCatching {
            notifier.show(ChatNotifier.Post(event.group, event.key, event.attention, "Bunny", text, text,
                event.session, """{"kind":"local","id":"local"}""", "bunny.${event.kind}", event.id))
        }
    }

    private fun cancel(event: BunnyNotice) {
        runCatching { notifier.cancel(event.group, event.key) }
    }

    fun close() {
        closed = true
        worker.shutdownNow()
        client.dispatcher.cancelAll()
        ledger.retire(::cancel)
    }
}
