// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import android.content.Context
import android.content.pm.LauncherApps
import android.content.pm.PackageManager
import android.os.Process
import android.os.UserManager

// Accessibility events identify a package, not the Android user. Never grant
// access when a second profile could own that package or is not inspectable.
internal object SkyProfile {
    fun <T> unique(owner: T, users: List<T>, installed: (T) -> Boolean?): Boolean =
        owner in users && users.all { it == owner || installed(it) == false }

    fun allows(c: Context, pkg: String): Boolean = runCatching {
        val users = c.getSystemService(UserManager::class.java) ?: return false
        val owner = Process.myUserHandle()
        val profiles = users.userProfiles
        if (profiles.size == 1) return profiles.single() == owner
        val launcher = c.getSystemService(LauncherApps::class.java) ?: return false
        val visible = launcher.profiles
        unique(owner, profiles) { other ->
            if (other !in visible || !users.isUserUnlocked(other)) null
            else try {
                launcher.getApplicationInfo(pkg, PackageManager.MATCH_DISABLED_COMPONENTS, other)
                true
            } catch (_: PackageManager.NameNotFoundException) {
                // A hidden, filtered profile must not look like an empty profile.
                if (launcher.getActivityList(null, other).isEmpty()) null else false
            }
        }
    }.getOrDefault(false)
}
