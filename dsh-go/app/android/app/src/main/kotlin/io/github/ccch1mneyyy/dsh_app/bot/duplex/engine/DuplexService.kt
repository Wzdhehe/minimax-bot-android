// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot.duplex.engine

import android.Manifest
import android.app.*
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.*
import java.util.UUID

/** Arm from a visible user gesture. Does not open a socket or microphone.
 * After switching to the authorized target the controller calls Ticket.begin once. */
internal class DuplexService : Service() {
    internal class Ticket internal constructor(private val ready: (Ticket) -> Unit, private val lost: () -> Unit) {
        internal val id = UUID.randomUUID().toString()
        internal var service: DuplexService? = null
        private var engine: OmniEngine? = null
        var keepAlive = false
        fun ready() = owner === this && service != null && engine == null
        fun microphone(enabled: Boolean) { engine?.microphone(enabled) }
        private val expiry = Runnable { cancel() }

        internal fun arm() {
            main.removeCallbacks(expiry)
            if (owner === this) main.postDelayed(expiry, 30000)
        }
        internal fun attached(s: DuplexService) {
            service = s
            ready(this)
        }

        fun begin(grant: WindowGrant, setup: Setup, key: String, events: Events): Duplex {
            check(Looper.myLooper() == Looper.getMainLooper() && owner === this && engine == null)
            val s = requireNotNull(service)
            try {
                check(grant.valid())
                lateinit var connection: OmniEngine
                val target = object : Events by events {
                    override fun state(value: Stats) {
                        if (value.phase == Phase.CLOSED) main.post {
                            if (owner !== this@Ticket || engine !== connection) return@post
                            engine = null
                            if (keepAlive && value.terminal in setOf("timeout","context_exhausted","disconnected")) arm()
                            else release()
                        }
                        events.state(value)
                    }
                }
                connection = OmniEngine(setup, key, NativeMedia(s, grant), target)
                engine = connection
                main.removeCallbacks(expiry)
                connection.connect()
                return connection
            } catch (failure: Exception) {
                cancel()
                throw failure
            }
        }

        fun cancel() {
            check(Looper.myLooper() == Looper.getMainLooper())
            if (owner !== this) return
            val active = engine
            try { active?.stop("revoked") } finally { release() }
            if (active == null) lost()
        }

        private fun release() {
            if (owner !== this) return
            main.removeCallbacks(expiry)
            owner = null
            engine = null
            service?.stopForeground(STOP_FOREGROUND_REMOVE)
            service?.stopSelf()
            service = null
        }
    }

    companion object {
        private val main = Handler(Looper.getMainLooper())
        private var owner: Ticket? = null
        fun userStart(activity: Activity, ready: (Ticket) -> Unit, lost: () -> Unit): Ticket {
            check(Looper.myLooper() == Looper.getMainLooper() && owner == null)
            check(Build.VERSION.SDK_INT >= 34 && activity.hasWindowFocus() && !activity.isFinishing)
            check(activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED)
            val ticket = Ticket(ready, lost)
            owner = ticket
            ticket.arm()
            try {
                checkNotNull(activity.startForegroundService(Intent(activity, DuplexService::class.java)
                    .setAction(ticket.id)))
            } catch (_: RuntimeException) { ticket.cancel() }
            return ticket
        }
    }

    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val ticket = owner
        if (ticket == null) stopSelf(startId)
        else if (intent?.action == "end." + ticket.id) ticket.cancel()
        else if (intent?.action == ticket.id && ticket.service == null) {
            try {
                val channel = "bunny.duplex"
                val zh = resources.configuration.locales[0].language == "zh"
                val title = if (zh) "Bunny · 全双工语音与窗口共享" else "Bunny · Duplex voice and window sharing"
                getSystemService(NotificationManager::class.java)!!.createNotificationChannel(
                    NotificationChannel(channel, title, NotificationManager.IMPORTANCE_LOW))
                val stop = PendingIntent.getService(this, 0, Intent(this, DuplexService::class.java)
                    .setAction("end." + ticket.id), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_ONE_SHOT)
                val notification = Notification.Builder(this, channel)
                    .setSmallIcon(android.R.drawable.ic_btn_speak_now).setContentTitle(title)
                    .addAction(Notification.Action.Builder(null, if (zh) "结束" else "End", stop).build())
                    .setOngoing(true).build()
                startForeground(19055, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
                ticket.attached(this)
            } catch (_: Exception) {
                ticket.cancel()
                stopSelf(startId)
            }
        }
        return START_NOT_STICKY
    }

    override fun onTaskRemoved(rootIntent: Intent?) { owner?.takeIf { it.service === this }?.cancel() }
    override fun onDestroy() {
        owner?.takeIf { it.service === this }?.cancel()
        super.onDestroy()
    }
}
