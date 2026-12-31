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

    private val startButton = button("开始全双工会话") { start() }
    private val mic =
        button("麦克风") {
            controls?.microphone()
            refresh()
        }
    private val speaker =
        button("扬声器") {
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
        if (value) captions.retire()
        refresh()
    }

    private fun refresh() {
        val live = controls
        val active = live?.running == true
        startButton.visibility = if (live == null) View.VISIBLE else View.GONE
        mic.visibility = if (active) View.VISIBLE else View.GONE
        speaker.visibility = mic.visibility
        startButton.isEnabled = !restricted && live == null
        val micTitle = if (live?.mic == true) "麦克风 · 开" else "麦克风 · 关"
        if (mic.text != micTitle) mic.text = micTitle
        speaker.isEnabled = live?.generates == true
        speaker.alpha = if (speaker.isEnabled) 1f else .55f
        val speakerTitle =
            when {
                !speaker.isEnabled -> "扬声器不可用"
                live?.sound == true -> "扬声器 · 开"
                else -> "扬声器 · 关"
            }
        if (speaker.text != speakerTitle) speaker.text = speakerTitle
        val info =
            when {
                live == null -> "开始后持续上传已授权的屏幕画面和麦克风音频，连接可能计费。"
                !active -> "请结束并重新打开悬浮窗"
                else ->
                    listOfNotNull(
                            if (!live.mic) "麦克风已静音，连接仍可能计费。" else null,
                            if (live.generates && !live.sound) "仅关闭本机播放。" else null,
                            if (!live.generates) "本次未启用生成语音回复。" else null,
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
            if (live.running && live.phase == DuplexPhase.IDLE) "已请求启动" else live.phase.title
        notice(if (live.running && !live.mic) "麦克风关 · $phase" else phase)
    }

    private fun start() {
        if (restricted || controls != null || owner.dead) return
        val profile = owner.profile ?: return
        if (!owner.streamAllowed() || owner.paused) {
            notice("当前页面尚未通过核验")
            return
        }
        if (!DuplexLink.prepared(owner.id)) {
            notice("请返回 Bunny 准备全双工后再开始")
            return
        }
        if (!SkydiveBridge.permission(context)) {
            notice("授权后重新开始")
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
            notice("全双工引擎不可用")
            return
        }
        refresh()
    }

    private fun onPhase(phase: DuplexPhase) {
        val live = controls ?: return
        if (!live.running || owner.dead || phase == live.phase) return
        live.state(phase)
        if (!live.running || phase == DuplexPhase.TAKEOVER) {
            close()
            owner.pause()
            notice(if (phase == DuplexPhase.TAKEOVER) "请手动接管" else phase.title)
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
        controls?.pause(true)
    }

    fun targetReady() {
        if (!owner.paused) controls?.let { showStatus(it) } ?: notice("待开始")
    }

    fun close() {
        controls?.close()
        captions.close()
        clear()
        refresh()
        startButton.isEnabled = false
    }
}
