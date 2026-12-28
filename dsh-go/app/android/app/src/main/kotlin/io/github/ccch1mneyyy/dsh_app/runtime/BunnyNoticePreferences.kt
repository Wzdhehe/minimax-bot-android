// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.runtime

import android.content.Context

/** Read by both the settings bridge and the service in the app process. */
internal class BunnyNoticePreferences(context: Context) {
    private val prefs = context.getSharedPreferences("bunny_notice_categories", Context.MODE_PRIVATE)

    fun options(): Map<String, Boolean> = bunnyNoticeCategories.associateWith { prefs.getBoolean(it, true) }
    fun muted(): Set<String> = bunnyNoticeCategories.filterNotTo(mutableSetOf()) { prefs.getBoolean(it, true) }

    fun set(category: String, enabled: Boolean): Map<String, Boolean> {
        require(category in bunnyNoticeCategories)
        prefs.edit().putBoolean(category, enabled).apply()
        BunnyNotifications.signal()
        return options()
    }
}
