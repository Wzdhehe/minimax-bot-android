package android.content.pm

import android.content.Intent

class PackageManager {
    fun getLaunchIntentForPackage(pkg: String): Intent? = Intent()

    companion object {
        const val PERMISSION_GRANTED = 0
        const val PERMISSION_DENIED = -1
    }
}
