// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.ubuntu

import android.app.Activity
import bunny.ubuntu.UbuntuHost
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodChannel
import java.util.concurrent.Executors

/** Main UI only. Never pass approval proofs through the Node broker. */
class UbuntuChannel(private val activity: Activity, messenger: BinaryMessenger) {
    private val channel = MethodChannel(messenger, "bunny/ubuntu")
    private val io = Executors.newSingleThreadExecutor()
    private var closed = false
    init {
        channel.setMethodCallHandler { call, reply ->
            val op = call.method
            val session = call.argument<String>("session") ?: ""
            val id = call.argument<String>("id") ?: ""
            val proof = call.argument<String>("proof") ?: ""
            val mode = call.argument<String>("mode") ?: "default"
            if (op == "grantTask" || op == "automatic" || op == "review" || op == "approve" || op == "revoke") {
                if (closed || (op != "revoke" && (!activity.hasWindowFocus() || activity.isFinishing))) {
                    reply.error("not_foreground", null, null)
                } else {
                    // These operations touch only the immutable in-memory pending plan.
                    try {
                        reply.success(UbuntuHost.control(activity, op, session, id, proof, mode))
                    } catch (_: Exception) { reply.error("approval_expired", null, null) }
                }
            } else if (op in setOf("status", "release", "clear", "enable", "disable", "capability")) {
                if (op == "enable" || op == "disable") {
                    if (closed || !activity.hasWindowFocus() || activity.isFinishing) {
                        reply.error("not_foreground", null, null)
                        return@setMethodCallHandler
                    }
                }
                io.execute {
                    val status = runCatching { UbuntuHost.control(activity.applicationContext, op, "", "", "", "") }
                    activity.runOnUiThread {
                        if (!closed) status.fold({ reply.success(it) }, { reply.error(
                            if (it.message == "busy") "busy" else "operation_failed", null, null
                        ) })
                    }
                }
            } else reply.notImplemented()
        }
    }
    fun close() {
        closed = true
        channel.setMethodCallHandler(null)
        io.shutdownNow()
    }
}
