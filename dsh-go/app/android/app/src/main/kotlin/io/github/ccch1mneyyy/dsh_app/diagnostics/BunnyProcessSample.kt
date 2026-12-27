// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.diagnostics

import android.content.Context
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import android.os.Process
import android.os.SystemClock

// Called on demand by the UI process. Counters describe this process, while
// battery capacity and thermal status are device-wide, not per-app energy.
internal fun bunnyProcessSample(context: Context, detailed: Boolean = false): Map<String, Any> = buildMap {
    put("uptimeMs", SystemClock.elapsedRealtime())
    put("cpuMs", Process.getElapsedCpuTime())
    if (detailed) runCatching { resources(context) }
    runCatching {
        val battery = context.getSystemService(Context.BATTERY_SERVICE) as BatteryManager
        val level = battery.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
        if (level in 0..100) put("batteryPercent", level)
        put("charging", battery.isCharging)
    }
    runCatching {
        val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
        put("powerSave", power.isPowerSaveMode)
        if (Build.VERSION.SDK_INT >= 29) put("thermalStatus", power.currentThermalStatus)
    }
}

// Same-process facts only. Unknown isolated processes must never be inferred
// from a missing ActivityManager row.
internal object BunnyServiceFacts {
    @Volatile var botForeground = false
    @Volatile var dshLock: java.lang.ref.WeakReference<PowerManager.WakeLock>? = null
    val noticePolls = java.util.concurrent.atomic.AtomicLong()
}

private fun MutableMap<String, Any>.resources(context: Context) {
    val runtime = Runtime.getRuntime()
    put("javaUsedBytes", runtime.totalMemory() - runtime.freeMemory())
    put("javaLimitBytes", runtime.maxMemory())
    put("nativeAllocatedBytes", android.os.Debug.getNativeHeapAllocatedSize())
    put("javaThreadsEstimate", Thread.activeCount())
    put("botForegroundService", BunnyServiceFacts.botForeground)
    put("dshRuntimeWakeLockHeld", BunnyServiceFacts.dshLock?.get()?.isHeld == true)
    put("noticePolls", BunnyServiceFacts.noticePolls.get())
    runCatching {
        val manager = context.getSystemService(android.app.ActivityManager::class.java) ?: return@runCatching
        val info = android.app.ActivityManager.MemoryInfo()
        manager.getMemoryInfo(info)
        put("systemAvailBytes", info.availMem)
        put("systemLowMemory", info.lowMemory)
        val own = android.app.ActivityManager.RunningAppProcessInfo()
        android.app.ActivityManager.getMyMemoryState(own)
        put("processImportance", own.importance)
        manager.runningAppProcesses?.let { rows ->
            put("visibleOtherUidPeers", rows.count { it.uid == Process.myUid() && it.pid != Process.myPid() })
            if (rows.any { it.processName == context.packageName + ":mbot_runtime" }) {
                put("nodeProcessObserved", true)
            }
        }
    }
    runCatching {
        val filter = android.content.IntentFilter(android.content.Intent.ACTION_BATTERY_CHANGED)
        // Sticky snapshot only, no registered receiver or polling loop.
        val battery = context.registerReceiver(null, filter) ?: return@runCatching
        val temp = battery.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, Int.MIN_VALUE)
        if (temp in -500..1200) put("batteryDeciC", temp)
    }
}
