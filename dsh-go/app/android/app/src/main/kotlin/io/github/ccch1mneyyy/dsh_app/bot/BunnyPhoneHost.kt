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
    fun pointerDuration(c: Context): Long {
        val storage = prefs(c)
        return PhoneTrace.duration(storage.getBoolean("pointerAnimation", true), storage.getInt("pointerSpeed", 100))
    }

    private fun prefs(c: Context) = c.getSharedPreferences("bunny.phone-use", Context.MODE_PRIVATE)
    private fun enabled(c: Context) = c.packageName == PREVIEW && prefs(c).getBoolean("enabled",false) &&
        prefs(c).contains("installed")
    fun canOpen(c: Context) = enabled(c) && service === c

    // Only the trusted active overlay follows the foreground. Ordinary task
    // Phone Use retains its selected-app and explicit allow-list contract.
    fun skyEligible(c: Context, app: String) =
        canOpen(c) && PhoneScope.skydive(app, blocked(c), supported(c, app))

    fun target(c: Context): String? {
        if (!enabled(c) || service == null) return null
        if (SkydiveBridge.opened) return SkydiveBridge.page()?.app?.takeIf { inScope(c,it) }
        return prefs(c).getString("app",null)?.takeIf { allowed(c,it) }
    }
    private fun permitted(c: Context) = prefs(c).getStringSet("permitted",emptySet()).orEmpty()
    fun inScope(c: Context, app: String) = enabled(c) &&
        if (SkydiveBridge.opened) SkydiveBridge.page()?.app == app && app !in blocked(c)
        else prefs(c).getString("app",null) == app && PhoneScope.matches(app,permitted(c),blocked(c))
    internal fun blocked(c: Context) = prefs(c).getStringSet("blocked",emptySet()).orEmpty()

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
    private fun allowed(c: Context, app: String) = PhoneScope.matches(app,permitted(c),blocked(c)) && supported(c,app)

    @Suppress("DEPRECATION")
    private fun apps(c: Context, all: Boolean): List<Map<String,Any>> {
        val pm = c.packageManager
        val denied = blocked(c)
        val approved = permitted(c)
        val launchers = pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER),0)
            .filter { it.activityInfo.exported }.distinctBy { it.activityInfo.packageName }
            .associate { it.activityInfo.packageName to it.loadLabel(pm).toString().take(80) }
        return (launchers.keys + denied + approved).mapNotNull { app ->
            val label = launchers[app] ?: app
            // Keep removed apps in the user's list so an uninstall cannot silently clear a restriction.
            val locked = app in launchers && (!supported(c,app) || !PhoneSafety.allowed(app,label,label))
            if (!all && (locked || app in denied || app !in approved || app !in launchers)) null
            else mapOf("package" to app,"name" to label,"locked" to locked,"blocked" to (app in denied),"permitted" to (app in approved))
        }.sortedBy { it["name"].toString() }
    }

    fun connected(value: BunnyPhoneService) {
        if (enabled(value)) service = value else value.disableSelf()
    }
    fun disconnected(value: BunnyPhoneService) {
        if (service === value) { service = null; stop() }
    }
    fun busy() = gate.busy()
    fun duplexGrant(c: Context, id: String, question: String, app: String) {
        require(SkydiveBridge.duplex && SkydiveBridge.allowed(app) && inScope(c, app))
        gate.approve(id, question, app)
    }
    fun haltBatch() = gate.stop()
    fun stop() { SkydiveBridge.shutdown(); haltBatch() }
    fun clearTarget(c: Context) {
        haltBatch()
        prefs(c).edit().remove("app").apply()
    }
    fun stop(owner: PhoneSurface) = gate.stop(owner)

    fun capture(c: Context, ref: String, vision: String, cancelled: () -> Boolean, labels: (List<String>) -> Unit = {}): ByteArray? =
        gate.capture(ref,vision,{ target(c)?.takeIf { SkydiveBridge.allowed(it) } },cancelled,labels)

    fun command(c: Context, request: JSONObject, vision: String?, cancelled: () -> Boolean): JSONObject {
        // Recheck app eligibility per command, not under the lock on every poll.
        val selected = target(c)
        val answer = gate.handle(request, {
            selected?.takeIf { SkydiveBridge.allowed(it) && service != null && inScope(c,it) }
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
                SkydiveBridge.shutdown()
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
                storage.edit().remove("installed").remove("app").remove("permitted").apply()
            }
            "phoneEnable" -> { require(storage.contains("installed")); switch(args["on"] as Boolean) }
            "phoneApps" -> { require(storage.contains("installed")); return apps(c,false) }
            "phoneRestrictions" -> return apps(c,true)
            "phoneAllow" -> {
                val pkg = args["app"] as String
                val on = args["allowed"] as Boolean
                val current = permitted(c)
                require(if (on) supported(c,pkg) && pkg !in blocked(c) else pkg in current)
                val next = if (on) current + pkg else current - pkg
                val editor = storage.edit().putStringSet("permitted",next)
                if (!on && storage.getString("app",null)==pkg) {
                    if (!SkydiveBridge.opened) stop()
                    editor.remove("app")
                }
                editor.apply()
            }
            "phoneIcon" -> {
                val pkg = args["app"] as String
                require(supported(c,pkg))
                val icon = c.packageManager.getApplicationIcon(pkg)
                val bmp = android.graphics.Bitmap.createBitmap(96,96,android.graphics.Bitmap.Config.ARGB_8888)
                try {
                    icon.setBounds(0,0,96,96)
                    icon.draw(android.graphics.Canvas(bmp))
                    return java.io.ByteArrayOutputStream().use {
                        bmp.compress(android.graphics.Bitmap.CompressFormat.PNG,100,it)
                        it.toByteArray()
                    }
                } finally { bmp.recycle() }
            }
            "phoneBlock" -> {
                val pkg = args["app"] as String
                val deny = args["blocked"] as Boolean
                val current = blocked(c)
                val selected = storage.getString("app",null)
                require(if (deny) supported(c,pkg) else pkg in current)
                val updated = PhoneRestrictions(current,selected).change(pkg,deny)
                val editor = storage.edit().putStringSet("blocked",updated.blocked)
                if (deny) editor.putStringSet("permitted",permitted(c) - pkg)
                if (updated.selected != selected) {
                    if (!SkydiveBridge.opened) stop()
                    editor.remove("app")
                }
                editor.apply()
                if (SkydiveBridge.opened) service?.refreshForeground()
            }
            "phoneSelect" -> {
                val pkg = args["app"] as String
                require(storage.contains("installed") && allowed(c,pkg))
                if (!SkydiveBridge.opened) stop()
                storage.edit().putString("app",pkg).apply()
            }
            "phoneAccess" -> {
                require(enabled(c))
                c.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
            "phoneApprove" -> {
                SkydiveBridge.checkGrant(args)
                gate.approve(args["id"] as String,args["question"] as String,requireNotNull(target(c)))
                return true
            }
            "phoneRevoke" -> return gate.revoke(args["id"] as String, args["question"] as String)
            "phoneStop" -> { SkydiveBridge.pause(); gate.stop() }
            "phonePointer" -> {
                val animation = args["animation"] as Boolean
                val speed = args["speed"] as Int
                require(speed in PhoneTrace.speeds)
                storage.edit().putBoolean("pointerAnimation",animation).putInt("pointerSpeed",speed).apply()
            }
            "phoneSkySelect" -> SkydiveBridge.select(args)
            "phoneState" -> Unit
            else -> error("unknown_operation")
        }
        return mapOf("skyOptions" to SkydiveBridge.options, "skyModel" to SkydiveBridge.modelTitle,
            "duplex" to SkydiveBridge.duplex, "overlayOpen" to SkydiveBridge.opened, "overlaySession" to SkydiveBridge.sessionId, "permitted" to permitted(c).toList(), "pointerAnimation" to storage.getBoolean("pointerAnimation",true),
            "pointerSpeed" to storage.getInt("pointerSpeed",100), "blocked" to blocked(c).toList(), "version" to BUNDLED_VERSION.takeIf { storage.contains("installed") }, "enabled" to enabled(c),
            "connected" to (service != null), "busy" to gate.busy(), "app" to if (SkydiveBridge.opened) target(c) else storage.getString("app",null)?.takeIf { allowed(c,it) })
    }
}


internal object PhoneScope {
    fun skydive(app: String, blocked: Set<String>, supported: Boolean) =
        supported && app.isNotBlank() && app !in blocked


    fun matches(app: String, permitted: Set<String>, blocked: Set<String>) =
        app.isNotBlank() && app in permitted && app !in blocked
}
