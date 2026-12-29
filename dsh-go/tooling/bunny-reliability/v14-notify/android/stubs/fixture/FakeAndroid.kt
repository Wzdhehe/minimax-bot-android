package fixture

import android.app.AlarmManager
import android.app.Application
import android.app.Notification
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.os.Build
import android.os.SystemClock
import androidx.work.WorkManager

/** Test-only Android process boundary. It models only what the product uses. */
object FakeAndroid {
    var packageName: String = "io.github.ccch1mneyyy.dsh_app.bunny.preview"
    lateinit var application: Application
    val resources = android.content.res.Resources()
    val prefs = LinkedHashMap<String, FakePrefs>()
    val services = LinkedHashMap<Class<*>, Any>()
    val workManager = WorkManagerFixture()
    val alarm = AlarmManagerFixture()
    val startedServices = mutableListOf<Intent>()
    val startedActivities = mutableListOf<Intent>()
    var foregroundThread: Thread? = null

    fun reset() {
        packageName = "io.github.ccch1mneyyy.dsh_app.bunny.preview"
        prefs.clear()
        services.clear()
        workManager.reset()
        alarm.reset()
        startedServices.clear()
        startedActivities.clear()
        Build.VERSION.SDK_INT = 35
        Build.MANUFACTURER = "fixture"
        SystemClock.elapsed = 100_000L
        resources.configuration.locales = android.content.res.LocaleList(listOf(java.util.Locale.SIMPLIFIED_CHINESE))
        application = Application()
        registerDefaultServices()
    }

    fun registerDefaultServices() {
        services[android.net.ConnectivityManager::class.java] = android.net.ConnectivityManager()
        services[android.app.AlarmManager::class.java] = alarm
        services[android.os.PowerManager::class.java] = android.os.PowerManager()
        services[android.app.ActivityManager::class.java] = android.app.ActivityManager()
        services[android.app.NotificationManager::class.java] = android.app.NotificationManager()
    }

    fun prefs(name: String): FakePrefs = prefs.getOrPut(name) { FakePrefs(name) }

    @Suppress("UNCHECKED_CAST")
    fun <T> service(cls: Class<T>): T? = services[cls] as? T

    /** Flush all pending apply() writes to disk, as the framework does at a safe point. */
    fun flush() {
        prefs.values.forEach { it.flush() }
    }

    /** Simulate abrupt process death before apply() reaches disk. */
    fun crashBeforeFlush() {
        prefs.values.forEach { it.crashBeforeFlush() }
    }
}

class FakePrefs(val name: String) : SharedPreferences {
    private val memory = LinkedHashMap<String, Any?>()
    private val disk = LinkedHashMap<String, Any?>()
    private val pending = LinkedHashMap<String, Any?>()

    override fun getAll(): MutableMap<String, *> = LinkedHashMap(memory)
    override fun getString(key: String, defValue: String?): String? = (memory[key] as? String) ?: defValue
    @Suppress("UNCHECKED_CAST")
    override fun getStringSet(key: String, defValues: Set<String>?): Set<String>? =
        (memory[key] as? Set<String>)?.toSet() ?: defValues
    override fun getInt(key: String, defValue: Int): Int = (memory[key] as? Int) ?: defValue
    override fun getLong(key: String, defValue: Long): Long = (memory[key] as? Long) ?: defValue
    override fun getFloat(key: String, defValue: Float): Float = (memory[key] as? Float) ?: defValue
    override fun getBoolean(key: String, defValue: Boolean): Boolean = (memory[key] as? Boolean) ?: defValue
    override fun contains(key: String): Boolean = memory.containsKey(key)
    override fun registerOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) {}
    override fun unregisterOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) {}

    override fun edit(): SharedPreferences.Editor = object : SharedPreferences.Editor {
        private val changes = LinkedHashMap<String, Any?>()
        private val removals = LinkedHashSet<String>()
        private var clear = false
        override fun putString(key: String, value: String?): SharedPreferences.Editor { changes[key] = value; return this }
        override fun putStringSet(key: String, values: Set<String>?): SharedPreferences.Editor {
            changes[key] = values?.toSet(); return this
        }
        override fun putInt(key: String, value: Int): SharedPreferences.Editor { changes[key] = value; return this }
        override fun putLong(key: String, value: Long): SharedPreferences.Editor { changes[key] = value; return this }
        override fun putFloat(key: String, value: Float): SharedPreferences.Editor { changes[key] = value; return this }
        override fun putBoolean(key: String, value: Boolean): SharedPreferences.Editor { changes[key] = value; return this }
        override fun remove(key: String): SharedPreferences.Editor { removals.add(key); changes.remove(key); return this }
        override fun clear(): SharedPreferences.Editor { clear = true; changes.clear(); removals.clear(); return this }
        override fun commit(): Boolean {
            synchronized(FakePrefs@this) {
                if (clear) { memory.clear(); disk.clear() }
                removals.forEach { memory.remove(it); disk.remove(it) }
                changes.forEach { (k, v) -> memory[k] = v; disk[k] = v; pending.remove(k) }
            }
            return true
        }
        override fun apply() {
            synchronized(FakePrefs@this) {
                if (clear) { memory.clear(); pending.clear() }
                removals.forEach { memory.remove(it); pending[it] = null }
                changes.forEach { (k, v) -> memory[k] = v; pending[k] = v }
            }
        }
    }

    fun flush() {
        synchronized(this) {
            pending.forEach { (k, v) -> if (v == null) disk.remove(k) else disk[k] = v }
            pending.clear()
        }
    }

    fun crashBeforeFlush() {
        synchronized(this) {
            pending.clear()
            memory.clear()
            memory.putAll(disk)
        }
    }
}

class AlarmManagerFixture : AlarmManager() {
    data class Entry(val type: Int, val at: Long, val intent: PendingIntent, val exact: Boolean)
    val scheduled = mutableListOf<Entry>()
    val cancels = mutableListOf<PendingIntent>()
    var exactAllowed = false
    var throwOnExact = false
    override fun canScheduleExactAlarms(): Boolean = exactAllowed
    override fun setExactAndAllowWhileIdle(type: Int, triggerAtMillis: Long, operation: PendingIntent) {
        if (throwOnExact) throw SecurityException("fixture")
        operation.recordSchedule(type, triggerAtMillis, exact = true)
        scheduled.removeAll { it.intent == operation }
        scheduled.add(Entry(type, triggerAtMillis, operation, true))
    }
    override fun setAndAllowWhileIdle(type: Int, triggerAtMillis: Long, operation: PendingIntent) {
        operation.recordSchedule(type, triggerAtMillis, exact = false)
        scheduled.removeAll { it.intent == operation }
        scheduled.add(Entry(type, triggerAtMillis, operation, false))
    }
    override fun cancel(operation: PendingIntent) {
        cancels.add(operation)
        scheduled.removeAll { it.intent == operation }
    }
    fun reset() { scheduled.clear(); cancels.clear(); exactAllowed = false; throwOnExact = false }
}

class WorkManagerFixture : WorkManager() {
    data class Enqueued(val name: String?, val policy: String, val request: androidx.work.WorkRequest, val periodic: Boolean)
    val enqueued = mutableListOf<Enqueued>()
    val newEnqueued = mutableListOf<Enqueued>()
    val cancelled = mutableListOf<String>()
    private val active = LinkedHashMap<String, androidx.work.WorkRequest>()
    private val activePeriodic = LinkedHashMap<String, androidx.work.PeriodicWorkRequest>()
    val operations = mutableListOf<String>()

    override fun cancelUniqueWork(name: String) {
        cancelled.add(name)
        active.remove(name)
        activePeriodic.remove(name)
    }

    override fun enqueueUniqueWork(name: String, policy: androidx.work.ExistingWorkPolicy, request: androidx.work.OneTimeWorkRequest): androidx.work.Operation {
        enqueued.add(Enqueued(name, policy.name, request, false))
        if (policy == androidx.work.ExistingWorkPolicy.KEEP && active.containsKey(name)) return androidx.work.Operation()
        active[name] = request
        newEnqueued.add(Enqueued(name, policy.name, request, false))
        return androidx.work.Operation()
    }

    override fun enqueueUniquePeriodicWork(name: String, policy: androidx.work.ExistingPeriodicWorkPolicy, request: androidx.work.PeriodicWorkRequest): androidx.work.Operation {
        enqueued.add(Enqueued(name, policy.name, request, true))
        if (policy == androidx.work.ExistingPeriodicWorkPolicy.KEEP && activePeriodic.containsKey(name)) return androidx.work.Operation()
        activePeriodic[name] = request
        newEnqueued.add(Enqueued(name, policy.name, request, true))
        return androidx.work.Operation()
    }

    fun reset() { enqueued.clear(); newEnqueued.clear(); cancelled.clear(); active.clear(); activePeriodic.clear(); operations.clear() }
    fun active(name: String): androidx.work.WorkRequest? = active[name] ?: activePeriodic[name]
    fun finish(name: String) { active.remove(name) }
}
