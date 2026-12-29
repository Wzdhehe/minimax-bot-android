package android.os

import android.app.Activity
import android.content.Context
import fixture.FakeAndroid

object Build {
    object VERSION { var SDK_INT: Int = 35 }
    var MANUFACTURER: String = "fixture"
}

object SystemClock {
    var elapsed: Long = 100_000L
    fun elapsedRealtime(): Long = elapsed
}

class Bundle

class Looper private constructor() {
    companion object {
        private val main = Looper()
        fun getMainLooper(): Looper = main
    }
}

open class Handler(private val looper: Looper? = null) {
    open fun post(action: Runnable): Boolean { action.run(); return true }
    open fun postDelayed(action: Runnable, delayMillis: Long): Boolean { action.run(); return true }
    open fun removeCallbacks(action: Runnable) {}
}

class PowerManager {
    var isPowerSaveMode: Boolean = false
    var isDeviceIdleMode: Boolean = false
    var ignoringBatteryOptimizations: Boolean = false
    fun isIgnoringBatteryOptimizations(packageName: String): Boolean = ignoringBatteryOptimizations
}

class IBinder
