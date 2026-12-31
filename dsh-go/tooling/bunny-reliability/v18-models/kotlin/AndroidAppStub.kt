package android.app

import android.content.Context

open class Activity : Context() {
    var isFinishing: Boolean = false
    var windowFocused: Boolean = true
    var permissionRequests: Int = 0
    fun hasWindowFocus(): Boolean = windowFocused
    fun requestPermissions(permissions: Array<String>, requestCode: Int) {
        permissionRequests++
    }
}

class KeyguardManager {
    var isKeyguardLocked: Boolean = false
}
