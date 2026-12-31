package android.content

import android.app.KeyguardManager
import android.content.pm.PackageManager
import android.os.UserManager

open class Context {
    open val packageName: String = "io.github.ccch1mneyyy.dsh_app.bunny.preview"
    var permissionGranted: Boolean = true
    val packageManager = PackageManager()
    val keyguard = KeyguardManager()
    val userManager = UserManager()
    var launchedIntent: Intent? = null
    var startedActivities: Int = 0

    open fun checkSelfPermission(permission: String): Int =
        if (permissionGranted) PackageManager.PERMISSION_GRANTED else PackageManager.PERMISSION_DENIED

    @Suppress("UNCHECKED_CAST")
    open fun <T> getSystemService(cls: Class<T>): T? = when (cls) {
        KeyguardManager::class.java -> keyguard as T
        UserManager::class.java -> userManager as T
        else -> null
    }

    open fun startActivity(intent: Intent) {
        startedActivities++
        launchedIntent = intent
    }

    open fun getSharedPreferences(name: String, mode: Int): Any? = null
}

class Intent(var action: String? = null) {
    var flags: Int = 0
    fun addFlags(flags: Int): Intent {
        this.flags = this.flags or flags
        return this
    }

    companion object {
        const val ACTION_SCREEN_OFF = "android.intent.action.SCREEN_OFF"
        const val FLAG_ACTIVITY_NEW_TASK = 0x10000000
    }
}

class IntentFilter(vararg val actions: String)

open class BroadcastReceiver {
    open fun onReceive(context: Context, intent: Intent) {}
}
