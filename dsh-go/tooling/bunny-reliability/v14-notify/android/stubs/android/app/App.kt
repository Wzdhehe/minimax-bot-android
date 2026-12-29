package android.app

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.os.IBinder
import fixture.FakeAndroid

open class Activity : Context()

open class Application : Context() {
    val lifecycleCallbacks = mutableListOf<ActivityLifecycleCallbacks>()
    fun registerActivityLifecycleCallbacks(callback: ActivityLifecycleCallbacks) { lifecycleCallbacks.add(callback) }
    fun unregisterActivityLifecycleCallbacks(callback: ActivityLifecycleCallbacks) { lifecycleCallbacks.remove(callback) }
    interface ActivityLifecycleCallbacks {
        fun onActivityCreated(activity: Activity, savedInstanceState: android.os.Bundle?)
        fun onActivityStarted(activity: Activity)
        fun onActivityResumed(activity: Activity)
        fun onActivityPaused(activity: Activity)
        fun onActivityStopped(activity: Activity)
        fun onActivitySaveInstanceState(activity: Activity, outState: android.os.Bundle)
        fun onActivityDestroyed(activity: Activity)
    }
    fun dispatchResume(activity: Activity) { lifecycleCallbacks.toList().forEach { it.onActivityResumed(activity) } }
    fun dispatchPause(activity: Activity) { lifecycleCallbacks.toList().forEach { it.onActivityPaused(activity) } }
}

open class Service : Context() {
    val START_STICKY = 1
    val START_NOT_STICKY = 2
    val STOP_FOREGROUND_REMOVE = 1
    var foregroundId: Int? = null
    var foregroundNotification: Notification? = null
    var foregroundType: Int? = null
    var foregroundCount = 0
    var stopForegroundFlags: Int? = null
    var stopSelfCount = 0
    open fun onCreate() {}
    open fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int = START_NOT_STICKY
    open fun onBind(intent: Intent?): IBinder? = null
    open fun onDestroy() {}
    fun stopSelf() { stopSelfCount++ }
    fun stopSelf(startId: Int) { stopSelfCount++ }
    fun startForeground(id: Int, notification: Notification) { foregroundId = id; foregroundNotification = notification; foregroundCount++ }
    fun startForeground(id: Int, notification: Notification, type: Int) { foregroundId = id; foregroundNotification = notification; foregroundType = type; foregroundCount++ }
    fun stopForeground(flags: Int) { stopForegroundFlags = flags }
}

open class PendingIntent private constructor(
    val kind: String, val requestCode: Int, val action: String?, val targetClass: Class<*>?
) {
    var flags: Int = 0
    var scheduledType: Int? = null
    var scheduledAt: Long? = null
    var scheduledExact: Boolean? = null
    fun recordSchedule(type: Int, at: Long, exact: Boolean) { scheduledType = type; scheduledAt = at; scheduledExact = exact }
    override fun equals(other: Any?): Boolean = other is PendingIntent &&
        kind == other.kind && requestCode == other.requestCode && action == other.action && targetClass == other.targetClass
    override fun hashCode(): Int = listOf(kind, requestCode, action, targetClass).hashCode()
    override fun toString(): String = "PendingIntent($kind,$requestCode,$action)"
    companion object {
        const val FLAG_IMMUTABLE = 1 shl 26
        const val FLAG_UPDATE_CURRENT = 1 shl 27
        fun getBroadcast(context: Context, requestCode: Int, intent: Intent, flags: Int) =
            PendingIntent("broadcast", requestCode, intent.action, intent.targetClass).also { it.flags = flags }
        fun getActivity(context: Context, requestCode: Int, intent: Intent, flags: Int) =
            PendingIntent("activity", requestCode, intent.action, intent.targetClass).also { it.flags = flags }
        fun getService(context: Context, requestCode: Int, intent: Intent, flags: Int) =
            PendingIntent("service", requestCode, intent.action, intent.targetClass).also { it.flags = flags }
    }
}

open class AlarmManager {
    companion object { const val RTC_WAKEUP = 1 }
    open fun canScheduleExactAlarms(): Boolean = false
    open fun setExactAndAllowWhileIdle(type: Int, triggerAtMillis: Long, operation: PendingIntent) {}
    open fun setAndAllowWhileIdle(type: Int, triggerAtMillis: Long, operation: PendingIntent) {}
    open fun cancel(operation: PendingIntent) {}
}

class NotificationChannel(val id: String, val name: CharSequence?, val importance: Int)

open class Notification {
    class Action(val title: CharSequence?) {
        class Builder(private val icon: Any?, private val title: CharSequence?, private val intent: PendingIntent?) {
            fun build(): Action = Action(title)
        }
    }
    class Builder(context: Context, channelId: String) {
        var title: CharSequence? = null
        var text: CharSequence? = null
        fun setSmallIcon(icon: Int): Builder = this
        fun setContentTitle(title: CharSequence?): Builder { this.title = title; return this }
        fun setContentText(text: CharSequence?): Builder { this.text = text; return this }
        fun setContentIntent(intent: PendingIntent?): Builder = this
        fun setOngoing(value: Boolean): Builder = this
        fun addAction(action: Action): Builder = this
        fun build(): Notification = Notification()
    }
}

open class NotificationManager {
    companion object {
        const val IMPORTANCE_LOW = 2
        const val IMPORTANCE_DEFAULT = 3
        const val IMPORTANCE_NONE = 0
    }
    val channels = LinkedHashMap<String, NotificationChannel>()
    val posted = mutableListOf<Pair<Int, Notification>>()
    var enabled = true
    open fun createNotificationChannel(channel: NotificationChannel) { channels[channel.id] = channel }
    open fun getNotificationChannel(id: String): NotificationChannel? = channels[id]
    open fun notify(id: Int, notification: Notification) { posted.add(id to notification) }
    open fun areNotificationsEnabled(): Boolean = enabled
}

open class ActivityManager {
    var isBackgroundRestricted: Boolean = false
}

open class KeyguardManager { var isKeyguardLocked: Boolean = false }
