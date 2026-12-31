// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import android.content.res.Configuration
import android.graphics.*
import android.graphics.drawable.GradientDrawable
import android.os.*
import android.text.*
import android.view.*
import android.view.WindowManager.LayoutParams as Params
import android.view.inputmethod.InputMethodManager
import android.widget.*
import kotlin.math.*

/**
 * One control per user-opened session. The caption has no input channel or independent lifetime.
 */
internal class SkyWindow(private val owner: SkydiveBridge.Session) {
    private val c = owner.service
    private val duplex = owner.profile != null
    private val wm = c.getSystemService(WindowManager::class.java)!!
    private val ime = c.getSystemService(InputMethodManager::class.java)!!
    private val main = Handler(Looper.getMainLooper())
    private val config
        get() = c.resources.configuration

    private fun dp(v: Int) = (v * c.resources.displayMetrics.density).roundToInt()

    private val dark
        get() =
            config.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES

    private val ink
        get() = if (dark) Color.WHITE else Color.BLACK

    private val slop
        get() = ViewConfiguration.get(c).scaledTouchSlop

    private val distance
        get() = dp(64)

    private val margin
        get() = dp(16)

    private fun params(passive: Boolean = false) =
        Params(
                -2,
                -2,
                Params.TYPE_ACCESSIBILITY_OVERLAY,
                Params.FLAG_NOT_FOCUSABLE or
                    Params.FLAG_NOT_TOUCH_MODAL or
                    Params.FLAG_LAYOUT_IN_SCREEN or
                    Params.FLAG_SECURE or
                    (if (passive) Params.FLAG_NOT_TOUCHABLE else Params.FLAG_WATCH_OUTSIDE_TOUCH),
                PixelFormat.TRANSLUCENT,
            )
            .apply {
                gravity = Gravity.TOP or Gravity.LEFT
                softInputMode = Params.SOFT_INPUT_ADJUST_NOTHING
                if (Build.VERSION.SDK_INT >= 30) setFitInsetsTypes(0)
            }

    private val p = params()
    private val sub = params(true)
    private val root =
        object : LinearLayout(c) {
                override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
                    super.onWindowFocusChanged(hasWindowFocus)
                    if (hasWindowFocus && editing)
                        ime.showSoftInput(draft, InputMethodManager.SHOW_IMPLICIT)
                }

                override fun onWindowVisibilityChanged(visibility: Int) {
                    super.onWindowVisibilityChanged(visibility)
                    if (visibility != View.VISIBLE && available && !owner.dead)
                        SkydiveBridge.shutdown()
                }

                override fun dispatchTouchEvent(e: MotionEvent): Boolean {
                    if (e.actionMasked == MotionEvent.ACTION_OUTSIDE) {
                        focus(false)
                        return false
                    }
                    if (e.actionMasked == MotionEvent.ACTION_POINTER_DOWN) {
                        interrupt()
                        dragging = false
                    }
                    return super.dispatchTouchEvent(e)
                }

                override fun onDetachedFromWindow() {
                    super.onDetachedFromWindow()
                    available = false
                    if (!owner.dead) SkydiveBridge.shutdown()
                }
            }
            .apply { orientation = LinearLayout.VERTICAL }
    private val header = LinearLayout(c)
    private val row = LinearLayout(c)
    private val options = HorizontalScrollView(c)
    private val choices = LinearLayout(c)
    private val submissions = SkyDraft()
    val pendingSubmitId get() = submissions.pending
    private val draft: EditText =
        EditText(c).apply {
            hint = "输入指令"
            setSingleLine(true)
            setTextSize(15f)
            isFocusableInTouchMode = true
            imeOptions =
                android.view.inputmethod.EditorInfo.IME_ACTION_SEND or
                    android.view.inputmethod.EditorInfo.IME_FLAG_NO_EXTRACT_UI
            setOnEditorActionListener { _, action, _ ->
                if (action == android.view.inputmethod.EditorInfo.IME_ACTION_SEND) {
                    submit()
                    true
                } else false
            }
            setOnTouchListener { _, e ->
                if (e.actionMasked == MotionEvent.ACTION_DOWN) focus(true)
                false
            }
        }

    private fun label(text: String, desc: String = text, click: (() -> Unit)? = null) =
        TextView(c).apply {
            this.text = text
            contentDescription = desc
            gravity = Gravity.CENTER
            textSize = 14f
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
            minHeight = dp(48)
            minWidth = dp(48)
            setTextColor(ink)
            click?.let { setOnClickListener { it() } }
        }

    private val status = label("等待页面核验").apply { contentDescription = null }
    private val shrink = label("−", "收起") { expand(!expanded) }
    private val pause = label("暂停", "暂停动作") { if (owner.paused) owner.resume() else owner.pause() }
    private val end = label("结束", if (duplex) "断开会话并关闭悬浮窗" else "结束任务并关闭悬浮窗") { SkydiveBridge.shutdown() }
    private val model =
        label("模型", "模型和思考") {
            if (!holding()) {
                focus(false)
                if (choices.childCount == 0) notice("等待模型设置")
                else {
                    options.visibility =
                        if (options.visibility == View.VISIBLE) View.GONE else View.VISIBLE
                    invalidatePosition()
                }
            }
        }
    private val toggle =
        ImageButton(c).apply {
            setBackgroundColor(0)
            setOnClickListener { switch() }
        }
    private val hold = label("按住说话").apply { contentDescription = null }
    private val send = label("发送", "发送文字") { submit() }
    private val caption =
        TextView(c).apply {
            gravity = Gravity.CENTER
            setTextColor(Color.WHITE)
            textSize = 16f
            maxLines = 2
            background =
                GradientDrawable().apply {
                    setColor(Color.BLACK)
                    setStroke(dp(1), 0xff555555.toInt())
                }
            setPadding(dp(12), dp(6), dp(12), dp(6))
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }
    private var captionAdded = false
    private val captions = SkyCaptions()
    private var pendingText = ""
    private var waiting = false
    private var complete = false
    private var posted = false
    private val update = Runnable {
        posted = false
        page(pendingText)
    }
    private val advance = Runnable {
        val text = caption.text.toString()
        val layout = caption.layout
        val end =
            if (layout != null && layout.lineCount > 0)
                layout.getLineEnd(minOf(1, layout.lineCount - 1))
            else text.length
        if (end in 1 until text.length) page(text.substring(end))
        else if (!waiting) {
            if (complete) captions.clear()
            page("")
        }
    }

    private fun page(text: String) {
        main.removeCallbacks(advance)
        if (text != caption.text.toString()) {
            caption.text = text
            place()
        }
        if (text.isNotEmpty())
            main.postDelayed(advance, maxOf(3000L, minOf(text.length, 64) * 140L))
    }

    private fun clear() {
        captions.clear()
        main.removeCallbacks(update)
        posted = false
        pendingText = ""
        page("")
    }

    private val presentation = SkyPresentation()
    private var retired = false
    private val disabled get() = owner.dead || retired || presentation.restricted || owner.access.current == null
    private var expanded = true
    private var dragging = false
    private var right = false
    private var animating = 0
    private var settled = false
    private var pointer = -1
    private var outside = false
    private var start = 0L
    private var maximumMs = 0L
    private var slide = SkySlide(distance, slop)
    private var bounds: SkyBounds? = null
    private var offset = 0
    private var room = false
    private var activity = "待命"
    private var savedStart = 0
    private var savedEnd = 0
    @Volatile
    var available = false
        private set

    @Volatile
    var editing = false
        private set

    private val panel = if (duplex) DuplexPanel(owner, ::notice, ::spoken, ::clear) else null
    val duplexRunning get() = panel?.running == true
    fun engineEvent(type: String, value: String?) { panel?.event(type,value) }

    private fun spoken(text: String, done: Boolean) {
        if (owner.dead || disabled) return
        pendingText = text
        complete = done
        waiting = false
        main.removeCallbacks(advance)
        if (!posted) {
            posted = true
            main.postDelayed(update,70)
        }
    }

    private val recorder = if (duplex) null else SkydiveBridge.voiceFactory
            ?.invoke(c) { data -> main.post { if (!owner.dead) voiceEvent(data) } }
    fun prepare(activity: android.app.Activity, reply: (Boolean) -> Unit) {
        if (duplex) {
            DuplexLink.prepare(activity, owner.id, reply)
        } else recorder?.prepare(activity, reply) ?: reply(false)
    }
    private val input = recorder?.let { voice ->
                SkyInput(voice) { type, id, text -> owner.emit(type, id, text.ifEmpty { null }) }
            }
    private val voiceMode
        get() = input?.voiceMode ?: unavailableMode

    private var unavailableMode = false

    private fun holding() = pointer >= 0 || input?.held == true

    private fun focus(on: Boolean) {
        if (on == editing || owner.dead || (on && holding())) return
        editing = on
        if (!on) {
            savedStart = draft.selectionStart.coerceAtLeast(0)
            savedEnd = draft.selectionEnd.coerceAtLeast(0)
            ime.hideSoftInputFromWindow(draft.windowToken, 0)
            draft.clearFocus()
            root.requestFocus()
            p.flags = p.flags or Params.FLAG_NOT_FOCUSABLE
        } else p.flags = p.flags and Params.FLAG_NOT_FOCUSABLE.inv()
        wm.updateViewLayout(root, p)
        if (on) {
            draft.requestFocus()
            draft.setSelection(
                savedStart.coerceAtMost(draft.length()),
                savedEnd.coerceAtMost(draft.length()),
            )
            draft.post {
                if (editing && !owner.dead)
                    ime.showSoftInput(draft, InputMethodManager.SHOW_IMPLICIT)
            }
        }
    }

    private fun submit() {
        val text = draft.text.toString()
        if (disabled || text.isBlank() || voiceMode || owner.dead) return
        if (owner.fence.revision < 0) {
            notice("等待控制器连接")
            return
        }
        focus(false)
        // IME dismissal is asynchronous. Never queue text for a later foreground app.
        if (!owner.ready() || !owner.service.safeForResume(owner.target)) {
            notice("当前页面未就绪，文字已保留，请稍后重试")
            return
        }
        val id = submissions.begin() ?: return
        owner.emit("submit", value = text)
        main.postDelayed({
            if (!owner.dead && submissions.pending == id)
                notice("未收到发送回执，请先核对任务状态")
        }, 15000)
    }

    fun submissionResult(id: String, accepted: Boolean) {
        if (owner.dead || retired) return
        when (submissions.settle(id, accepted)) {
            SkyDraft.Result.IGNORE -> return
            SkyDraft.Result.KEEP -> {
                notice("发送未确认，文字已保留，请核对当前页面")
                return
            }
            SkyDraft.Result.CLEAR -> draft.text.clear()
        }
        savedStart = 0
        savedEnd = 0
        if (waiting) clear()
    }

    private fun switch() {
        if (input?.active != null) { notice("请等待语音识别完成"); return }
        if (holding() || dragging) return
        focus(false)
        options.visibility = View.GONE
        input?.toggle() ?: run { unavailableMode = !unavailableMode }
        mode()
        invalidatePosition()
        if (!voiceMode) focus(true)
    }

    private fun mode() {
        val voice = voiceMode
        toggle.contentDescription = if (voice) "切换到键盘" else "切换到按住说话"
        if (voice)
            toggle.setImageDrawable(
                object : android.graphics.drawable.Drawable() {
                    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = ink }

                    override fun getIntrinsicWidth() = dp(26)

                    override fun getIntrinsicHeight() = dp(22)

                    override fun draw(canvas: Canvas) {
                        canvas.save()
                        canvas.scale(bounds.width() / 26f, bounds.height() / 22f)
                        paint.style = Paint.Style.STROKE
                        paint.strokeWidth = 1.5f
                        canvas.drawRoundRect(1f, 3f, 25f, 19f, 2f, 2f, paint)
                        paint.style = Paint.Style.FILL
                        for (y in listOf(7f, 11f)) for (x in 5..21 step 4) canvas.drawCircle(
                            x.toFloat(),
                            y,
                            1f,
                            paint,
                        )
                        canvas.drawRect(7f, 14f, 19f, 16f, paint)
                        canvas.restore()
                    }

                    override fun setAlpha(alpha: Int) {
                        paint.alpha = alpha
                    }

                    override fun setColorFilter(filter: ColorFilter?) {
                        paint.colorFilter = filter
                    }

                    @Deprecated("Android drawable API")
                    override fun getOpacity() = PixelFormat.TRANSLUCENT
                }
            )
        else toggle.setImageResource(android.R.drawable.ic_btn_speak_now)
        toggle.setColorFilter(ink)
        draft.visibility = if (voice) View.GONE else View.VISIBLE
        hold.visibility = if (voice) View.VISIBLE else View.GONE
        send.visibility = if (!voice && draft.text.isNotBlank()) View.VISIBLE else View.GONE
    }

    fun expand(on: Boolean) {
        if (!on) {
            interrupt()
            focus(false)
            options.visibility = View.GONE
        }
        if (holding()) return
        expanded = on
        row.visibility = if (on && !duplex) View.VISIBLE else View.GONE
        panel?.visibility = if (on) View.VISIBLE else View.GONE
        model.visibility = if (on && !duplex) View.VISIBLE else View.GONE
        shrink.text = if (on) "−" else "+"
        shrink.contentDescription = if (on) "收起" else "展开"
        invalidatePosition()
    }

    fun notice(text: String) {
        val title = if (disabled || presentation.pending || presentation.unknown) presentation.title(text) else text
        if (status.text != title) status.text = title
    }

    private fun updatePause() {
        val text = when {
            presentation.unknown -> "核对"
            presentation.pending -> "等待"
            owner.paused -> "继续"
            else -> "暂停"
        }
        if (pause.text != text) {
            pause.text = text
            pause.contentDescription = if (presentation.pending) "等待安全点" else text + "动作"
        }
        pause.isEnabled = !retired && !presentation.unknown && (!owner.paused || presentation.canResume)
    }

    fun paused(safe: Boolean) {
        presentation.paused(safe)
        updatePause()
        notice(presentation.title(activity))
    }

    fun resumed() {
        presentation.resumed()
        updatePause()
        notice("重新核验")
    }

    fun invalidatePage() {
        showReview(null)
        panel?.invalidatePage()
        interrupt()
        input?.abort()
        clear()
    }

    // Called on main after the host has fenced access. Never inspect the foreground window here.
    fun foreground(epoch: Long, access: SkyAccess) {
        if (owner.dead || retired || !presentation.foreground(epoch, access)) return
        if (disabled) {
            activity = "等待状态更新"
            interrupt()
            input?.abort()
            focus(false)
            clear()
            showReview(null)
            options.visibility = View.GONE
        }
        for (v in listOf(toggle, draft, send, hold, model)) v.isEnabled = !disabled
        panel?.restrict(disabled)
        updatePause()
        if (disabled || owner.paused) notice(presentation.title(activity)) else targetReady()
    }

    // Legacy host irreversibly invalidated its target. Never revive that session.
    fun leftTarget() {
        foreground(Long.MAX_VALUE, SkyAccess.UNAVAILABLE)
        retired = true
        panel?.close()
        updatePause()
        notice("页面不可用")
    }

    fun targetReady() {
        if (disabled) return
        if (duplex) { panel?.targetReady(); return }
        if (!owner.paused && input?.active == null) notice(activity)
    }

    private val review = LinearLayout(c).apply { orientation = LinearLayout.VERTICAL; visibility = View.GONE }
    private var reviewId: String? = null

    private fun showReview(offer: Map<*, *>?) {
        val command = offer?.get("commandId") as? String
        val question = offer?.get("question") as? String
        val key = command?.takeIf { offer["op"] == "phone_flow" && !question.isNullOrBlank() }
        if (key == reviewId) return
        reviewId = key
        review.removeAllViews()
        review.visibility = if (key == null) View.GONE else View.VISIBLE
        if (key != null) {
            val text = TextView(c).apply {
                setTextColor(ink)
                this.text = question
                setPadding(dp(8), dp(4), dp(8), dp(4))
            }
            review.addView(ScrollView(c).apply { addView(text) }, -1, dp(88))
            val buttons = LinearLayout(c)
            for (allow in listOf(false, true)) {
                buttons.addView(label(if (allow) "允许一次" else "拒绝") {
                    if (reviewId == key && !holding()) owner.decide(key, allow)
                }, LinearLayout.LayoutParams(0, dp(48), 1f))
            }
            review.addView(buttons)
        }
        invalidatePosition()
    }

    fun render(a: Map<*, *>) {
        if (!duplex && !owner.dead && a["taskState"] == "unknown") {
            presentation.uncertain()
            if (!owner.paused) owner.pause(false)
            updatePause()
            notice(presentation.title(activity))
        }
        if (disabled || owner.dead) return
        if (duplex) {
            showReview(a["approval"] as? Map<*, *>)
            return
        }
        activity = when (a["issue"]) {
            "select_model" -> "请选择模型"
            "phone_busy" -> "手机操作进行中"
            "planning_timeout" -> "等待模型超时，请重试"
            "phone_outcome_unknown" -> "操作结果未知，请手动检查"
            "expired", "target_required", "target_changed", "page_changed", "stale" -> "页面已变化，请重新确认"
            null, "" -> (a["activity"] as? String)?.take(48)?.ifBlank { null } ?: "待命"
            else -> "操作未完成，请检查当前页面或模型设置"
        }
        if (owner.ready() && input?.active == null && status.text != activity) notice(activity)
        val effort = (a["selection"] as? Map<*, *>)?.get("effort") as? String
        val title =
            listOfNotNull((a["modelLabel"] as? String)?.take(64) ?: "模型", effort).joinToString(" ")
        if (model.text != title) model.text = title
        val models = a["models"] as? List<*>
        if (models != null && models != lastModels) {
            lastModels = models
            choices.removeAllViews()
            selections.clear()
            for (m in models.take(64).filterIsInstance<Map<*, *>>()) {
                val provider = m["providerId"] as? String ?: continue
                val id = m["modelId"] as? String ?: continue
                val name = m["label"] as? String ?: continue
                val efforts =
                    (m["efforts"] as? List<*>)?.filterIsInstance<String>().orEmpty().take(12)
                for (e in listOf("") + efforts) {
                    val option =
                        mutableMapOf("providerId" to provider, "modelId" to id, "label" to name)
                    if (e.isNotEmpty()) option["effort"] = e
                    selections.add(option)
                    choices.addView(
                        label("  $name $e  ", click = { if (!holding()) select(option) })
                    )
                }
            }
        }
        showReview(a["approval"] as? Map<*, *>)
        if (!a.containsKey("caption")) return
        val cap = a["caption"] as? Map<*, *> ?: return clear()
        val done = cap["final"] == true
        if (
            !captions.accept(
                cap["replyId"] as? String ?: return,
                (cap["seq"] as? Number)?.toLong() ?: return,
                done,
            )
        )
            return
        pendingText = (cap["text"] as? String).orEmpty().take(4096)
        complete = done
        waiting = cap["waitingForUser"] == true
        main.removeCallbacks(advance)
        if (!posted) {
            posted = true
            main.postDelayed(update, 70)
        }
    }

    val selections = mutableListOf<Map<String, String>>()
    val modelTitle
        get() = model.text.toString()

    fun select(option: Map<*, *>) {
        require(!owner.dead)
        val selected = selections.firstOrNull { it == option } ?: return
        require(!holding())
        owner.emit("select", value = selected - "label")
        options.visibility = View.GONE
    }

    private var lastModels: List<*>? = null

    private fun voiceEvent(a: Map<String, Any>) {
        val engine = input ?: return
        val id = engine.active ?: return
        if (
            a["sessionId"] != id.session ||
                a["runId"] != id.run ||
                a["pressId"] != id.press ||
                (a["revision"] as? Number)?.toLong() != id.revision
        )
            return
        if (!authorized()) {
            engine.abort()
            interrupt()
            notice("请重新授权")
            return
        }
        val type = a["type"] as? String ?: return
        val value =
            when (type) {
                "transcript" -> (a["text"] as? String).orEmpty()
                "voiceError" -> (a["code"] as? String).orEmpty()
                else -> ""
            }
        if (type == "transcript" && value.length > 4096 && !engine.held) {
            engine.abort()
            notice("语音转写超过 4096 字，未发送，请分段重录")
            return
        }
        if (type == "transcript" && value.isBlank() && !engine.held) {
            engine.abort()
            notice("请重录")
            return
        }
        if (!engine.receive(id, type, value)) return
        when (type) {
            "recordingStarted" -> {
                hold.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
                maximumMs = (a["limitSeconds"] as? Number)?.toLong()?.times(1000) ?: 60000L
                start = SystemClock.elapsedRealtime()
                tick.run()
            }
            "recognizing" -> notice("识别中")
            else -> {
                if (type == "transcript" && waiting) clear()
                interrupt()
                notice(when {
                    type == "voiceError" && value == "foreground_required" -> "回 Bunny 准备录音"
                    type == "voiceError" && value == "asr_unconfigured" -> "请配置语音识别"
                    type == "voiceError" || type == "voiceCancelled" -> "请重录"
                    owner.paused -> presentation.title(activity)
                    else -> activity
                })
            }
        }
    }

    private val tick =
        object : Runnable {
            override fun run() {
                if (input?.recording != true) return
                if (!authorized()) {
                    interrupt()
                    return
                }
                val elapsed = SystemClock.elapsedRealtime() - start
                if (maximumMs > 0 && elapsed >= maximumMs) {
                    interrupt()
                    notice("超时，请重录")
                    return
                }
                val warning = if (maximumMs > 0 && maximumMs-elapsed <= 5000) " · 即将超时" else ""
                notice((elapsed / 1000).toString() + " 秒" + warning)
                updateHoldHint()
                main.postDelayed(this, 1000)
            }
        }

    private fun authorized() =
        c.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) ==
            android.content.pm.PackageManager.PERMISSION_GRANTED

    private val ops = c.getSystemService(android.app.AppOpsManager::class.java)!!
    private val micMode = android.app.AppOpsManager.OnOpChangedListener { _, pkg ->
        if (pkg == c.packageName) main.post {
            if (!owner.dead) {
                // A mode change during capture is an interruption, never a release.
                input?.abort()
                interrupt()
                if (!authorized()) {
                    clear()
                    if (duplexRunning) SkydiveBridge.shutdown()
                }
            }
        }
    }

    private val begin = Runnable {
        if (disabled || pointer < 0 || !settled || !room || owner.dead || !voiceMode || !expanded)
            return@Runnable
        val engine = input
        if (engine == null || owner.fence.revision < 0) {
            notice("语音尚未连接")
            return@Runnable
        }
        if (bounds != safe() || root.isLayoutRequested || animating > 0) {
            interrupt()
            return@Runnable
        }
        if (!SkydiveBridge.permission(c)) {
            notice("授权后重新长按")
            interrupt()
            return@Runnable
        }
        runCatching { engine.begin(owner.stamp(), true) }
            .onSuccess { if (it) notice("正在启动") }
            .onFailure {
                interrupt()
                notice("请重录")
            }
    }

    private fun updateHoldHint() {
        val hint = if (outside) "松手取消" else "松开发送，上滑取消"
        if (hold.text != hint) hold.text = hint
    }

    private fun interrupt() {
        if (input?.held == true) notice(presentation.title(activity))
        main.removeCallbacks(begin)
        main.removeCallbacks(tick)
        pointer = -1
        input?.up(true)
        if (hold.text != "按住说话") hold.text = "按住说话"
    }

    private fun touch(e: MotionEvent): Boolean {
        if (e.pointerCount != 1 || e.actionMasked == MotionEvent.ACTION_CANCEL) {
            interrupt()
            return true
        }
        val id = e.getPointerId(0)
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                if (
                    disabled ||
                        !room ||
                        !settled ||
                        bounds != safe() ||
                        root.isLayoutRequested ||
                        dragging ||
                        input?.active != null ||
                        !voiceMode ||
                        !expanded
                )
                    return true
                pointer = id
                outside = false
                downX = e.rawX
                downY = e.rawY
                slide.down(id, e.rawY)
                main.postDelayed(begin, ViewConfiguration.getLongPressTimeout().toLong())
            }
            MotionEvent.ACTION_UP,
            MotionEvent.ACTION_MOVE -> {
                if (pointer < 0) return true
                if (
                    bounds != safe() ||
                        pointer != id ||
                        (input?.held != true && hypot(e.rawY - downY, e.rawX - downX) > slop)
                ) {
                    interrupt()
                    return true
                }
                outside = slide.move(id, e.rawY) ?: true
                if (e.actionMasked == MotionEvent.ACTION_UP) {
                    val expired = input?.recording == true && maximumMs > 0 &&
                        SystemClock.elapsedRealtime() - start >= maximumMs
                    input?.up(outside || expired || !authorized() || owner.dead)
                    interrupt()
                    notice(
                        if (expired) "超时，请重录" else if (input?.active != null) "识别中" else presentation.title(activity)
                    )
                    place()
                } else if (input?.recording == true)
                    updateHoldHint()
            }
            else -> interrupt()
        }
        return true
    }

    private var downX = 0f
    private var downY = 0f
    private var fromX = 0
    private var fromY = 0

    private fun drag(e: MotionEvent): Boolean {
        if (holding() || e.pointerCount != 1) {
            dragging = false
            return true
        }
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                dragging = true
                downX = e.rawX
                downY = e.rawY
                fromX = p.x
                fromY = p.y
            }
            MotionEvent.ACTION_MOVE ->
                if (dragging)
                    place(
                        fromX + (e.rawX - downX).roundToInt(),
                        fromY + (e.rawY - downY).roundToInt(),
                    )
            MotionEvent.ACTION_UP,
            MotionEvent.ACTION_CANCEL ->
                if (dragging) {
                    dragging = false
                    bounds?.let {
                        right = p.x * 2 + root.width > it.left + it.right
                        place(if (right) it.right else it.left, p.y)
                    }
                    c.getSharedPreferences("sky.position", 0)
                        .edit()
                        .putBoolean("right", right)
                        .putInt("y", p.y)
                        .apply()
                }
        }
        return true
    }

    private fun safe(): SkyBounds {
        if (Build.VERSION.SDK_INT >= 30) {
            val metrics = wm.currentWindowMetrics
            val b = metrics.bounds
            val types =
                WindowInsets.Type.systemBars() or
                    WindowInsets.Type.displayCutout() or
                    WindowInsets.Type.systemGestures() or
                    WindowInsets.Type.ime()
            val i = (root.rootWindowInsets ?: metrics.windowInsets).getInsets(types)
            return SkyBounds(b.left + i.left, b.top + i.top, b.right - i.right, b.bottom - i.bottom)
        }
        val b = Rect()
        if (root.isAttachedToWindow) root.getWindowVisibleDisplayFrame(b)
        val dm = c.resources.displayMetrics
        if (b.isEmpty) b.set(0, 0, dm.widthPixels, dm.heightPixels)
        if (Build.VERSION.SDK_INT >= 29)
            root.rootWindowInsets?.systemGestureInsets?.let {
                b.intersect(it.left, it.top, dm.widthPixels - it.right, dm.heightPixels - it.bottom)
            }
        return SkyBounds(b.left, b.top, b.right, b.bottom)
    }

    private val settle = Runnable {
        if (!owner.dead && root.isLaidOut) {
            val origin = IntArray(2)
            root.getLocationOnScreen(origin)
            val b = safe()
            val hot = IntArray(2)
            hold.getLocationOnScreen(hot)
            settled =
                animating == 0 &&
                    origin[0] == p.x &&
                    origin[1] == p.y &&
                    bounds == b &&
                    (!voiceMode ||
                        !expanded ||
                        (hold.isShown &&
                            hold.height > 0 &&
                            hot[1] - origin[1] == offset &&
                            hot[1] - distance - margin >= b.top &&
                            origin[1] + root.height <= b.bottom))
        }
    }

    private fun invalidatePosition() {
        settled = false
        root.removeCallbacks(settle)
        root.postOnAnimation {
            if (!owner.dead) {
                place()
                root.postOnAnimation(settle)
            }
        }
    }

    private fun place(x: Int = p.x, y: Int = p.y) {
        if (owner.dead || !root.isAttachedToWindow) return
        val b = safe()
        if (bounds != b) {
            interrupt()
            bounds = b
            settled = false
        }
        val width = minOf(dp(if (expanded) 360 else 230), b.right - b.left).coerceAtLeast(1)
        val compact = width < dp(240)
        panel?.maximumHeight = b.bottom - b.top - header.height -
            (if (review.visibility == View.VISIBLE) review.height else 0)
        if (b.bottom - b.top < root.height && editing) {
            focus(false)
            invalidatePosition()
            return
        }
        val showModel = !duplex && expanded && !compact
        if ((model.visibility == View.VISIBLE) != showModel)
            model.visibility = if (showModel) View.VISIBLE else View.GONE
        if (p.width != width) {
            p.width = width
            wm.updateViewLayout(root, p)
            invalidatePosition()
            return
        }
        if (root.width == 0 || root.height == 0) return
        val hot = IntArray(2)
        val origin = IntArray(2)
        root.getLocationOnScreen(origin)
        hold.getLocationOnScreen(hot)
        val measured = if (voiceMode && expanded) hot[1] - origin[1] else 0
        if (measured != offset) {
            interrupt()
            offset = measured
        }
        val voice = voiceMode && expanded
        val limit = if (voice) distance else 0
        val pad = if (voice) margin else 0
        if (
            voice &&
                !holding() &&
                !dragging &&
                b.bottom - b.top < root.height + maxOf(0, distance + margin - offset) &&
                options.visibility == View.VISIBLE
        ) {
            options.visibility = View.GONE
            invalidatePosition()
            return
        }
        val has = caption.text.isNotEmpty()
        if (has)
            caption.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.AT_MOST), 0)
        val gap = dp(6)
        val h = if (has) caption.measuredHeight else 0
        val pos =
            b.place(
                if (dragging || holding()) x else if (right) b.right else b.left,
                y,
                root.width,
                root.height,
                offset,
                limit,
                pad,
                if (holding()) 0 else h,
                gap,
            )
        room = pos.canRecord
        if (!holding() && voice) {
            val hint = if (room) "按住说话" else "空间不足，请调整窗口"
            if (hold.text != hint) hold.text = hint
        }
        if (!holding() && (pos.x != p.x || pos.y != p.y)) {
            p.x = pos.x
            p.y = pos.y
            wm.updateViewLayout(root, p)
            settled = false
        }
        if (!settled) {
            root.removeCallbacks(settle)
            root.postOnAnimation(settle)
        }
        val below = p.y + root.height + gap
        val top =
            if (!holding()) pos.captionY
            else
                when {
                    below + h <= b.bottom -> below
                    p.y - gap - h >= b.top -> p.y - gap - h
                    else -> null
                }
        if (!has || top == null) {
            if (captionAdded) {
                captionAdded = false
                wm.removeViewImmediate(caption)
            }
        } else {
            val xCenter = p.x + (root.width - caption.measuredWidth) / 2
            if (captionAdded && sub.x == xCenter && sub.y == top && sub.width == caption.measuredWidth) return
            sub.x = xCenter
            sub.y = top
            sub.width = caption.measuredWidth
            if (!captionAdded) {
                wm.addView(caption, sub)
                captionAdded = true
            } else wm.updateViewLayout(caption, sub)
        }
    }

    fun reconfigure() {
        interrupt()
        dragging = false
        slide = SkySlide(distance, slop)
        root.background =
            GradientDrawable().apply {
                cornerRadius = dp(14).toFloat()
                setColor(if (dark) 0xff242426.toInt() else Color.WHITE)
                setStroke(dp(1), Color.GRAY)
            }
        listOf(status, shrink, pause, hold, send, model, draft).forEach { it.setTextColor(ink) }
        panel?.theme(ink)
        end.setTextColor(if (dark) 0xffff9999.toInt() else 0xffa51428.toInt())
        mode()
        invalidatePosition()
    }

    fun mount() {
        val prefs = c.getSharedPreferences("sky.position", 0)
        right = prefs.getBoolean("right", false)
        p.y = prefs.getInt("y", dp(140))
        p.x = if (right) safe().right else safe().left
        p.width = minOf(dp(360), safe().right - safe().left).coerceAtLeast(1)
        if (Build.VERSION.SDK_INT >= 26) {
            // The fixed emergency row must keep both labels readable at large font scales.
            for (v in listOf(pause, end, status)) v.setAutoSizeTextTypeUniformWithConfiguration(
                dp(11), maxOf(dp(12), v.textSize.toInt()), 1, android.util.TypedValue.COMPLEX_UNIT_PX
            )
        }
        header.addView(status, LinearLayout.LayoutParams(0, -1, 1f))
        status.setOnTouchListener { _, e -> drag(e) }
        for (v in listOf(model, shrink, pause, end)) header.addView(v, dp(48), -1)
        root.addView(header, -1, dp(48))
        root.addView(review, -1, -2)
        options.addView(choices)
        options.visibility = View.GONE
        root.addView(options, -1, dp(48))
        root.isFocusableInTouchMode = true
        root.requestFocus()
        row.addView(toggle, dp(48), dp(48))
        for (v in listOf(draft, hold)) row.addView(v, LinearLayout.LayoutParams(0, -1, 1f))
        row.addView(send, dp(48), -1)
        if (panel == null) root.addView(row, -1, dp(48))
        else {
            model.visibility = View.GONE
            end.contentDescription = "结束全双工会话并关闭"
            root.addView(panel, -1, -2)
        }
        hold.setOnTouchListener { _, e -> touch(e) }
        draft.addTextChangedListener(
            object : TextWatcher {
                override fun beforeTextChanged(
                    s: CharSequence?,
                    start: Int,
                    count: Int,
                    after: Int,
                ) {}

                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}

                override fun afterTextChanged(s: Editable?) {
                    submissions.edited()
                    send.visibility =
                        if (!voiceMode && !s.isNullOrBlank()) View.VISIBLE else View.GONE
                }
            }
        )
        if (Build.VERSION.SDK_INT >= 30) {
            root.setWindowInsetsAnimationCallback(
                object : WindowInsetsAnimation.Callback(DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
                    override fun onPrepare(animation: WindowInsetsAnimation) {
                        animating++
                        interrupt()
                        settled = false
                    }

                    override fun onProgress(
                        insets: WindowInsets,
                        runningAnimations: MutableList<WindowInsetsAnimation>,
                    ) = insets

                    override fun onEnd(animation: WindowInsetsAnimation) {
                        animating = maxOf(0, animating - 1)
                        invalidatePosition()
                    }
                }
            )
        }
        root.setOnApplyWindowInsetsListener { _, i ->
            if (bounds != safe()) {
                interrupt()
                invalidatePosition()
            }
            i
        }
        root.viewTreeObserver.addOnPreDrawListener {
            if (!settled && !owner.dead && !root.isLayoutRequested) settle.run()
            true
        }
        root.addOnLayoutChangeListener { _, l, t, r, b, ll, tt, rr, bb ->
            if (r - l != rr - ll || b - t != bb - tt) {
                interrupt()
                invalidatePosition()
            }
            available = end.isShown && pause.isShown && end.right <= root.width
        }
        reconfigure()
        wm.addView(root, p)
        ops.startWatchingMode(android.app.AppOpsManager.OPSTR_RECORD_AUDIO, c.packageName, micMode)
    }

    fun close() {
        panel?.close()
        ops.stopWatchingMode(micMode)
        main.removeCallbacksAndMessages(null)
        root.removeCallbacks(settle)
        available = false
        input?.dispose()
        if (captionAdded) {
            captionAdded = false
            wm.removeViewImmediate(caption)
        }
        runCatching { wm.removeViewImmediate(root) }
    }
}
