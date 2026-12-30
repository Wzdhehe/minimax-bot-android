// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import android.app.*
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.Looper
import java.util.UUID

/** Main process only. No audio, credentials or executable work in the Intent.
 * A service restart cannot restore a touch. All lease transitions run on main. */
class SkydiveMicService : Service() {
    internal class Lease(private val lost: () -> Unit) {
        private val ticket = UUID.randomUUID().toString()
        private val main = Handler(Looper.getMainLooper())
        private var ready: (() -> Unit)? = null
        private var service: SkydiveMicService? = null
        private val timeout = Runnable { fail() }

        fun acquire(ctx: Context, onReady: () -> Unit) {
            if (owner != null && owner !== this) return lost()
            if (service != null) {
                main.removeCallbacks(timeout)
                onReady()
                return
            }
            if (owner === this) return lost()
            owner = this
            ready = onReady
            main.postDelayed(timeout, 4000)
            try {
                ctx.startForegroundService(Intent(ctx, SkydiveMicService::class.java).setAction(ticket))
                    ?: fail()
            } catch (_: RuntimeException) {
                fail()
            }
        }

        fun expireUnused() {
            main.postDelayed(timeout, 15000)
        }

        fun matches(action: String?) = ticket == action
        fun attach(s: SkydiveMicService) {
            main.removeCallbacks(timeout)
            service = s
            val callback = ready
            ready = null
            callback?.invoke()
        }

        fun close() {
            main.removeCallbacks(timeout)
            if (owner !== this) return
            owner = null
            ready = null
            val s = service
            service = null
            s?.stopForeground(STOP_FOREGROUND_REMOVE)
            s?.stopSelf()
        }

        fun fail() {
            if (owner !== this) return
            close()
            lost()
        }

        fun destroyed(s: SkydiveMicService) {
            if (s === service) {
                service = null
                fail()
            }
        }
    }

    override fun onBind(intent: Intent?) = null
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val lease = owner
        if (lease == null || !lease.matches(intent?.action)) {
            if (lease == null) stopSelf(startId)
            return START_NOT_STICKY
        }
        try {
            val label = if (resources.configuration.locales[0].language == "zh")
                "Skydive · 按住说话" else "Skydive · Hold to talk"
            requireNotNull(getSystemService(NotificationManager::class.java)).createNotificationChannel(
                NotificationChannel(CHANNEL, label, NotificationManager.IMPORTANCE_LOW))
            val notification = Notification.Builder(this, CHANNEL).setSmallIcon(android.R.drawable.ic_btn_speak_now)
                .setContentTitle(label).setOngoing(true).setOnlyAlertOnce(true).build()
            if (Build.VERSION.SDK_INT >= 30) {
                startForeground(18073, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
            } else startForeground(18073, notification)
        } catch (_: RuntimeException) {
            stopSelf(startId)
            lease.fail()
            return START_NOT_STICKY
        }
        lease.attach(this)
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        owner?.destroyed(this)
        super.onDestroy()
    }

    private companion object {
        const val CHANNEL = "skydive.hold"
        var owner: Lease? = null
    }
}
