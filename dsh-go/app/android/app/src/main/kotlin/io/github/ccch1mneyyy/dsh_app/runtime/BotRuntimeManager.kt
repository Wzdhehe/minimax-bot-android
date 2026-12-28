// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.runtime

import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import io.github.ccch1mneyyy.dsh_app.bot.BotProviderStore
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.Executors

/** Main process product lifecycle. No provider credential is returned to UI.
 * Opening the app starts its own foreground service; no DSH process is used. */
internal object BotRuntimeManager {
    private val lock = Any()
    private val coordinator = BotRuntimeCoordinator()
    private var current: BotRuntimeExecution? = null
    private var lastCode: String? = null
    private var restart = false
    private var launchRequested = false
    private var gate: ForegroundStartGate? = null
    private var gateContext: Context? = null
    private val main = Handler(Looper.getMainLooper())
    private val listeners = CopyOnWriteArraySet<() -> Unit>()
    private val readers = Executors.newFixedThreadPool(2)
    fun status(): Map<String, String> = synchronized(lock) {
        mapOf("phase" to (current?.run?.phase?.name?.lowercase() ?: if (restart || launchRequested) "starting" else if (lastCode == null) "stopped" else "failed"),
            "code" to (current?.failure ?: lastCode ?: "ok"))
    }
    fun observe(listener: () -> Unit) { listeners.add(listener) }
    fun removeObserver(listener: () -> Unit) { listeners.remove(listener) }
    private fun changed() { main.post { listeners.forEach { it() } } }
    private var wakeOwner:String?=null
    fun beginWake(app:Context,owner:String):Boolean = synchronized(lock) {
        if(current!=null || launchRequested || !BunnyBackground.enabled(app))return false
        attach(app)
        wakeOwner=owner
        BunnyBackground.running(app,true)
        start(app)
        true
    }
    fun ownsWake(owner:String)=synchronized(lock){wakeOwner==owner}
    fun endWake(owner:String,settled:Boolean)=synchronized(lock){
        if(wakeOwner==owner){
            wakeOwner=null
            if(settled)activeContext?.let{BunnyBackground.running(it,false)}
            stop()
        }
    }
    fun requestStart(context: Context) {
        synchronized(lock) {
            if (launchRequested || (current!=null && wakeOwner==null))return
            launchRequested = true
        }
        changed()
        gateFor(context).request()
    }
    /**
     * Stage D: startForegroundService() arms the system startForeground() timer,
     * but BotRuntimeService.onStartCommand only runs on the main thread. Arming
     * it while the engine is still being built (Dart entrypoint, plugin
     * registration and first frame queued behind us) made the system kill the
     * service with ForegroundServiceDidNotStartInTimeException. The real start
     * is therefore deferred to the next idle moment of the main looper.
     */
    private fun gateFor(context: Context): ForegroundStartGate {
        val app = context.applicationContext
        return synchronized(lock) {
            val existing = gate
            if (existing != null && gateContext === app) existing
            else {
                val created = ForegroundStartGate(
                    whenIdle = { task -> main.post { Looper.myQueue().addIdleHandler { task(); false } } },
                    launch = { startService(app) },
                    onLaunchFailed = { launchUnavailable() },
                )
                gate = created
                gateContext = app
                created
            }
        }
    }
    private fun startService(app: Context) {
        android.util.Log.i("MiniMaxBotRuntime", "bot_fgs_requested")
        val intent = Intent(app, BotRuntimeService::class.java).setAction(BotRuntimeService.START)
        if (Build.VERSION.SDK_INT >= 26) app.startForegroundService(intent) else app.startService(intent)
    }
    private fun launchUnavailable() {
        synchronized(lock) { launchRequested = false; if (current == null) lastCode = "bot_start_unavailable" }
        changed()
    }
    fun start(context: Context) {
        val execution = synchronized(lock) {
            launchRequested = false
            if(context is BotRuntimeService)wakeOwner=null
            if (current != null) return
            lastCode = null
            restart = false
            lateinit var candidate: BotRuntimeExecution
            candidate = BotRuntimeExecution(context.applicationContext) { onExecutionChanged(candidate) }
            try { candidate.run = coordinator.begin { candidate.closeAsync() } }
            catch (_: Exception) { lastCode = "bot_runtime_busy"; changed(); return }
            current = candidate
            candidate
        }
        execution.start()
        changed()
    }
    private fun onExecutionChanged(execution: BotRuntimeExecution) {
        synchronized(lock) { if (current !== execution) return }
        if (execution.run.phase == BotRuntimeCoordinator.Run.Phase.STOPPING || execution.run.phase == BotRuntimeCoordinator.Run.Phase.FAILED) {
            execution.run.closeAsync().whenComplete { _, error ->
                var again = false
                synchronized(lock) {
                    if (current === execution) {
                        lastCode = if (error != null) "bot_runtime_cleanup_unverified" else execution.failure
                        if (error == null) current = null
                        again = restart && error == null
                        if (!again) restart = false
                    }
                }
                changed()
                if (again) main.post { activeContext?.let { requestStart(it) } }
            }
        }
        changed()
    }
    @Volatile private var activeContext: Context? = null
    fun attach(context: Context) {
        activeContext = context.applicationContext
        io.github.ccch1mneyyy.dsh_app.accounts.AccountBroker.onSubscriptionDisabled = { app ->
            io.github.ccch1mneyyy.dsh_app.bot.BunnyMmx.gate.clear()
            catalogChanged(app)
        }
    }
    fun stop() {
        val execution = synchronized(lock) { restart = false; launchRequested = false; current }
        gate?.cancel()
        execution?.run?.close()
        if (execution != null) onExecutionChanged(execution) else changed()
    }
    fun catalogChanged(context: Context) {
        // Key replacement alone does not require a guest restart: Main resolves
        // it afresh for each model call. Only the non-secret catalog is compared.
        val next = try { BotProviderStore(context).guestCatalogJson() } catch (_: Exception) { return }
        if (synchronized(lock) { current == null }) { requestStart(context); return }
        val execution = synchronized(lock) {
            val value = current ?: return
            if (value.catalogJson == next) return
            restart = true
            value
        }
        execution.run.close()
        onExecutionChanged(execution)
    }
    fun descriptorWhenSettled(reply: (Map<String, String>?) -> Unit) {
        readers.execute {
            // The UI wait follows the shared start budget (180s) so it never
            // declares a still-starting service absent before the runtime
            // budget elapses. The old value was 90s, picked because
            // first-install seeding took 62s in the API35 product run.
            val deadline = System.nanoTime() + BotRuntimeStartBudget.DESCRIPTOR_WAIT_NANOS
            var descriptor: Map<String, String>? = null
            do {
                descriptor = BotRuntimeEndpoint.descriptor()
                if (descriptor != null || status()["phase"] != "starting") break
                try { Thread.sleep(50) } catch (_: InterruptedException) { Thread.currentThread().interrupt(); break }
            } while (System.nanoTime() < deadline)
            val value = descriptor
            main.post { reply(value) }
        }
    }
}
