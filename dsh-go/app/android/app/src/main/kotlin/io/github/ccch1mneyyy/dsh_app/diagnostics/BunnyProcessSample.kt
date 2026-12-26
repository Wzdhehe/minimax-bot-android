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
internal fun bunnyProcessSample(context: Context): Map<String, Any> = buildMap {
    put("uptimeMs", SystemClock.elapsedRealtime())
    put("cpuMs", Process.getElapsedCpuTime())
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
