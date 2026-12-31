// SPDX-License-Identifier: AGPL-3.0-only
// V18 overlay host-JVM harness only: replaces SkydiveVoice.kt which depends on
// android sources (nativemedia/voice/accounts) absent from this QA checkout.
// The real product voice/ASR chain is NOT exercised here; see REPORT.md BLOCKED.
package io.github.ccch1mneyyy.dsh_app.bot

import android.app.Activity
import android.content.Context

internal class SkydiveVoice(private val c: Context, private val emit: (Map<String, Any>) -> Unit) {
    fun prepareFromVisible(a: Activity, reply: (Boolean) -> Unit) = reply(false)
    fun start(session: String, run: String, revision: Long, press: String) {}
    fun finish(press: String) {}
    fun cancel(press: String) {}
    fun dispose() {}
}
