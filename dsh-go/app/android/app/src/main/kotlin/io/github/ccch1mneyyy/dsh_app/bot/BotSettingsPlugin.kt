// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import io.flutter.embedding.engine.plugins.FlutterPlugin
import io.flutter.plugin.common.MethodChannel

/** The catalog crosses to Dart without secret fields. The settings editor may
 * read one saved key for its masked input field; the runtime guest never sees it. */
class BotSettingsPlugin : FlutterPlugin {
    private val accounts = java.util.concurrent.Executors.newFixedThreadPool(2)
    private val mmx = java.util.concurrent.Executors.newFixedThreadPool(2)
    private var channel: MethodChannel? = null
    override fun onAttachedToEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        val preview = binding.applicationContext.packageName == "io.github.ccch1mneyyy.dsh_app.bunny.preview"
        if (preview) {
            io.github.ccch1mneyyy.dsh_app.runtime.BotRuntimeManager.attach(binding.applicationContext)
            BunnyBrowser.register(binding)
            SkydiveBridge.register(binding.binaryMessenger, binding.applicationContext)
        }
        val store = BotSettingsStore(binding.applicationContext)
        val providers = BotProviderStore(binding.applicationContext)
        channel = MethodChannel(binding.binaryMessenger, "minimax/bot-settings").also { channel ->
            channel.setMethodCallHandler { call, result ->
                if (call.method == "bunnyVersion") {
                    val app = binding.applicationContext
                    result.success(app.packageManager.getPackageInfo(app.packageName, 0).versionName)
                    return@setMethodCallHandler
                }
                if(preview && call.method=="bunnyBackground"){
                    try { result.success(io.github.ccch1mneyyy.dsh_app.runtime.BunnyBackground.settings(
                        binding.applicationContext,call.argument<String>("op")?:"status")) }
                    catch(_:Exception){result.error("background_unavailable","Settings unavailable",null)}
                    return@setMethodCallHandler
                }
                if (preview && call.method == "bunnyMcp") {
                    accounts.execute {
                        try {
                            result.success(io.github.ccch1mneyyy.dsh_app.accounts.BunnyMcp.settings(
                                binding.applicationContext,call.arguments as Map<*,*>))
                        } catch (_:Exception) {result.error("mcp_failed","MCP operation unavailable",null)}
                    }
                    return@setMethodCallHandler
                }
                if (preview && call.method == "bunnyAccount") {
                    val args = call.arguments as? Map<*,*> ?: emptyMap<String,Any>()
                    accounts.execute {
                        try {
                            val op=args["op"] as String
                            val data=io.github.ccch1mneyyy.dsh_app.accounts.AccountBroker.handle(
                                binding.applicationContext, op, args)
                            if(op=="models") io.github.ccch1mneyyy.dsh_app.runtime.BotRuntimeManager.catalogChanged(binding.applicationContext)
                            if(op in setOf("logout","switch","unlink") || (op=="poll" && (data as? Map<*,*>)?.get("authenticated")==true))
                                BunnyMmx.gate.clear()
                            result.success(data)
                        } catch (e: io.github.ccch1mneyyy.dsh_app.accounts.AccountError) {
                            result.error(e.code, "Account request failed", null)
                        } catch (_: Exception) { result.error("account_unavailable", "Account unavailable", null) }
                    }
                    return@setMethodCallHandler
                }
                if (preview && call.method.startsWith("browser")) {
                    try {
                        result.success(BunnyBrowser.ui(call.method, call.arguments as? Map<*,*> ?: emptyMap<String,Any>()))
                    } catch (_: Exception) { result.error("browser_unavailable","Browser state changed",null) }
                    return@setMethodCallHandler
                }
                if (call.method.startsWith("phone")) {
                    val handle = Runnable {
                        try {
                            result.success(BunnyPhoneHost.settings(binding.applicationContext,call.method,
                                call.arguments as? Map<*,*> ?: emptyMap<String,Any>()))
                        } catch (error: PhoneStop) {
                            result.error(error.reason,"Phone Use unavailable",null)
                        } catch (_: Exception) { result.error("phone_failed","Phone Use unavailable",null) }
                    }
                    // Launcher inventory can require hundreds of PackageManager IPCs.
                    if (call.method == "phoneApps" || call.method == "phoneRestrictions" || call.method == "phoneIcon") mmx.execute(handle)
                    else handle.run()
                    return@setMethodCallHandler
                }
                if (call.method.startsWith("mmx")) {
                    mmx.execute {
                        try {
                            result.success(BunnyMmx.handle(binding.applicationContext,call.method,call.arguments as? Map<*,*> ?: emptyMap<String,Any>()))
                        } catch (_: Exception) { result.error("mmx_failed","MMX request failed",null) }
                    }
                    return@setMethodCallHandler
                }
                try {
                    when (call.method) {
                        "providers" -> result.success(providers.catalog())
                        "saveProvider" -> {
                            providers.save(call.arguments as? Map<*, *> ?: throw IllegalArgumentException())
                            BunnyMmx.gate.clear()
                            io.github.ccch1mneyyy.dsh_app.runtime.BotRuntimeManager.catalogChanged(binding.applicationContext)
                            result.success(providers.catalog())
                        }
                        "deleteProvider" -> {
                            providers.delete(call.argument<String>("providerId") ?: throw IllegalArgumentException())
                            BunnyMmx.gate.clear()
                            io.github.ccch1mneyyy.dsh_app.runtime.BotRuntimeManager.catalogChanged(binding.applicationContext)
                            result.success(providers.catalog())
                        }
                        "selectDefaultProviderModel" -> {
                            providers.selectDefault(call.argument<String>("providerId") ?: "", call.argument<String>("modelId") ?: "")
                            BunnyMmx.gate.clear()
                            io.github.ccch1mneyyy.dsh_app.runtime.BotRuntimeManager.catalogChanged(binding.applicationContext)
                            result.success(providers.catalog())
                        }
                        "readProviderKey" -> result.success(providers.readKeyForBroker(call.argument<String>("providerId") ?: throw IllegalArgumentException()))
                        "load" -> result.success(store.load())
                        "save" -> {
                            store.save(call.argument<String>("baseUrl") ?: "", call.argument<String>("model") ?: "",
                                call.argument<String>("key"), call.argument<Boolean>("clearKey") == true)
                            result.success(store.load())
                        }
                        else -> result.notImplemented()
                    }
                } catch (_: IllegalArgumentException) {
                    result.error("invalid_settings", "Check the HTTPS base URL and model", null)
                } catch (_: Exception) {
                    result.error("settings_storage", "Cannot access encrypted provider settings", null)
                }
            }
        }
    }
    override fun onDetachedFromEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        if (binding.applicationContext.packageName.endsWith(".bunny.preview")) { BunnyBrowser.unregister(); SkydiveBridge.unregister(binding.binaryMessenger) }
        accounts.shutdownNow()
        mmx.shutdownNow()
        channel?.setMethodCallHandler(null)
        channel = null
    }
}
