// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import android.Manifest
import android.app.Activity
import android.app.KeyguardManager
import android.content.*
import android.content.pm.PackageManager
import android.os.*
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodChannel
import java.lang.ref.WeakReference
import java.util.UUID

internal object SkydiveBridge {
    private val main by lazy { Handler(Looper.getMainLooper()) }
    private var activity = WeakReference<Activity>(null)
    private var permissionUntil = 0L
    private val used = mutableSetOf<String>()
    private var messenger: BinaryMessenger? = null
    private var channel: MethodChannel? = null
    @Volatile private var current: Session? = null
    val options
        get() = current?.window?.selections?.toList().orEmpty()

    val modelTitle
        get() = current?.window?.modelTitle

    fun select(args: Map<*, *>) {
        val s = requireNotNull(current)
        require(!s.dead && args["sessionId"] == s.id)
        s.window.select(args["option"] as Map<*, *>)
    }

    val sessionId
        get() = current?.id

    val opened
        get() = current != null

    val voiceFactory: ((Context, (Map<String, Any>) -> Unit) -> SkyVoice)? = { context, emit ->
        val voice = SkydiveVoice(context, emit)
        object : SkyVoice {
            override fun prepare(activity: Activity, reply: (Boolean) -> Unit) =
                voice.prepareFromVisible(activity, reply)
            override fun start(id: SkyStamp) {
                voice.start(id.session, id.run, id.revision, id.press)
            }
            override fun finish(id: String) { voice.finish(id) }
            override fun cancel(id: String) { voice.cancel(id) }
            override fun dispose() { voice.dispose() }
        }
    }

    fun attach(a: Activity) {
        activity = WeakReference(a)
        plugin?.attach(a)
        if (permissionUntil > SystemClock.elapsedRealtime()) {
            permissionUntil = 0
            if (opened) permission(a)
        }
    }

    fun detach(a: Activity) {
        if (activity.get() === a) activity.clear()
    }

    fun permission(c: Context): Boolean {
        if (
            c.checkSelfPermission(Manifest.permission.RECORD_AUDIO) ==
                PackageManager.PERMISSION_GRANTED
        )
            return true
        val a = activity.get()
        if (a != null && !a.isFinishing)
            a.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), 4831)
        else {
            permissionUntil = SystemClock.elapsedRealtime() + 30000
            c.packageManager.getLaunchIntentForPackage(c.packageName)?.let {
                runCatching { c.startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
            }
        }
        return false
    }

    private var plugin: DuplexPlugin? = null
    private val navigation = object : SkyAppPolicy {
        override fun session(id: String) = current?.takeIf {
            it.id == id && !it.dead && BunnyPhoneHost.service === it.service &&
                it.profile?.current(it.service) != false
        }
        override fun allowed(id: String, app: String): Boolean {
            val s = session(id) ?: return false
            return if (s.target == app) s.valid() && s.service.safeForResume(app)
                else BunnyPhoneHost.skyEligible(s.service,app)
        }
        override fun switchApp(id: String, sourceId: String, destination: String, deadline: Long,
                               current: () -> Boolean, complete: (Boolean) -> Unit) {
            val s = session(id) ?: return complete(false)
            val intent = s.service.packageManager.getLaunchIntentForPackage(destination)
            if (intent?.component?.packageName != destination || s.arrival != null ||
                s.targetId != sourceId || !s.valid() || !s.service.safeForResume(s.target) ||
                !current() || !allowed(id,destination) || SystemClock.elapsedRealtime() >= deadline)
                return complete(false)
            BunnyPhoneHost.haltBatch()
            val finish: (Boolean) -> Unit = { ok ->
                s.arrival = null
                complete(ok && current() && s.target == destination && s.targetId != sourceId)
                s.ackPause { s.window.paused(true) }
            }
            s.arrival = finish
            main.postDelayed({ if (s.arrival === finish) finish(false) },
                (deadline-SystemClock.elapsedRealtime()).coerceAtLeast(1))
            try { s.service.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
            catch (_: Exception) { finish(false) }
        }
    }

    internal fun duplexOwner(id: String) = current?.takeIf { it.id == id && it.profile != null && !it.dead }
    val duplex get() = current?.profile != null
    fun visibleActivity() = activity.get()
    fun updated(profile: DuplexProfile) {
        current?.takeIf { it.profile?.binding == profile.binding }?.let { it.profile = profile }
    }

    internal class OpenError(val code: String): IllegalStateException()
    private fun checkOpen(ok: Boolean, code: String) {
        if (!ok) throw OpenError(code)
    }

    fun openWindow(sid: String?, profile: DuplexProfile?): Map<String,String> {
        val s = current
        require(s == null || (!s.dead && profile?.binding == s.profile?.binding))
        val service = BunnyPhoneHost.service ?: throw OpenError("sky_disconnected")
        checkOpen(BunnyPhoneHost.canOpen(service), "sky_disabled")
        checkOpen(activity.get() != null, "sky_background")
        checkOpen(
            !service
                .getSystemService(KeyguardManager::class.java)!!
                .isKeyguardLocked, "sky_locked"
        )
        val owner =
            s
                ?: run {
                    checkOpen(!BunnyPhoneHost.busy(),"sky_busy")
                    val key =
                        sid?.takeIf { it.isNotBlank() }
                            ?: UUID.randomUUID().toString()
                    require(
                        key.length <= 256 &&
                            used.size < 4096 &&
                            used.add(key)
                    )
                    Session(service, key, profile).also {
                        current = it
                        it.mount()
                        service.refreshForeground()
                    }
                }
        owner.window.expand(true)
        return mapOf("sessionId" to owner.id)
    }

    fun register(bus: BinaryMessenger, context: Context) {
        messenger?.let { unregister(it) }
        messenger = bus
        SkyNavigation.policy = navigation
        plugin = DuplexPlugin(context, bus)
        channel =
            MethodChannel(bus, "bunny/skydive").apply {
                setMethodCallHandler { call, result ->
                    val args = call.arguments as? Map<*, *> ?: emptyMap<String, String>()
                    val s = current
                    val sid = args["sessionId"] as? String
                    try {
                        val reply: Any? =
                            when (call.method) {
                                "open" -> openWindow(sid, null)
                                "prepareVoice" -> {
                                    val a = activity.get()
                                    if (a != null && a.hasWindowFocus() && s != null && s.id == sid &&
                                        !s.dead && permission(a)) {
                                        s.window.prepare(a) { result.success(it && s === current) }
                                        return@setMethodCallHandler
                                    }
                                    false
                                }
                                "target" -> s?.proof(args) ?: mapOf("ready" to false)
                                "halt" -> {
                                    val cmd = args["commandId"] as? String
                                    val status = if (s == null || !s.matches(args) || cmd.isNullOrBlank() ||
                                        args["op"] !in listOf("pause", "cancel") ||
                                        s.offered?.get("commandId") != cmd || s.offered?.get("op") != args["op"])
                                        "stale" else s.pause(false)
                                    mapOf("commandId" to cmd, "status" to status)
                                }
                                "handoff" -> {
                                    val cmd = args["commandId"] as? String ?: ""
                                    val status =
                                        if (s == null || sid != s.id) "stale"
                                        else s.handoff(args, cmd)
                                    mapOf("commandId" to cmd, "status" to status)
                                }
                                "render" -> s != null && sid == s.id && s.render(args)
                                "collapse" ->
                                    if (s != null && sid == s.id) {
                                        s.window.expand(false)
                                        true
                                    } else false
                                "close" ->
                                    if (s != null && sid == s.id) {
                                        shutdown()
                                        true
                                    } else false
                                else -> return@setMethodCallHandler result.notImplemented()
                            }
                        result.success(reply)
                    } catch (e: Exception) {
                        if (s == null || sid == s.id) shutdown()
                        result.error(
                            (e as? OpenError)?.code ?: "skydive_unavailable",
                            "Skydive unavailable",
                            null,
                        )
                    }
                }
            }
    }

    fun unregister(bus: BinaryMessenger) {
        if (bus !== messenger) return
        channel?.setMethodCallHandler(null)
        channel = null
        plugin?.close()
        plugin = null
        messenger = null
        used.clear()
        shutdown()
    }

    fun shutdown() {
        val s = current ?: return
        s.access.current?.retire()
        s.dead = true
        s.fence.pause()
        BunnyPhoneHost.haltBatch()
        if (Looper.myLooper() != Looper.getMainLooper()) {
            main.post { if (current === s) shutdown() }
            return
        }
        runCatching { s.onRevoked?.invoke(SkyAccess.UNAVAILABLE) }
        DuplexLink.disarm(s.id)
        current = null
        permissionUntil = 0
        s.close()
    }

    fun reconfigure() {
        current?.window?.reconfigure()
    }

    fun pause() {
        current?.pause()
    }

    fun changed(pkg: String?) {
        current?.let { if (it.target == pkg) it.page++ }
    }

    fun protectedPage(epoch: SkydivePolicy.Page) {
        val s = current ?: return
        if (page() !== epoch) return
        s.restricted(SkyAccess.PROTECTED)
        s.access.switch(null, -1, false)
        s.window.invalidatePage()
        s.window.foreground(++s.page, SkyAccess.PROTECTED)
        if (!s.paused) s.pause()
    }

    fun page() = current?.takeUnless { it.dead }?.access?.current

    fun foreground(pkg: String?, windowId: Int) {
        current?.foreground(pkg, windowId)
    }

    // A late grant from a different run must not arm a replacement plan.
    fun checkGrant(args: Map<*, *>) {
        val s = current
        if (s == null) {
            ensurePhone(!args.containsKey("overlaySession"), "phone_stopped")
            return
        }
        ensurePhone(
            s.ready(forGrant = true) && s.valid() && s.samePage(args) &&
                s.approved == args["commandId"] && s.approved != null &&
                s.offered?.get("requestId") == args["id"] &&
                s.offered?.get("question") == args["question"] &&
                args["overlaySession"] == s.id &&
                args["runId"] == s.fence.run &&
                (args["revision"] as? Number)?.toLong() == s.fence.revision &&
                (s.offered?.get("read") == true || s.fence.activate(s.approved!!)),
            "phone_busy",
        )
    }

    fun allowed(app: String) = current?.let { it.target == app && it.ready() && it.valid() } ?: true

    // DuplexLink already holds this fence until GestureResultCallback. Do
    // not attempt a second begin() for global back inside that same action.
    fun executing(page: SkydivePolicy.Page): Boolean {
        val s = current ?: return false
        return s.profile != null && s.access.current === page && s.fence.executing() &&
            s.ready() && s.valid()
    }

    fun execute(app: String, action: () -> Boolean): Boolean {
        val s = current ?: return action()
        ensurePhone(s.target == app && s.ready() && s.valid() && s.fence.begin(), "phone_stopped")
        val completion = s.completion { s.window.paused(true) }
        try {
            ensurePhone(current === s && s.ready() && s.valid(), "phone_stopped")
            return action()
        } finally {
            completion.finish()
        }
    }

    internal class Session(val service: BunnyPhoneService, val id: String, @Volatile var profile: DuplexProfile?) {
        val fence = SkyFence(id)
        @Volatile var accessState = SkyAccess.UNAVAILABLE
            private set
        var onRevoked: ((SkyAccess) -> Unit)? = null

        fun ackPause(show: () -> Unit = { window.paused(true) }) {
            if (!paused || dead) return
            main.post {
                if (current === this && paused && !dead && fence.pause()) show()
            }
        }

        fun completion(show: () -> Unit = { window.paused(true) }) =
            PhoneCompletion(fence) { ackPause(show) }

        fun restricted(state: SkyAccess) {
            if (dead || state == SkyAccess.AVAILABLE) return
            access.current?.retire()
            accessState = state
            runCatching { onRevoked?.invoke(state) }
        }

        var arrival: ((Boolean) -> Unit)? = null
        val access = SkydivePolicy {
            approved = null
            offered = null
            if (arrival == null) fence.invalidatePage()
            BunnyPhoneHost.haltBatch()
        }
        val target get() = access.current?.app.orEmpty()
        val targetId get() = access.current?.id.orEmpty()
        @Volatile var page = 0L
        var offered: Map<*, *>? = null
        var approved: String? = null
        private fun pageId() = "$page:${service.rootInActiveWindow?.windowId}"
        fun matches(a: Map<*, *>) = !dead && a["sessionId"] == id &&
            a["runId"] == fence.run && (a["revision"] as? Number)?.toLong() == fence.revision
        fun samePage(a: Map<*, *>) = a["targetId"] == targetId && a["app"] == target &&
            a["pageId"] == pageId() && service.safeForResume(target)
        fun proof(a: Map<*, *>): Map<String, Any> {
            if (!matches(a) || !ready(forGrant = true) || !valid() || !service.safeForResume(target))
                return mapOf("ready" to false)
            return mapOf("ready" to true, "sessionId" to id, "runId" to fence.run,
                "revision" to fence.revision, "app" to target, "targetId" to targetId, "pageId" to pageId())
        }

        fun decide(cmd: String, allow: Boolean) {
            if (offered?.get("commandId") != cmd || !ready() || !valid() || approved != null) return
            approved = if (allow) cmd else null
            emit(if (allow) "approve" else "deny", value = cmd)
        }
        @Volatile var dead = false
        @Volatile var paused = false
        private val active get() = access.current != null
        lateinit var window: SkyWindow
        private val screen =
            object : BroadcastReceiver() {
                override fun onReceive(c: Context, i: Intent) {
                    if (current === this@Session) {
                        BunnyPhoneHost.clearTarget(service)
                        shutdown()
                    }
                }
            }

        fun streamAllowed() = runCatching {
            active && !dead && window.available &&
                profile?.current(service) == true && valid() && service.safeForResume(target)
        }.getOrDefault(false)

        fun mount() {
            if (profile != null) fence.render(id,"",0L)
            window = SkyWindow(this)
            service.registerReceiver(screen, IntentFilter(Intent.ACTION_SCREEN_OFF))
            window.mount()
        }

        fun ready(forGrant: Boolean = false) =
            !dead &&
                !paused &&
                active &&
                ::window.isInitialized &&
                window.available && (profile == null || window.duplexRunning) &&
                !window.editing &&
                fence.revision >= 0 &&
                (forGrant || !fence.pending())

        fun foreground(pkg: String?, windowId: Int) {
            if (dead || (pkg == service.packageName && window.editing &&
                BunnyPhoneHost.inScope(service, target))) return
            val eligible = pkg != null && BunnyPhoneHost.skyEligible(service, pkg)
            val previous = access.current
            val state = when {
                eligible && windowId >= 0 -> SkyAccess.AVAILABLE
                pkg == null || pkg == service.packageName -> SkyAccess.UNAVAILABLE
                pkg in BunnyPhoneHost.blocked(service) -> SkyAccess.BLOCKED
                else -> SkyAccess.PROTECTED
            }
            accessState = state
            if (previous != null && state != SkyAccess.AVAILABLE) restricted(state)
            if (!access.switch(pkg, windowId, eligible)) {
                if (!active) window.foreground(++page,state)
                return
            }
            page++
            val pending = arrival
            if (previous != null) window.invalidatePage()
            window.foreground(page,state)
            if (!active && previous != null && !paused) pause()
            pending?.invoke(active && valid() && service.safeForResume(target))
            // Optional invalidation hint only. Consumers must request a fresh
            // proof; neither this notification nor the target id is authority.
            if (profile == null && pending == null) channel?.invokeMethod("foregroundChanged", mapOf("sessionId" to id,
                "runId" to fence.run, "revision" to fence.revision,
                "targetId" to access.current?.id, "ready" to active))
            if (active) {
                window.targetReady()
            } else {
                window.notice("当前页面不可操作，请手动切换到普通应用")
            }
        }

        fun stamp() =
            SkyStamp(
                id,
                fence.run,
                maxOf(0, fence.revision),
                UUID.randomUUID().toString(),
                target,
                android.os.Process.myUid(),
            )

        fun emit(type: String, stamp: SkyStamp = stamp(), value: Any? = null) {
            if (dead && type !in setOf("close", "voiceCancelled", "pause")) return
            if (profile != null) {
                if (::window.isInitialized) window.engineEvent(type, value as? String)
                return
            }
            val data =
                mutableMapOf<String, Any>(
                    "sessionId" to id,
                    "runId" to stamp.run,
                    "revision" to stamp.revision,
                    "type" to type,
                )
            if (
                type.startsWith("press") ||
                    type.startsWith("voice") ||
                    type in setOf("recordingStarted", "recognizing", "transcript")
            )
                data["pressId"] = stamp.press
            if (type == "pressStarted" || type == "submit") data["targetId"] = targetId
            if (type == "submit") data["commandId"] = window.pendingSubmitId ?: return
            if (value != null)
                data[
                    when (type) {
                        "select" -> "selection"
                        "approve", "deny" -> "commandId"
                        "pause" -> "status"
                        "voiceError" -> "code"
                        else -> "text"
                    }] = value
            channel?.invokeMethod(
                "event",
                data,
                object : MethodChannel.Result {
                    override fun success(result: Any?) {
                        if (current !== this@Session || dead) return
                        if (type == "submit") {
                            val id = data["commandId"] as String
                            val ack = result as? Map<*, *>
                            window.submissionResult(id, matches(data) && ack?.get("commandId") == id &&
                                ack["accepted"] == true)
                            return
                        }
                        // Business refusals and stale voice events are not host failures.
                        if (result == false && type == "approve" && matches(data) &&
                            approved != null && approved == data["commandId"]) {
                            fence.invalidatePage()
                            approved = null
                            offered = null
                            window.invalidatePage()
                            window.notice("授权已失效，请重新核对页面")
                        }
                        if (result == false && type == "resume" && matches(data) && !paused) {
                            pause(false)
                            window.notice("继续未获确认，请核对当前页面与动作结果")
                        }
                    }

                    override fun error(code: String, message: String?, details: Any?) =
                        notImplemented()

                    override fun notImplemented() {
                        if (current === this@Session) {
                            BunnyPhoneHost.clearTarget(service)
                            shutdown()
                        }
                    }
                },
            )
        }

        fun pause(notify: Boolean = true): String {
            paused = true
            val safe = fence.pause()
            BunnyPhoneHost.haltBatch()
            window.paused(safe)
            val status = if (safe) "stopped" else "unknown"
            if (notify) emit("pause", value = status)
            return status
        }

        fun resume() {
            if (
                !paused || !active || !valid() || !service.safeForResume(target) || !fence.resume()
            ) {
                window.notice("请先返回可操作的应用")
                return
            }
            paused = false
            window.resumed()
            emit("resume")
        }

        fun valid(): Boolean {
            val bound = access.current ?: return false
            if (dead || service !== BunnyPhoneHost.service ||
                !BunnyPhoneHost.inScope(service, bound.app) ||
                service.getSystemService(KeyguardManager::class.java)!!.isKeyguardLocked) return false
            val root = service.rootInActiveWindow ?: return false
            return access.accepts(bound, root.packageName?.toString(), root.windowId)
        }

        fun render(a: Map<*, *>): Boolean {
            val run = a["runId"] as? String ?: ""
            val revision = (a["revision"] as? Number)?.toLong() ?: return false
            if (profile != null && (a["sessionId"]!=id || !window.duplexRunning || !streamAllowed())) return false
            val offer = a["approval"] as? Map<*, *>
            // A delayed model render must not resurrect the previous prompt or
            // advance the fence. Acknowledge the stale render without applying it.
            if (profile == null && offer?.get("op") == "phone_flow" &&
                (access.current == null || offer["targetId"] != targetId)) return true
            if (dead || !fence.render(id, run, revision)) return false
            if (offered != offer) approved = null
            offered = offer
            window.render(a)
            return true
        }

        fun handoff(a: Map<*, *>, cmd: String): String {
            if (!matches(a) || !valid() || !samePage(a) || approved != cmd ||
                offered?.get("nextRunId") != a["nextRunId"]) return "stale"
            val before = fence.pending()
            if (!before && !ready()) return "stale"
            val status =
                fence.handoff(
                    id,
                    a["runId"] as? String ?: "",
                    (a["revision"] as? Number)?.toLong() ?: return "stale",
                    a["nextRunId"] as? String ?: "",
                    cmd,
                )
            if (!before && fence.pending()) {
                BunnyPhoneHost.haltBatch()
                if (status == "unknown") {
                    paused = true
                    window.paused(fence.pause())
                }
            }
            return status
        }

        fun close() {
            arrival?.invoke(false)
            onRevoked = null
            access.close()
            runCatching { service.unregisterReceiver(screen) }
            if (::window.isInitialized) window.close()
            emit("close")
        }
    }
}
