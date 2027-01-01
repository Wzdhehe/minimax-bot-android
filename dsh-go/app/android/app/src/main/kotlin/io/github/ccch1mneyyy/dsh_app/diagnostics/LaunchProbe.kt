// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.diagnostics

import android.app.ActivityManager
import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.net.Uri
import android.os.Build

/** Bunny main process only. Runs before ML Kit and AndroidX Startup, without opening storage. */
class LaunchProbe : ContentProvider() {
    override fun onCreate(): Boolean {
        if (Build.VERSION.SDK_INT >= 30) {
            runCatching {
                val manager = context?.getSystemService(ActivityManager::class.java) ?: return true
                val previous = Thread.getDefaultUncaughtExceptionHandler() ?: return true
                Thread.setDefaultUncaughtExceptionHandler(LaunchEvidence.wrap(previous) {
                    manager.setProcessStateSummary(it)
                })
            }
        }
        return true
    }
    override fun query(uri: Uri, projection: Array<out String>?, selection: String?,
                       selectionArgs: Array<out String>?, sortOrder: String?): Cursor? = null
    override fun getType(uri: Uri): String? = null
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?) = 0
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?) = 0
}
