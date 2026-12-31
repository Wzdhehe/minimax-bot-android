// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import android.app.Activity
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.view.WindowManager.LayoutParams.FLAG_SECURE
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodChannel
import io.github.ccch1mneyyy.dsh_app.accounts.AccountBroker
import io.github.ccch1mneyyy.dsh_app.accounts.AndroidVault
import java.lang.ref.WeakReference
import java.util.concurrent.Executors

/** Native-only scope. A must request credentials on its worker, never via Dart or Node. */
internal class DuplexProfile(val binding: String, val view: DuplexView) {
    fun current(c: Context) = AccountBroker.pluginBinding(c) == binding

    fun credential(c: Context): String {
        check(Looper.myLooper() != Looper.getMainLooper() && current(c))
        return synchronized(DuplexPlugin.lock) {
            val store = DuplexPlugin.store(c, binding)
            val fresh = store.view()
            check(fresh.enabled && fresh.keyId == view.keyId)
            store.credential(fresh.version).also { check(current(c)) }
        }
    }
}

internal class DuplexPlugin(private val context: Context, bus: BinaryMessenger) {
    companion object {
        val lock = Any()

        fun store(c: Context, binding: String): DuplexStore {
            val alias = "bunny.omni.v1." + duplexId(binding.substringBefore('|'))
            return DuplexStore(binding, AndroidVault(c, alias, alias))
        }
    }

    private val channel = MethodChannel(bus, "bunny/duplex")
    private val worker = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private var protected = false
    private var added = WeakReference<Activity>(null)
    @Volatile private var alive = true
    private var epoch = 0L

    fun attach(a: Activity) {
        if (protected && (a.window.attributes.flags and FLAG_SECURE) == 0) {
            a.window.addFlags(FLAG_SECURE)
            added = WeakReference(a)
        }
    }

    private fun restore() {
        protected = false
        added.get()?.window?.clearFlags(FLAG_SECURE)
        added.clear()
    }

    init {
        DuplexLink.attach(channel)
        channel.setMethodCallHandler { call, result ->
            val op = call.method
            val args = call.arguments as? Map<*, *> ?: emptyMap<String, String>()
            fun failed() = result.error("duplex_unavailable", "Skydive unavailable", null)
            when (op) {
                "dispatch" -> DuplexLink.dispatch(channel, args, result)
                "protect" -> {
                    val activity =
                        SkydiveBridge.visibleActivity() ?: return@setMethodCallHandler failed()
                    protected = true
                    attach(activity)
                    result.success(emptyMap<String, String>())
                }
                "unprotect" -> {
                    restore()
                    result.success(emptyMap<String, String>())
                }
                "retire" -> {
                    epoch++
                    if (SkydiveBridge.duplex) SkydiveBridge.shutdown()
                    result.success(emptyMap<String, String>())
                }
                "openIfSelected",
                "read",
                "save",
                "enable",
                "general",
                "delete" -> {
                    val ticket = epoch
                    val opening = op == "openIfSelected"
                    val writing = op != "read" && !opening
                    // No key change, deletion or mode switch may race a live window.
                    val audioOnly = op == "save" && args["key"] == null && SkydiveBridge.duplex
                    if (writing && SkydiveBridge.opened && !audioOnly)
                        return@setMethodCallHandler failed()
                    worker.execute {
                        val profile =
                            runCatching {
                                    synchronized(lock) {
                                        check(alive)
                                        val binding = AccountBroker.pluginBinding(context)
                                        val storage = store(context, binding)
                                        val view =
                                            if (writing) {
                                                check(
                                                    !SkydiveBridge.opened ||
                                                        audioOnly && SkydiveBridge.duplex
                                                )
                                                storage.update(op, args)
                                            } else storage.view()
                                        DuplexProfile(binding, view)
                                    }
                                }
                                .getOrNull()
                        main.post {
                            if (!alive) return@post
                            if (
                                profile == null ||
                                    ticket != epoch ||
                                    !runCatching { profile.current(context) }.getOrDefault(false)
                            ) {
                                failed()
                            } else if (opening) {
                                try {
                                    if (profile.view.enabled)
                                        SkydiveBridge.openWindow(null, profile)
                                    result.success(mapOf("opened" to profile.view.enabled))
                                } catch (_: Exception) {
                                    if (SkydiveBridge.duplex) SkydiveBridge.shutdown()
                                    failed()
                                }
                            } else {
                                if (writing) SkydiveBridge.updated(profile)
                                result.success(profile.view.map())
                            }
                        }
                    }
                }
                else -> result.notImplemented()
            }
        }
    }

    fun close() {
        DuplexLink.detach(channel)
        alive = false
        channel.setMethodCallHandler(null)
        restore()
        worker.shutdownNow()
    }
}
