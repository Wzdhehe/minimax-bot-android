// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.diagnostics

import android.app.Activity
import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.os.Build
import android.os.Bundle
import android.widget.ScrollView
import android.widget.TextView
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.concurrent.thread

/** Explicit shortcut in a private secondary process. No Flutter, guest, network or automatic clipboard. */
class LaunchDiagnosticsActivity : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        title = "Bunny 启动诊断"
        val content = TextView(this).apply {
            textSize = 17f
            setTextIsSelectable(true)
            val p = (resources.displayMetrics.density * 20).toInt()
            setPadding(p, p, p, p)
            text = "正在读取本机退出记录…"
        }
        setContentView(ScrollView(this).apply { addView(content) })
        if (Build.VERSION.SDK_INT < 30) {
            content.text = "系统退出记录需要 Android 11 或更高版本。"
            return
        }
        thread(name = "bunny-exit-read") {
            val report = runCatching {
                val am = checkNotNull(getSystemService(ActivityManager::class.java))
                val clock = SimpleDateFormat("MM-dd HH:mm:ss", Locale.ROOT)
                am.getHistoricalProcessExitReasons(packageName, 0, 32)
                    .filter { it.processName == packageName }.take(5).joinToString("\n\n") { info ->
                        val kind = when (info.reason) {
                            ApplicationExitInfo.REASON_CRASH -> "Java 崩溃"
                            ApplicationExitInfo.REASON_CRASH_NATIVE -> "原生崩溃"
                            ApplicationExitInfo.REASON_INITIALIZATION_FAILURE -> "初始化失败"
                            ApplicationExitInfo.REASON_ANR -> "无响应"
                            ApplicationExitInfo.REASON_LOW_MEMORY -> "内存不足"
                            ApplicationExitInfo.REASON_SIGNALED -> "进程信号"
                            ApplicationExitInfo.REASON_USER_REQUESTED -> "用户请求退出"
                            else -> "其他退出"
                        }
                        val summary = LaunchEvidence.decode(info.processStateSummary)
                        clock.format(Date(info.timestamp)) + "  " + kind +
                            "\nreason=" + info.reason + " status=" + info.status +
                            (summary?.let { "\n$it" } ?: "")
                    }.ifEmpty { "系统暂未提供主进程退出记录。" }
            }.getOrDefault("系统未允许读取退出记录。")
            runOnUiThread {
                if (!isDestroyed && !isFinishing) {
                    content.text = "Bunny · Android " + Build.VERSION.SDK_INT +
                        " (API)\n仅主进程，按时间倒序，可能包含旧版本。长按可复制。\n\n" + report
                }
            }
        }
    }
}
