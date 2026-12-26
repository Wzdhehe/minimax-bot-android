// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.accounts

import android.Manifest
import android.app.Activity
import android.app.AlarmManager
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.Address
import android.location.Geocoder
import android.location.Location
import android.os.Build
import android.location.LocationListener
import android.location.LocationManager
import android.os.Bundle
import android.os.Looper
import android.os.SystemClock
import android.provider.AlarmClock
import io.github.ccch1mneyyy.dsh_app.MainActivity
import java.time.Instant
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZonedDateTime
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.round
import org.json.JSONObject

class LocationPermissionActivity : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        if (state == null) requestPermissions(arrayOf(Manifest.permission.ACCESS_COARSE_LOCATION), 72)
    }
    override fun onRequestPermissionsResult(code: Int, names: Array<out String>, grants: IntArray) {
        super.onRequestPermissionsResult(code, names, grants)
        finish()
    }
}

internal object DeviceData {
    // SET_ALARM can only express the next occurrence of a wall-clock minute.
    fun alarm(at: String, label: String, now: ZonedDateTime): LocalDateTime {
        require(at.matches(Regex("[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]")))
        require(label.length <= 60 && !Regex("[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}]").containsMatchIn(label))
        val target = LocalDateTime.parse(at)
        val today = now.toLocalDate().atTime(target.toLocalTime())
        require(target == if (today > now.toLocalDateTime()) today else today.plusDays(1))
        require(now.zone.rules.getValidOffsets(target).size == 1)
        return target
    }

    fun area(city: String?, district: String?): String = listOfNotNull(city, district)
        .map { it.trim() }.filter { it.length in 1..64 && it.none(Char::isISOControl) }
        .distinct().joinToString(" ")

    fun approximate(lat: Double, lon: Double, accuracy: Float, ageMs: Long): JSONObject {
        require(lat in -90.0..90.0 && lon in -180.0..180.0 && accuracy.isFinite() && accuracy > 0)
        require(ageMs in 0..120000)
        return JSONObject().put("latitude", round(lat * 100) / 100)
            .put("longitude", round(lon * 100) / 100)
            .put("approximate", true).put("radiusMeters", accuracy.toDouble() + 800)
            .put("ageSeconds", ageMs / 1000)
    }
}

internal object DeviceConnectors {
    private fun store(ctx: Context) = ctx.getSharedPreferences("bunny_device_v1", Context.MODE_PRIVATE)
    private fun granted(ctx: Context) = ctx.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) ==
        PackageManager.PERMISSION_GRANTED

    @Synchronized fun status(ctx: Context, owner: String): Map<String, Map<String, Any>> {
        val prefs = store(ctx)
        val allowed = granted(ctx)
        if (!allowed && prefs.contains("location:$owner"))
            check(prefs.edit().remove("location:$owner").commit())
        return listOf("clock", "location").associateWith { kind ->
            mapOf("generation" to prefs.getString("$kind:$owner", "").orEmpty(),
                "granted" to (kind == "clock" || allowed), "zone" to ZoneId.systemDefault().id)
        }
    }

    @Synchronized fun control(ctx: Context, args: Map<*, *>) {
        val owner = AccountBroker.mcpProfile(ctx)
        val op = args["op"] as String
        val kind = if (op.startsWith("clock")) "clock" else "location"
        val key = "$kind:$owner"
        val prefs = store(ctx)
        check(args["owner"] == owner && args["generation"] == prefs.getString(key, ""))
        when (op) {
            "locationPermission" -> ctx.startActivity(Intent(ctx, LocationPermissionActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            "clockEnable", "locationEnable" -> {
                check(kind == "clock" || granted(ctx))
                check(prefs.edit().putString(key, UUID.randomUUID().toString()).commit())
            }
            "clockDisable", "locationDisable" -> check(prefs.edit().remove(key).commit())
            else -> error("unknown")
        }
    }

    fun command(ctx: Context, q: JSONObject, cancelled: () -> Boolean): JSONObject {
        val op = q.getString("op")
        val kind = if (op == "location") op else "clock"
        val owner = q.getString("owner")
        val revision = q.getString("revision")
        val zone = ZoneId.systemDefault()
        val approval = q.getString("approval")
        require(approval.matches(Regex("perm_[a-zA-Z0-9-]{8,64}")))
        fun verify() {
            check(!cancelled() && MainActivity.inForeground &&
                !requireNotNull(ctx.getSystemService(KeyguardManager::class.java)).isDeviceLocked)
            check(revision.isNotEmpty() && owner == AccountBroker.mcpProfile(ctx) &&
                store(ctx).getString("$kind:$owner", null) == revision &&
                q.getString("zone") == zone.id && zone == ZoneId.systemDefault())
            check(kind != "location" || granted(ctx))
        }
        verify()
        val result = when (op) {
            "clock" -> {
                val next = requireNotNull(ctx.getSystemService(AlarmManager::class.java)).nextAlarmClock?.triggerTime
                JSONObject().put("now", ZonedDateTime.now(zone).toOffsetDateTime().toString())
                    .put("zone", zone.id).put("nextAlarm", next?.let {
                        Instant.ofEpochMilli(it).atZone(zone).toOffsetDateTime().toString()
                    } ?: JSONObject.NULL)
            }
            "alarm" -> {
                val label = q.getString("label")
                val target = DeviceData.alarm(q.getString("at"), label, ZonedDateTime.now(zone))
                val intent = Intent(AlarmClock.ACTION_SET_ALARM).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    .putExtra(AlarmClock.EXTRA_HOUR, target.hour)
                    .putExtra(AlarmClock.EXTRA_MINUTES, target.minute)
                    .putExtra(AlarmClock.EXTRA_SKIP_UI, false)
                if (label.isNotBlank()) intent.putExtra(AlarmClock.EXTRA_MESSAGE, label)
                synchronized(this) {
                    verify()
                    // Consume before handoff. Never retry a side effect after an ambiguous launch.
                    val prefs = store(ctx)
                    check(!prefs.contains("sent:$approval"))
                    check(prefs.edit().putBoolean("sent:$approval", true).commit())
                    ctx.startActivity(intent)
                }
                return JSONObject().put("ok", true).put("status", "opened_clock_not_verified")
            }
            "location" -> locate(ctx, ::verify).also { point ->
                verify()
                if (Build.VERSION.SDK_INT >= 33 && Geocoder.isPresent()) {
                    val area = resolveArea(ctx, point, ::verify)
                    if (area.isNotEmpty()) point.put("area", area)
                }
            }
            else -> error("unsupported")
        }
        verify()
        return result.put("ok", true)
    }

    // No address lines, streets, venues or exact GPS fixes. Older synchronous
    // geocoders have no deadline and must not occupy the model broker.
    @android.annotation.TargetApi(33)
    private fun resolveArea(ctx: Context, point: JSONObject, verify: () -> Unit): String {
        var area = ""
        val done = CountDownLatch(1)
        try {
            Geocoder(ctx).getFromLocation(point.getDouble("latitude"), point.getDouble("longitude"), 1,
                object : Geocoder.GeocodeListener {
                    override fun onGeocode(addresses: MutableList<Address>) {
                        addresses.firstOrNull()?.let {
                            area = DeviceData.area(it.locality, it.subLocality ?: it.subAdminArea)
                        }
                        done.countDown()
                    }
                    override fun onError(message: String?) { done.countDown() }
                })
        } catch (_: RuntimeException) { return "" }
        repeat(8) {
            if (done.await(250, TimeUnit.MILLISECONDS)) return area
            verify()
        }
        return ""
    }

    @Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
    private fun locate(ctx: Context, verify: () -> Unit): JSONObject {
        check(Looper.myLooper() != Looper.getMainLooper())
        val manager = requireNotNull(ctx.getSystemService(LocationManager::class.java))
        val provider = listOf(LocationManager.NETWORK_PROVIDER, "fused")
            .firstOrNull { it in manager.allProviders && manager.isProviderEnabled(it) } ?: error("no provider")
        val done = CountDownLatch(1)
        var fix: Location? = null
        val listener = object : LocationListener {
            override fun onLocationChanged(value: Location) { fix = value; done.countDown() }
            override fun onProviderDisabled(name: String) { done.countDown() }
            override fun onProviderEnabled(name: String) {}
            override fun onStatusChanged(name: String?, status: Int, extras: Bundle?) {}
        }
        try {
            verify()
            val until = SystemClock.elapsedRealtime() + 12000
            manager.requestSingleUpdate(provider, listener, Looper.getMainLooper())
            while (!done.await(250, TimeUnit.MILLISECONDS)) {
                check(SystemClock.elapsedRealtime() < until)
                verify()
            }
            val loc = requireNotNull(fix)
            return DeviceData.approximate(loc.latitude, loc.longitude, loc.accuracy,
                SystemClock.elapsedRealtime() - loc.elapsedRealtimeNanos / 1000000)
        } finally {
            manager.removeUpdates(listener)
        }
    }
}
