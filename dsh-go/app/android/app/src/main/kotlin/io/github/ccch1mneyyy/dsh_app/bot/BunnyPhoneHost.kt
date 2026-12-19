// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import io.github.ccch1mneyyy.dsh_app.phone.a11y.ProtectedPages
import org.json.JSONObject

/** Main-only binding. Install activates an APK-owned declarative package.
 * No downloaded bytecode, exported plugin IPC or guest-controlled intents. */
internal object BunnyPhoneHost {
    private const val PREVIEW = "io.github.ccch1mneyyy.dsh_app.bunny.preview"
    private const val BUNDLED_VERSION = "1.3.0"
    private val gate = PhoneGate(SystemClock::elapsedRealtime)
    @Volatile var service: BunnyPhoneService? = null
        private set
    private val main by lazy { Handler(Looper.getMainLooper()) }
    private fun prefs(c: Context) = c.getSharedPreferences("bunny.phone-use", Context.MODE_PRIVATE)
    private fun enabled(c: Context) = c.packageName == PREVIEW && prefs(c).getBoolean("enabled",false) &&
        prefs(c).contains("installed")
    private fun target(c: Context): String? {
        if (!enabled(c) || service == null) return null
        return prefs(c).getString("app",null)?.takeIf { allowed(c,it) }
    }
    private fun blocked(c: Context) = prefs(c).getStringSet("blocked",emptySet()).orEmpty()

    @Suppress("DEPRECATION")
    private fun supported(c: Context, app: String): Boolean {
        if (app == c.packageName || app in ProtectedPages.packages || app in ProtectedPages.settingsPackages) return false
        return runCatching {
            val pm = c.packageManager
            val component = pm.getLaunchIntentForPackage(app)?.component ?: return false
            val info = pm.getActivityInfo(component,0)
            info.exported && info.packageName == app && !PhoneSafety.protected(info.name.substringAfterLast('.')) &&
                PhoneSafety.allowed(app,info.applicationInfo.loadLabel(pm).toString(),info.loadLabel(pm).toString())
        }.getOrDefault(false)
    }
    private fun allowed(c: Context, app: String) = app !in blocked(c) && supported(c,app)

    @Suppress("DEPRECATION")
    private fun apps(c: Context, all: Boolean): List<Map<String,Any>> {
        val pm = c.packageManager
        val denied = blocked(c)
        val launchers = pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER),0)
            .filter { it.activityInfo.exported }.distinctBy { it.activityInfo.packageName }
            .associate { it.activityInfo.packageName to it.loadLabel(pm).toString().take(80) }
        return (launchers.keys + denied).mapNotNull { app ->
            val label = launchers[app] ?: app
            // Keep removed apps in the user's list so an uninstall cannot silently clear a restriction.
            val locked = app in launchers && (!supported(c,app) || !PhoneSafety.allowed(app,label,label))
            if (!all && (locked || app in denied || app !in launchers)) null
            else mapOf("package" to app,"name" to label,"locked" to locked,"blocked" to (app in denied))
        }.sortedBy { it["name"].toString() }
    }

    fun connected(value: BunnyPhoneService) {
        if (enabled(value)) service = value else value.disableSelf()
    }
    fun disconnected(value: BunnyPhoneService) {
        if (service === value) { service = null; gate.stop() }
    }
    fun stop() = gate.stop()
    fun stop(owner: PhoneSurface) = gate.stop(owner)

    fun capture(c: Context, ref: String, vision: String, cancelled: () -> Boolean): ByteArray? =
        gate.capture(ref,vision,{ target(c) },cancelled)

    fun command(c: Context, request: JSONObject, vision: String?, cancelled: () -> Boolean): JSONObject {
        // Recheck app eligibility per command, not under the lock on every poll.
        val selected = target(c)
        val answer = gate.handle(request, {
            selected?.takeIf { enabled(c) && service != null && prefs(c).getString("app",null) == it && it !in blocked(c) }
        }, { requireNotNull(service).surface() },cancelled,
            vision?.takeIf { service?.canCaptureWindow() == true })
        if (request.optString("phone") == "start" && answer.optBoolean("ok")) {
            main.postDelayed({ gate.expire() },60_100)
        }
        return answer
    }

    // Called by the trusted Flutter UI, never by the model broker.
    fun settings(c: Context, method: String, args: Map<*,*>): Any {
        require(c.packageName == PREVIEW)
        val storage = prefs(c)
        val component = ComponentName(c,BunnyPhoneService::class.java)
        fun switch(on: Boolean) {
            gate.stop()
            if (!on) {
                storage.edit().putBoolean("enabled",false).apply()
                service?.disableSelf()
                service = null
            }
            c.packageManager.setComponentEnabledSetting(component,
                if (on) PackageManager.COMPONENT_ENABLED_STATE_ENABLED else PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
                PackageManager.DONT_KILL_APP)
            if (on) storage.edit().putBoolean("enabled",true).apply()
        }
        when (method) {
            "phoneInstall" -> {
                require(!storage.contains("installed"))
                val raw = c.assets.open("bunny-plugins/phone-use.json").bufferedReader().use { it.readText() }
                val manifest = JSONObject(raw)
                require(manifest.getString("version") == BUNDLED_VERSION && manifest.getInt("schemaVersion") == 1 && manifest.getString("id") == "phone-use" &&
                    manifest.getString("hostBinding") == "android.accessibility.selected-app" &&
                    manifest.getString("tool") == "phone_flow" && manifest.getString("approval") == "once-per-plan" &&
                    manifest.getJSONArray("roles").let { it.length()==1 && it.getString(0)=="task" })
                storage.edit().putString("installed",manifest.getString("version")).putBoolean("enabled",false).apply()
            }
            "phoneUninstall" -> {
                switch(false)
                storage.edit().remove("installed").remove("app").apply()
            }
            "phoneEnable" -> { require(storage.contains("installed")); switch(args["on"] as Boolean) }
            "phoneApps" -> { require(storage.contains("installed")); return apps(c,false) }
            "phoneRestrictions" -> return apps(c,true)
            "phoneBlock" -> {
                val pkg = args["app"] as String
                val deny = args["blocked"] as Boolean
                val current = blocked(c)
                val selected = storage.getString("app",null)
                require(if (deny) supported(c,pkg) else pkg in current)
                val updated = PhoneRestrictions(current,selected).change(pkg,deny)
                val editor = storage.edit().putStringSet("blocked",updated.blocked)
                if (updated.selected != selected) {
                    gate.stop()
                    editor.remove("app")
                }
                editor.apply()
            }
            "phoneSelect" -> {
                val pkg = args["app"] as String
                require(storage.contains("installed") && allowed(c,pkg))
                gate.stop()
                storage.edit().putString("app",pkg).apply()
            }
            "phoneAccess" -> {
                require(enabled(c))
                c.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
            "phoneApprove" -> {
                gate.approve(args["id"] as String,args["question"] as String,requireNotNull(target(c)))
                return true
            }
            "phoneRevoke" -> return gate.revoke(args["id"] as String, args["question"] as String)
            "phoneStop" -> gate.stop()
            "phoneState" -> Unit
            else -> error("unknown_operation")
        }
        return mapOf("blocked" to blocked(c).toList(), "version" to BUNDLED_VERSION.takeIf { storage.contains("installed") }, "enabled" to enabled(c),
            "connected" to (service != null), "busy" to gate.busy(), "app" to storage.getString("app",null)?.takeIf { allowed(c,it) })
    }
}
