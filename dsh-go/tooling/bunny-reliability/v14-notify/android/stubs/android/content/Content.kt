package android.content

import android.content.res.Resources
import fixture.FakeAndroid
import fixture.FakePrefs
import java.io.Serializable

open class Context {
    open val packageName: String get() = FakeAndroid.packageName
    open val applicationContext: Context get() = FakeAndroid.application
    open val resources: Resources get() = FakeAndroid.resources

    open fun getSharedPreferences(name: String, mode: Int): SharedPreferences = FakeAndroid.prefs(name)
    open fun <T> getSystemService(serviceClass: Class<T>): T? = FakeAndroid.service(serviceClass)
    open fun getSystemService(name: String): Any? = null
    open val application: android.app.Application get() = FakeAndroid.application
    open fun startForegroundService(service: Intent) { FakeAndroid.startedServices.add(service) }
    open fun startService(service: Intent) { FakeAndroid.startedServices.add(service) }
    open fun startActivity(intent: Intent) { FakeAndroid.startedActivities.add(intent) }
    companion object {
        const val MODE_PRIVATE = 0
        const val FLAG_ACTIVITY_NEW_TASK = 0x10000000
    }
}

interface SharedPreferences {
    fun getAll(): MutableMap<String, *>
    fun getString(key: String, defValue: String?): String?
    fun getStringSet(key: String, defValues: Set<String>?): Set<String>?
    fun getInt(key: String, defValue: Int): Int
    fun getLong(key: String, defValue: Long): Long
    fun getFloat(key: String, defValue: Float): Float
    fun getBoolean(key: String, defValue: Boolean): Boolean
    fun contains(key: String): Boolean
    fun edit(): Editor
    fun registerOnSharedPreferenceChangeListener(listener: OnSharedPreferenceChangeListener?)
    fun unregisterOnSharedPreferenceChangeListener(listener: OnSharedPreferenceChangeListener?)
    interface OnSharedPreferenceChangeListener
    interface Editor {
        fun putString(key: String, value: String?): Editor
        fun putStringSet(key: String, values: Set<String>?): Editor
        fun putInt(key: String, value: Int): Editor
        fun putLong(key: String, value: Long): Editor
        fun putFloat(key: String, value: Float): Editor
        fun putBoolean(key: String, value: Boolean): Editor
        fun remove(key: String): Editor
        fun clear(): Editor
        fun commit(): Boolean
        fun apply()
    }
}

open class Intent {
    companion object { const val FLAG_ACTIVITY_NEW_TASK = 0x10000000 }
    var action: String? = null
    var targetClass: Class<*>? = null
    var uri: android.net.Uri? = null
    var flags: Int = 0
    constructor()
    constructor(context: Context?, cls: Class<*>?) { targetClass = cls }
    constructor(action: String?, uri: android.net.Uri?) { this.action = action; this.uri = uri }
    constructor(action: String?) { this.action = action }
    fun setAction(action: String?): Intent { this.action = action; return this }
    fun addFlags(flags: Int): Intent { this.flags = this.flags or flags; return this }
    fun setFlags(flags: Int): Intent { this.flags = flags; return this }
    fun getComponent(): Class<*>? = targetClass
}

open class BroadcastReceiver {
    open fun onReceive(context: Context, intent: Intent) {}
    fun goAsync(): PendingResult = PendingResult()
    class PendingResult { fun finish() {} }
}

class ActivityNotFoundException(message: String? = null) : RuntimeException(message)
