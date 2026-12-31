// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.IntentFilter
import android.content.Intent
import android.graphics.Rect
import io.github.ccch1mneyyy.dsh_app.bot.duplex.engine.Frame
import io.github.ccch1mneyyy.dsh_app.bot.duplex.engine.Profile
import io.github.ccch1mneyyy.dsh_app.bot.duplex.engine.WindowGrant
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo as Node
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import io.github.ccch1mneyyy.dsh_app.phone.a11y.ScreenMask
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit

private fun horizontalAction(target: String): Node.AccessibilityAction? = when (target) {
    "left" -> Node.AccessibilityAction.ACTION_SCROLL_LEFT
    "right" -> Node.AccessibilityAction.ACTION_SCROLL_RIGHT
    else -> null
}

private val protectedAction = Regex("删除|移除|清空|发送|提交|下单|购买|转账|授权|允许|分享|发布|确认|安装|卸载|拨打|delete|remove|clear all|send|submit|buy|purchase|transfer|allow|share|publish|confirm|install|call now", RegexOption.IGNORE_CASE)

// Coalesce changes during a scan into one trailing scan, including a late login sheet.
internal class PhoneScans {
    private val pending = AtomicBoolean()
    private val dirty = AtomicBoolean()
    fun submit(executor: java.util.concurrent.Executor, scan: () -> Unit) {
        dirty.set(true)
        if (!pending.compareAndSet(false, true)) return
        try {
            executor.execute {
                dirty.set(false)
                try { scan() } finally {
                    pending.set(false)
                    if (dirty.get()) submit(executor, scan)
                }
            }
        } catch (_: java.util.concurrent.RejectedExecutionException) {
            pending.set(false) // service destroyed
        }
    }
}

/** Selected-window access only. No coordinate injection, clipboard or legacy bridge. */
class BunnyPhoneService : AccessibilityService() {
    private val main = Handler(Looper.getMainLooper())
    private var listening = false
    private val changes = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (BunnyPhoneHost.service !== this@BunnyPhoneService) return
            if (intent.action == Intent.ACTION_SCREEN_OFF) BunnyPhoneHost.stop()
            else invalidatePolicy(intent.data?.schemeSpecificPart)
        }
    }

    override fun onServiceConnected() {
        if (!listening) {
            registerReceiver(changes, IntentFilter(Intent.ACTION_SCREEN_OFF))
            registerReceiver(changes, IntentFilter().apply {
                addDataScheme("package")
                addAction(Intent.ACTION_PACKAGE_ADDED)
                addAction(Intent.ACTION_PACKAGE_CHANGED)
                addAction(Intent.ACTION_PACKAGE_REPLACED)
                addAction(Intent.ACTION_PACKAGE_REMOVED)
            })
            listening = true
        }
        BunnyPhoneHost.connected(this)
        refreshForeground()
    }

    internal fun invalidatePolicy(pkg: String?) = BunnyPhoneHost.invalidate(this,pkg)
    internal fun foregroundPackage(): String? = runCatching {
        unlocked()
        rootInActiveWindow?.packageName?.toString()
    }.getOrNull()

    private fun detachPolicy() {
        if (listening) unregisterReceiver(changes)
        listening = false
        BunnyPhoneHost.disconnected(this)
    }
    override fun onInterrupt() { BunnyPhoneHost.stop() }
    override fun onUnbind(intent: Intent?): Boolean {
        detachPolicy()
        return super.onUnbind(intent)
    }
    private val monitor = Executors.newSingleThreadExecutor()
    override fun onDestroy() {
        detachPolicy()
        monitor.shutdownNow()
        super.onDestroy()
    }
    @Volatile private var foreground: WindowSession? = null
    override fun onConfigurationChanged(newConfig: android.content.res.Configuration) {
        super.onConfigurationChanged(newConfig)
        BunnyPhoneHost.configurationChanged(this)
        SkydiveBridge.reconfigure()
    }

    internal fun refreshForeground() {
        if (BunnyPhoneHost.service !== this) return
        val root = runCatching { unlocked(); rootInActiveWindow }.getOrNull()
        val pkg = root?.packageName?.toString()
        BunnyPhoneHost.foreground(this, pkg)
        if (SkydiveBridge.opened) SkydiveBridge.foreground(pkg, root?.windowId ?: -1)
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event?.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED ||
            event?.eventType == AccessibilityEvent.TYPE_WINDOWS_CHANGED) refreshForeground()
        if (SkydiveBridge.opened && event != null) when (event.eventType) {
            AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED, AccessibilityEvent.TYPE_VIEW_SCROLLED,
            AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED, AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED ->
                SkydiveBridge.changed(event.packageName?.toString())
        }
        val owner = foreground ?: return
        if (event == null) return
        if (event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED &&
            event.packageName?.toString() != owner.app && rootInActiveWindow?.packageName?.toString() != owner.app) {
            BunnyPhoneHost.stop(owner)
            return
        }
        // A login sheet can appear while waiting for the next model response.
        owner.scans.submit(monitor) {
            if (foreground === owner) {
                try {
                    snapshot(owner.app)
                } catch (e: PhoneStop) {
                    if (e.reason !in setOf("window_missing","unreadable_screen")) BunnyPhoneHost.stop(owner)
                } catch (_: Exception) { BunnyPhoneHost.stop(owner) }
            }
        }
    }
    internal fun canCaptureWindow() = Build.VERSION.SDK_INT >= 34 &&
        ((serviceInfo?.capabilities ?: 0) and android.accessibilityservice.AccessibilityServiceInfo.CAPABILITY_CAN_TAKE_SCREENSHOT) != 0

    // The caller must bind a revocable grant to this account, foreground
    // target, user and explicit continuous visual consent (not a one-shot token).
    @android.annotation.TargetApi(34)
    internal fun duplexLabels(app: String): String {
        val epoch = requireNotNull(SkydiveBridge.page())
        val v = snapshot(app, streaming = true)
        require(v.safeForImage && epoch === SkydiveBridge.page())
        return v.labels().joinToString("\n").take(4096)
    }
    internal fun duplexWindow(app: String, authorized: () -> Boolean): WindowGrant {
        val service = this
        val session = requireNotNull(SkydiveBridge.sessionId)
        require(SkydiveBridge.page()?.app == app)
        return object : WindowGrant {
            override fun valid(): Boolean {
                val page = SkydiveBridge.page() ?: return false
                return BunnyPhoneHost.service === service && canCaptureWindow() &&
                    session == SkydiveBridge.sessionId && authorized() && safeForResume(page.app) &&
                    SkydiveBridge.page() === page
            }

            override fun capture(profile: Profile): Frame? {
                val epoch = SkydiveBridge.page() ?: return null
                val app = epoch.app
                fun verify() { ensurePhone(SkydiveBridge.page() === epoch && valid(), "phone_stopped") }
                verify()
                val before = snapshot(app, streaming = true)
                if (!before.safeForImage || epoch.window != before.window) return null
                fun layout(v: View) = v.items.map { it.label to Rect().also(it.node::getBoundsInWindow) }
                val positions = layout(before)
                val nodes = before.labels()
                fun current(): Boolean {
                    verify()
                    val after = snapshot(app, streaming = true)
                    return after.safeForImage && after.window == before.window &&
                        after.labels() == nodes && layout(after) == positions
                }
                var width = 0
                var height = 0
                val bytes = PhoneScreenshot.take(service, before.window, profile.edge, profile.quality,
                    ::verify, { w,h -> width = w; height = h }) ?: return null
                var accepted = false
                try {
                    verify()
                    if (PhoneOcrPolicy.needed(nodes) &&
                        PhoneOcrPolicy.filter(nodes, PhoneOcr.read(bytes)) == null) return null
                    if (!current()) return null
                    accepted = true
                    return Frame(bytes, width, height, epoch::enqueue, ::current)
                } finally {
                    if (!accepted) bytes.fill(0)
                }
            }
        }
    }

    internal fun surface(): PhoneSurface = WindowSession()
    @android.annotation.TargetApi(34)
    internal fun duplexGesture(app: String, step: Map<*, *>, valid: () -> Boolean,
        reply: (Map<String,Any>) -> Unit) {
        val denied = mapOf("error" to "denied")
        val epoch = SkydiveBridge.page() ?: return reply(denied)
        fun fresh() = epoch === SkydiveBridge.page() && epoch.app == app &&
            valid() && SkydiveBridge.executing(epoch)
        if (!fresh() || !snapshot(app).safeForImage) return reply(denied)
        val op = step["op"]
        if (op == "back") {
            val ok = fresh() && performGlobalAction(GLOBAL_ACTION_BACK)
            return reply(if (ok) mapOf("ok" to true) else denied)
        }
        if (op !in listOf("tap","long_press","swipe","drag")) return reply(denied)
        // Refuse split windows, other displays and overlays above the authorized app.
        val root = requireNotNull(rootInActiveWindow)
        val target = windows.single { it.id == root.windowId && it.isActive }
        val bounds = Rect().also(target::getBoundsInScreen)
        if (target.displayId != 0 || bounds.isEmpty || windows.any {
            it.layer > target.layer && it.type != android.view.accessibility.AccessibilityWindowInfo.TYPE_ACCESSIBILITY_OVERLAY &&
                Rect.intersects(bounds,Rect().also(it::getBoundsInScreen))
        }) return reply(denied)
        fun coord(key: String, origin: Int, span: Int): Float {
            val n = (step[key] as Number).toInt()
            require(n in 0..999)
            return origin+n*(span-1)/999f
        }
        val path = android.graphics.Path().apply {
            moveTo(coord("x",bounds.left,bounds.width()),coord("y",bounds.top,bounds.height()))
            if (op=="drag" || op=="swipe")
                lineTo(coord("end_x",bounds.left,bounds.width()),coord("end_y",bounds.top,bounds.height()))
        }
        val area = android.graphics.RectF()
        path.computeBounds(area, true)
        area.inset(-2f, -2f)
        if (windows.any {
            val other = Rect().also(it::getBoundsInScreen)
            (it.id != target.id && it.type == android.view.accessibility.AccessibilityWindowInfo.TYPE_APPLICATION && it.isInPictureInPictureMode) ||
                (it.layer > target.layer && android.graphics.RectF.intersects(area,android.graphics.RectF(other)))
        }) return reply(denied)
        val duration = when(op) {
            "tap" -> 70L
            "long_press" -> 650L
            else -> (step["duration_ms"] as Number).toLong().also { require(it in 50..3000) }
        }
        val gesture = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path,0,duration)).build()
        var done = false
        fun finish(result: Map<String,Any>) {
            if (done) return
            done = true
            reply(if (epoch === SkydiveBridge.page()) result else mapOf("unknown" to true))
        }
        if (!fresh() || !dispatchGesture(gesture, object : GestureResultCallback() {
            override fun onCompleted(g: GestureDescription) = finish(mapOf("ok" to true))
            override fun onCancelled(g: GestureDescription) = finish(mapOf("unknown" to true))
        },main)) return finish(denied)
        main.postDelayed({ finish(mapOf("unknown" to true)) },duration+1500)
    }

    private class Item(val node: Node, val label: String, val editable: Boolean)
    private class View(val items: List<Item>, val window: Int, val safeForImage: Boolean) {
        fun labels() = items.mapNotNull {
            if (it.label.isBlank()) null else (if (it.editable) "[input] " else "") + ScreenMask.mask(it.label)
        }
    }

    private fun unlocked() {
        ensurePhone(getSystemService(PowerManager::class.java)!!.isInteractive &&
            !getSystemService(KeyguardManager::class.java)!!.isKeyguardLocked,"locked")
    }
    private fun guard(node: Node) {
        ensurePhone(!PhoneSafety.protectedInput(node.isPassword,node.inputType),"protected_screen")
        ensurePhone(!PhoneSafety.protected(node.viewIdResourceName?.substringAfter(":id/")) &&
            !PhoneSafety.protected(node.hintText) && !PhoneSafety.protected(node.contentDescription) &&
            (node.isEditable || !PhoneSafety.protected(node.text)) &&
            (Build.VERSION.SDK_INT < 28 || !PhoneSafety.protected(node.paneTitle)) &&
            node.className?.toString() != "android.webkit.WebView","protected_screen")
    }
    // Resume only checks the active root. Full traversal still requires a fresh PhoneGate plan.
    internal fun safeForResume(app: String): Boolean = runCatching {
        unlocked()
        ensurePhone(BunnyPhoneHost.inScope(this,app),"app_changed")
        val root = requireNotNull(rootInActiveWindow)
        if (SkydiveBridge.opened) ensurePhone(SkydiveBridge.page()?.window == root.windowId,"window_changed")
        ensurePhone(root.packageName?.toString()==app && BunnyPhoneHost.inScope(this,app),"app_changed")
        val page = SkydiveBridge.page()
        try {
            guard(root)
        } catch (stop: PhoneStop) {
            if (page != null && page.app == app && page.window == root.windowId)
                main.post { SkydiveBridge.protectedPage(page) }
            throw stop
        }
        root.childCount>0
    }.getOrDefault(false)

    private fun snapshot(app: String, streaming: Boolean = false): View {
        val epoch = SkydiveBridge.page()
        try {
            return inspect(app, streaming)
        } catch (stop: PhoneStop) {
            if (epoch != null && stop.reason == "protected_screen")
                main.post { SkydiveBridge.protectedPage(epoch) }
            throw stop
        }
    }

    @Synchronized private fun inspect(app: String, streaming: Boolean): View {
        unlocked()
        ensurePhone((streaming || SkydiveBridge.allowed(app)) && BunnyPhoneHost.inScope(this,app),"app_changed")
        val epoch = SkydiveBridge.page()
        val root = rootInActiveWindow ?: throw PhoneStop("window_missing")
        if (SkydiveBridge.opened) ensurePhone(epoch?.app == app && epoch.window == root.windowId,"window_changed")
        ensurePhone(root.packageName?.toString() == app,"app_changed")
        val queue = ArrayDeque<Node>()
        queue.add(root)
        var visited = 0
        var safeForImage = true
        val items = mutableListOf<Item>()
        while (queue.isNotEmpty()) {
            ensurePhone(SkydiveBridge.page() === epoch,"window_changed")
            val node = queue.removeFirst()
            ensurePhone(++visited <= 600 && node.childCount + queue.size <= 600,"tree_too_large")
            repeat(node.childCount) { queue.add(node.getChild(it) ?: throw PhoneStop("incomplete_tree")) }
            if (!node.isVisibleToUser) continue
            ensurePhone(node.packageName?.toString() == app,"app_changed")
            guard(node)
            // Text redaction alone cannot protect the equivalent pixels.
            if (node.isEditable || listOf(node.text,node.contentDescription,node.hintText).any {
                    it != null && (PhoneSafety.secretText(it.toString()) || ScreenMask.mask(it.toString()) != it.toString())
                }) safeForImage = false
            // Never return an editable field's existing value.
            val label = (if (node.isEditable) node.hintText
                else node.text ?: node.contentDescription)?.toString()?.trim().orEmpty()
            val safe = if (PhoneSafety.secretText(label)) "[redacted]" else label
            if (safe.isNotEmpty() || node.isScrollable) items.add(Item(node,safe,node.isEditable))
        }
        ensurePhone(items.isNotEmpty(),"unreadable_screen")
        ensurePhone(SkydiveBridge.page() === epoch && BunnyPhoneHost.inScope(this,app),"app_changed")
        return View(items,root.windowId,safeForImage)
    }

    private inner class WindowSession : PhoneSurface {
        @Volatile private var overlay: PhoneOverlay? = null
        lateinit var app: String
        val scans = PhoneScans()
        private fun requireOverlay() = ensurePhone(!closed && overlay?.visible == true,"phone_stopped")
        @Volatile private var closed = false
        private var window = -1
        private fun show(app: String,check: () -> Unit, foregroundOnly: Boolean = false) {
            val future = FutureTask<PhoneOverlay> {
                check()
                unlocked()
                ensurePhone(!closed,"phone_stopped")
                val ui = PhoneOverlay(this@BunnyPhoneService) { BunnyPhoneHost.stop(this) }
                overlay = ui
                ui.show(SkydiveBridge.opened)
                ui
            }
            main.post(future)
            future.get(3,TimeUnit.SECONDS).awaitLayout()
            val open = FutureTask<Unit> {
                check()
                requireOverlay()
                unlocked()
                if (foregroundOnly) {
                    ensurePhone(SkydiveBridge.opened && SkydiveBridge.allowed(app) &&
                        rootInActiveWindow?.packageName?.toString() == app,"app_not_visible")
                    return@FutureTask
                }
                if (SkydiveBridge.opened) {
                    ensurePhone(SkydiveBridge.allowed(app),"app_changed")
                    return@FutureTask
                }
                val launch = packageManager.getLaunchIntentForPackage(app) ?: throw PhoneStop("app_missing")
                ensurePhone(launch.component?.packageName == app,"app_changed")
                startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
            main.post(open)
            open.get(3,TimeUnit.SECONDS)
        }
        override fun close() {
            closed = true
            captured = null
            if (foreground === this) foreground = null
            main.post {
                overlay?.close()
                overlay = null
            }
        }
        override fun beginForeground(app: String, check: () -> Unit): List<String> {
            check()
            unlocked()
            ensurePhone(rootInActiveWindow?.packageName?.toString() == app,"app_not_visible")
            this.app = app
            show(app,check,true)
            check()
            requireOverlay()
            foreground = this
            if (closed) { foreground = null; throw PhoneStop("phone_stopped") }
            val view = snapshot(app)
            check()
            window = view.window
            return view.labels()
        }
        override fun begin(app: String, check: () -> Unit): List<String> {
            this.app = app
            show(app,check)
            val until = SystemClock.elapsedRealtime()+5000
            do {
                check()
                if (rootInActiveWindow?.packageName?.toString() == app) {
                    Thread.sleep(180)
                    check()
                    requireOverlay()
                    foreground = this
                    if (closed) { foreground = null; throw PhoneStop("phone_stopped") }
                    val view = snapshot(app)
                    check()
                    window = view.window
                    return view.labels()
                }
                Thread.sleep(90)
            } while (SystemClock.elapsedRealtime() < until)
            throw PhoneStop("app_not_visible")
        }

        // Window coordinates share the unscaled capture origin, including in split screen.
        private var captured: List<Pair<String,Rect>>? = null
        private var width = 0
        private var height = 0

        @android.annotation.TargetApi(34)
        private fun layout(view: View) = view.items.map {
            it.label to Rect().also(it.node::getBoundsInWindow)
        }

        override fun observeFrame(app: String, check: () -> Unit, labels: (List<String>) -> Unit): ByteArray? {
            captured = null
            if (Build.VERSION.SDK_INT < 34 || !canCaptureWindow()) return null
            fun verified(): View {
                check()
                requireOverlay()
                val view = snapshot(app)
                ensurePhone(view.window == window && foreground === this,"window_changed")
                return view
            }
            val before = verified()
            if (!before.safeForImage) return null
            val positions = layout(before)
            val bytes = PhoneScreenshot.take(this@BunnyPhoneService,window,check) { w,h ->
                width = w
                height = h
            }
            if (bytes == null) return null
            var delivered = false
            try {
                check()
                val nodes = before.labels()
                val extra = if (PhoneOcrPolicy.needed(nodes)) {
                    PhoneOcrPolicy.filter(nodes, PhoneOcr.read(bytes)) ?: return null
                } else emptyList()
                val after = verified()
                if (!after.safeForImage || nodes != after.labels() || positions != layout(after)) return null
                labels(extra)
                captured = positions
                delivered = true
                return bytes
            } finally {
                if (!delivered) bytes.fill(0)
            }
        }

        override fun inspect(app: String, check: () -> Unit): List<String> {
            check()
            requireOverlay()
            val view = snapshot(app)
            ensurePhone(view.window == window,"window_changed")
            return view.labels()
        }

        override fun step(app: String, step: PhoneStep, check: () -> Unit): List<String> {
            val deadline = SystemClock.elapsedRealtime()+3000
            var view: View
            var matches: List<Item>
            val previous = captured
            captured = null
            var hit: Rect? = null
            do {
                check()
                requireOverlay()
                view = snapshot(app)
                ensurePhone(view.window == window,"window_changed")
                matches = view.items.filter {
                    if (step.op == "scroll") it.node.isScrollable &&
                        (horizontalAction(step.target)?.let { action -> it.node.actionList.contains(action) } ?: true)
                    else it.label == step.target && it.label != "[redacted]" && (step.op != "input" || it.editable)
                }
                if (step.point != null) {
                    ensurePhone(Build.VERSION.SDK_INT >= 34 && previous != null &&
                        view.safeForImage && previous == layout(view),"stale_frame")
                    val candidates = previous!!.indices.filter { i ->
                        val r = previous[i].second
                        view.items[i] in matches && view.items[i].node.isClickable &&
                            step.point.hits(width,height,r.left,r.top,r.right,r.bottom)
                    }
                    val i = candidates.singleOrNull() ?: throw PhoneStop("point_mismatch")
                    hit = previous[i].second
                    matches = listOf(view.items[i])
                }
                if (matches.isNotEmpty()) break
                ensurePhone(step.op != "expect" && SystemClock.elapsedRealtime()<deadline,"target_missing")
                Thread.sleep(100)
            } while (true)
            if (step.op in setOf("wait","expect")) return view.labels()
            ensurePhone(matches.size == 1,"ambiguous_target")
            val item = matches.single()
            val node = item.node
            val originalText = if (node.isEditable) null else node.text?.toString()
            val originalHint = node.hintText?.toString()
            val originalDescription = node.contentDescription?.toString()
            ensurePhone(!protectedAction.containsMatchIn(item.label) &&
                !protectedAction.containsMatchIn(node.contentDescription?.toString().orEmpty()) &&
                !(step.value != null && PhoneSafety.sensitiveValue(step.value)),"protected_action")
            check()
            unlocked()
            ensurePhone(node.refresh() && node.isVisibleToUser && node.isEnabled && !node.isPassword &&
                node.windowId == window && node.packageName?.toString() == app &&
                node.isEditable == item.editable && (item.editable || node.text?.toString() == originalText) && node.hintText?.toString() == originalHint &&
                node.contentDescription?.toString() == originalDescription &&
                rootInActiveWindow?.let { it.windowId == window && it.packageName?.toString() == app } == true,"stale_target")
            guard(node)
            if (hit != null) ensurePhone(Build.VERSION.SDK_INT >= 34 &&
                hit == Rect().also(node::getBoundsInWindow),"stale_target")
            val bounds = Rect().also(node::getBoundsInScreen)
            ensurePhone(!bounds.isEmpty,"stale_target")
            requireOverlay()
            check()
            val accepted = SkydiveBridge.execute(app) {
                check()
                when (step.op) {
                    "tap" -> node.isClickable && node.performAction(Node.ACTION_CLICK)
                    "long_press" -> !node.isEditable && node.isLongClickable && node.performAction(Node.ACTION_LONG_CLICK)
                    "input" -> node.isEditable && node.performAction(Node.ACTION_SET_TEXT,Bundle().apply {
                        putCharSequence(Node.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,step.value)
                    })
                    "scroll" -> node.isScrollable && (horizontalAction(step.target)?.let { action ->
                        node.actionList.contains(action) && node.performAction(action.id)
                    } ?: node.performAction(if (step.target=="down") Node.ACTION_SCROLL_FORWARD else Node.ACTION_SCROLL_BACKWARD))
                    else -> false
                }
            }
            ensurePhone(accepted,"action_rejected")
            check()
            main.post { if (!closed) overlay?.mark(bounds,step) }
            // The pointer is visual feedback, never a completion barrier.
            val before = view.labels()
            fun verified(after: View): List<String> {
                check()
                requireOverlay()
                val latest = snapshot(app)
                ensurePhone(after.window == latest.window,"window_changed")
                window = latest.window
                return latest.labels()
            }
            do {
                Thread.sleep(120)
                check()
                val after = snapshot(app)
                if (step.op == "input") {
                    if (after.window == window && node.refresh() && !node.isPassword && node.text?.toString()==step.value)
                        return verified(after)
                } else if (after.labels() != before || after.window != window ||
                    (step.op == "tap" && item.editable && node.refresh() && node.isFocused)) {
                    return verified(after)
                }
            } while (SystemClock.elapsedRealtime()<deadline)
            throw PhoneStop("effect_unverified")
        }
    }
}
