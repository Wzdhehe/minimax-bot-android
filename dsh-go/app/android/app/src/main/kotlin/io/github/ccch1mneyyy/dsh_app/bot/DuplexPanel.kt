// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import android.view.Gravity
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.math.roundToInt

/** The common header owns drag, pause/resume and emergency termination. */
internal class DuplexPanel(
    private val owner: SkydiveBridge.Session,
    private val notice: (String) -> Unit,
    private val subtitle: (String, Boolean) -> Unit,
    private val clear: () -> Unit,
) : LinearLayout(owner.service) {
    private fun t(zh: String, en: String) =
        if (resources.configuration.locales[0].language == "zh") zh else en

    private fun title(phase: DuplexPhase) = t(phase.title, when (phase) {
        DuplexPhase.IDLE -> "Ready"
        DuplexPhase.CONNECTING -> "Connecting"
        DuplexPhase.LISTENING -> "Listening"
        DuplexPhase.OBSERVING -> "Viewing screen"
        DuplexPhase.OPERATING -> "Acting"
        DuplexPhase.RECOVERING -> "Restoring"
        DuplexPhase.TAKEOVER -> "Take over"
        DuplexPhase.ERROR -> "Disconnected"
        DuplexPhase.RESTRICTED -> "Screen restricted or access lost"
        DuplexPhase.NETWORK -> "Network error"
        DuplexPhase.KEY -> "Invalid API Key"
        DuplexPhase.BALANCE -> "Insufficient balance"
        DuplexPhase.MODEL -> "Model access denied"
        DuplexPhase.CAPTURE -> "Capture unavailable"
        DuplexPhase.MIC -> "Microphone unavailable"
        DuplexPhase.CLOSED -> "Session ended"
    })
    private var failure: String? = null
    private val captions = DuplexCaption()
    // Keep emergency controls outside this scrollable area, including in landscape.
    private val content = LinearLayout(context).apply { orientation = VERTICAL }
    private val scroller = android.widget.ScrollView(context).apply { addView(content) }
    var maximumHeight = Int.MAX_VALUE
        set(value) {
            if (field != value) {
                field = value
                requestLayout()
            }
        }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val h =
            if (maximumHeight == Int.MAX_VALUE) heightMeasureSpec
            else
                View.MeasureSpec.makeMeasureSpec(
                    maximumHeight.coerceAtLeast(0),
                    View.MeasureSpec.AT_MOST,
                )
        super.onMeasure(widthMeasureSpec, h)
    }

    @Volatile private var controls: DuplexControls? = null
    val running
        get() = controls?.running == true

    private val size
        get() = (48 * resources.displayMetrics.density).roundToInt()

    private val hint =
        TextView(context).apply {
            gravity = Gravity.CENTER
            textSize = 13f
            setPadding(size / 5, size / 10, size / 5, size / 10)
        }
    private val buttons = LinearLayout(context)

    private fun button(label: String, action: () -> Unit) =
        TextView(context).apply {
            gravity = Gravity.CENTER
            textSize = 14f
            minHeight = size
            text = label
            setOnClickListener { action() }
            buttons.addView(this, LayoutParams(0, -2, 1f))
        }

    private val startButton = button(t("开始全双工会话", "Start duplex")) { start() }
    private val mic =
        button(t("麦克风", "Microphone")) {
            controls?.microphone()
            refresh()
        }
    private val speaker =
        button(t("扬声器", "Speaker")) {
            controls?.speaker()
            refresh()
        }

    init {
        orientation = VERTICAL
        content.addView(hint, -1, -2)
        content.addView(buttons, -1, -2)
        addView(scroller, -1, -2)
        refresh()
    }

    fun theme(ink: Int) {
        for (v in listOf(hint, mic, speaker, startButton)) v.setTextColor(ink)
    }

    private var restricted = false

    fun restrict(value: Boolean) {
        if (restricted == value) return
        restricted = value
        if (value) {
            captions.retire()
            DuplexLink.pageChanged(owner.id, true)
        }
        refresh()
    }

    private fun refresh() {
        val live = controls
        val active = live?.running == true
        startButton.visibility = if (live == null) View.VISIBLE else View.GONE
        mic.visibility = if (active) View.VISIBLE else View.GONE
        speaker.visibility = mic.visibility
        startButton.isEnabled = !restricted && live == null
        val micTitle = if (live?.mic == true) t("麦克风 · 开", "Mic on") else t("麦克风 · 关", "Mic off")
        if (mic.text != micTitle) mic.text = micTitle
        speaker.isEnabled = live?.generates == true
        speaker.alpha = if (speaker.isEnabled) 1f else .55f
        val speakerTitle =
            when {
                !speaker.isEnabled -> t("扬声器不可用", "Speaker unavailable")
                live?.sound == true -> t("扬声器 · 开", "Speaker on")
                else -> t("扬声器 · 关", "Speaker off")
            }
        if (speaker.text != speakerTitle) speaker.text = speakerTitle
        val info =
            when {
                live == null -> t("开始后持续上传已授权的屏幕画面和麦克风音频，连接可能计费。", "Starting continuously uploads authorized screen images and microphone audio. Charges may apply.")
                !active -> listOfNotNull(failure, t("请结束并重新打开悬浮窗", "Close and reopen the overlay")).joinToString(" · ")
                else ->
                    listOfNotNull(
                            if (!live.mic) t("麦克风已静音，连接仍可能计费。", "Mic muted. Charges may still apply. ") else null,
                            if (live.generates && !live.sound) t("仅关闭本机播放。", "Local playback off. ") else null,
                            if (!live.generates) t("本次未启用生成语音回复。", "Voice replies were not enabled.") else null,
                        )
                        .joinToString("")
            }
        if (hint.text != info) hint.text = info
        hint.visibility = if (info.isEmpty()) View.GONE else View.VISIBLE
        if (live != null && !owner.paused) showStatus(live)
    }

    private fun showStatus(live: DuplexControls) {
        if (owner.paused) return
        val phase =
            if (live.running && live.phase == DuplexPhase.IDLE) t("已请求启动", "Start requested") else title(live.phase)
        notice(if (live.running && !live.mic) t("麦克风关 · $phase", "Mic off · $phase") else phase)
    }

    private fun start() {
        if (restricted || controls != null || owner.dead) return
        val profile = owner.profile ?: return
        if (android.os.Build.VERSION.SDK_INT < 34) return notice(t("需要 Android 14 及以上","Requires Android 14+"))
        if (BunnyPhoneHost.service !== owner.service) return notice(t("请开启无障碍服务","Enable accessibility"))
        if (!owner.service.canCaptureWindow()) return notice(title(DuplexPhase.CAPTURE))
        if (!profile.view.hasKey) return notice(title(DuplexPhase.KEY))
        if (!owner.streamAllowed() || owner.paused) {
            notice(t("当前页面尚未通过核验", "Screen not verified"))
            return
        }
        if (!DuplexLink.prepared(owner.id)) {
            notice(t("请返回 Bunny 准备全双工后再开始", "Prepare duplex in Bunny first"))
            return
        }
        if (!SkydiveBridge.permission(context)) {
            notice(t("授权后重新开始", "Grant microphone access and retry"))
            return
        }
        // A failed start can be retried in this window. Bind callbacks to this attempt.
        lateinit var session: DuplexControls
        fun current() = controls === session && session.running && !owner.dead
        session =
            DuplexControls(profile.view.generateAudio, owner::streamAllowed) {
                DuplexRuntime.create?.invoke(
                    DuplexRequest(
                        owner.id,
                        owner.access,
                        {
                            check(current())
                            profile.credential(context).also { check(current()) }
                        },
                        { current() && owner.streamAllowed() },
                        { if (current()) session.ticket() else null },
                        { stamp -> current() && session.accepts(stamp) },
                        { phase -> if (current()) onPhase(phase) },
                        { type, turn, seq, text -> if (current()) onSpoken(type, turn, seq, text) },
                        { review -> current() && owner.render(review) },
                    )
                )
            }
        controls = session
        if (!session.start()) {
            session.close()
            controls = null
            notice(t("全双工引擎不可用", "Duplex unavailable"))
            return
        }
        refresh()
    }

    private fun onPhase(phase: DuplexPhase) {
        val live = controls ?: return
        if (!live.running || owner.dead || phase == live.phase) return
        live.state(phase)
        if (!live.running || phase == DuplexPhase.TAKEOVER) {
            failure = title(phase)
            close()
            owner.pause()
            notice(if (phase == DuplexPhase.TAKEOVER) t("请手动接管", "Take over") else title(phase))
        } else showStatus(live)
    }

    private fun onSpoken(type: String, turn: Long, index: Long, text: String) {
        if (!running || owner.dead) return
        if (restricted) return captions.retire(turn)
        captions.push(type, turn, index, text)?.let { subtitle(it, type == "turn_eos") }
    }

    fun event(type: String, value: String?) {
        when (type) {
            "pause",
            "resume" ->
                controls?.let {
                    it.pause(type == "pause")
                    if (type == "resume") showStatus(it)
                }
            "approve",
            "deny" -> if (value != null) controls?.answer(value, type == "approve")
            "close" -> close()
        }
    }

    fun invalidatePage() {
        // Invalidate pending review, approved batch, gesture and confirmation
        // through the existing port. Do not unpause a manually paused session.
        DuplexLink.pageChanged(owner.id, false)
        controls?.pause(true)
    }

    fun targetReady() {
        if (!owner.paused) controls?.let { showStatus(it) } ?: notice(t("待开始", "Ready"))
    }

    fun close() {
        controls?.close()
        captions.close()
        clear()
        refresh()
        startButton.isEnabled = false
    }
}
