// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.drawable.GradientDrawable
import android.os.SystemClock
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.WindowManager.LayoutParams
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

/** Two windows: only the small status strip takes touches. No captured pixels. */
internal class PhoneOverlay(context: Context, private val stop: () -> Unit) {
    private val wm = context.getSystemService(WindowManager::class.java)!!
    private val zh = context.resources.configuration.locales[0].language == "zh"
    private val density = context.resources.displayMetrics.density
    private fun dp(n: Int) = (n*density).toInt()
    private fun pill(tint: Int) = GradientDrawable().apply {
        cornerRadius = 32*density
        setColor(tint)
    }
    private val marker = Marker(context)
    private val bar = LinearLayout(context).apply {
        gravity = Gravity.CENTER_VERTICAL
        setPadding(dp(16),dp(4),dp(4),dp(4))
        background = pill(Color.rgb(23,29,38))
        elevation = dp(6).toFloat()
        addView(View(context).apply { background = pill(Color.rgb(79,234,189)) },dp(9),dp(9))
        addView(TextView(context).apply {
            text = if (zh) "Bunny 正在接管手机" else "Bunny is controlling your phone"
            setTextColor(Color.WHITE)
            textSize = 14f
            setPadding(dp(9),0,dp(12),0)
        },LinearLayout.LayoutParams(0,-2,1f))
        addView(Button(context).apply {
            text = if (zh) "停止" else "Stop"
            isAllCaps = false
            setTextColor(Color.rgb(113,12,30))
            background = pill(Color.rgb(255,213,218))
            minWidth = dp(68)
            minHeight = dp(48)
            setOnClickListener { stop() }
        })
    }
    private val attached = java.util.concurrent.CountDownLatch(1)
    fun awaitLayout() {
        ensurePhone(attached.await(2,java.util.concurrent.TimeUnit.SECONDS) && visible,"overlay_unavailable")
    }
    @Volatile var visible = false
        private set

    fun show(control: Boolean = false) {
        val screen = LayoutParams(-1,-1,LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            LayoutParams.FLAG_NOT_FOCUSABLE or LayoutParams.FLAG_NOT_TOUCHABLE or LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT)
        val status = LayoutParams(-1,-2,LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            LayoutParams.FLAG_NOT_FOCUSABLE,PixelFormat.TRANSLUCENT).apply {
            gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
            y = dp(8)
            width = minOf(dp(334), (bar.resources.displayMetrics.widthPixels * .94f).toInt())
        }
        bar.addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
            override fun onViewAttachedToWindow(v: View) { visible = true }
            override fun onViewDetachedFromWindow(v: View) {
                if (visible) { visible = false; stop() }
            }
        })
        bar.addOnLayoutChangeListener { _,left,top,right,bottom,_,_,_,_ ->
            if (right > left && bottom > top && marker.isAttachedToWindow) attached.countDown()
        }
        wm.addView(marker,screen)
        if (!control) wm.addView(bar,status) else {
            visible = true
            marker.addOnLayoutChangeListener { _,_,_,_,_,_,_,_,_ -> attached.countDown() }
        }
    }

    fun mark(bounds: Rect, step: PhoneStep) {
        if (visible) marker.play(bounds,step)
    }
    fun close() {
        visible = false
        runCatching { wm.removeViewImmediate(bar) }
        runCatching { wm.removeViewImmediate(marker) }
    }

    private class Marker(context: Context) : View(context) {
        private val d = resources.displayMetrics.density
        private val brush = Paint(Paint.ANTI_ALIAS_FLAG).apply { strokeCap = Paint.Cap.ROUND }
        private val box = Rect()
        private var start = -1L
        private var duration = 0L
        private var travel = 0f
        private var horizontal = false
        init { importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS }

        fun play(bounds: Rect, step: PhoneStep) {
            duration = BunnyPhoneHost.pointerDuration(context)
            if (duration == 0L) {
                if (start >= 0L) { start = -1L; invalidate() }
                return
            }
            val origin = IntArray(2)
            getLocationOnScreen(origin)
            box.set(bounds)
            box.offset(-origin[0],-origin[1])
            if (!box.intersect(0,0,width,height)) return
            horizontal = step.op == "scroll" && step.target in setOf("left","right")
            travel = PhoneTrace.travel(step,(if (horizontal) box.width() else box.height()).toFloat(),d)
            start = SystemClock.uptimeMillis()
            invalidate()
        }

        override fun onDraw(canvas: Canvas) {
            if (start < 0) return
            val t = (SystemClock.uptimeMillis()-start)/duration.toFloat()
            if (t >= 1f) { start = -1; return }
            val save = canvas.save()
            if (horizontal) canvas.rotate(-90f,box.exactCenterX(),box.exactCenterY())
            val x = box.exactCenterX()
            val origin = box.exactCenterY() - travel/2
            val y = origin + travel*(1-(1-t)*(1-t))
            val fade = ((1-t)*4).coerceAtMost(1f)
            // White outline and blue core remain visible on light and dark screens.
            for (outline in listOf(true,false)) {
                val extra = if (outline) 3*d else 0f
                brush.color = if (outline) Color.WHITE else Color.rgb(13,121,248)
                brush.alpha = (230*fade).toInt()
                brush.strokeWidth = 4*d+extra
                brush.style = Paint.Style.STROKE
                if (travel != 0f) {
                    canvas.drawLine(x,origin,x,y,brush)
                    val tail = if (travel > 0) -10*d else 10*d
                    canvas.drawLine(x-9*d,y+tail,x,y,brush)
                    canvas.drawLine(x+9*d,y+tail,x,y,brush)
                } else {
                    canvas.drawCircle(x,y,(10+24*t)*d,brush)
                }
                brush.style = Paint.Style.FILL
                canvas.drawCircle(x,y,7*d+extra/2,brush)
            }
            canvas.restoreToCount(save)
            postInvalidateOnAnimation()
        }
    }
}

internal object PhoneTrace {
    const val DURATION = 430L
    val speeds = setOf(50, 100, 150, 200)
    fun duration(animated: Boolean, speed: Int): Long =
        if (animated) DURATION * 100 / (if (speed in speeds) speed else 100) else 0L
    // Android scroll actions are semantic. Illustrate finger motion in the node.
    fun travel(step: PhoneStep, height: Float, density: Float): Float =
        if (step.op != "scroll") 0f else minOf(height * .56f,180*density) * if (step.target == "down" || step.target == "right") -1 else 1
}
