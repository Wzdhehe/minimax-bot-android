// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

/** Already evaluated by the phone host. This view state grants no access. */
internal enum class SkyAccess(val reason: String) {
    AVAILABLE(""),
    BLOCKED("应用已禁止"),
    PROTECTED("系统保护"),
    UNAVAILABLE("页面不可用"),
}

internal class SkyPresentation {
    private var sequence = -1L
    private var access = SkyAccess.AVAILABLE
    private var safe: Boolean? = null
    var unknown = false
        private set

    fun uncertain() {
        unknown = true
    }

    val restricted
        get() = access != SkyAccess.AVAILABLE

    val canResume
        get() = !unknown && !restricted && safe == true

    val pending
        get() = safe == false

    // Advance the watermark even when there is no UI work for an ordinary switch.
    fun foreground(epoch: Long, value: SkyAccess): Boolean {
        if (epoch <= sequence) return false
        sequence = epoch
        if (access == value) return false
        access = value
        return true
    }

    fun paused(confirmed: Boolean) {
        safe = confirmed
    }

    fun resumed() {
        safe = null
    }

    fun title(activity: String): String =
        when {
            unknown -> "操作结果未知，请手动检查，勿重复执行"
            restricted && safe == true -> access.reason + " · 动作已暂停"
            restricted && pending -> access.reason + " · 正在暂停"
            restricted -> access.reason + " · 待核验"
            pending -> "正在暂停动作"
            safe == true -> "动作已暂停"
            else -> activity
        }
}
