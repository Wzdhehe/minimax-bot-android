// SPDX-License-Identifier: AGPL-3.0-only
// Independent JVM harness over actual product files:
// SkyState.kt, SkyPresentation.kt, PhoneSafety.kt, ProtectedPages.kt.
// Synthetic data only; no Android device, no interface inflation, no runtime.
package io.github.ccch1mneyyy.dsh_app.bot

import io.github.ccch1mneyyy.dsh_app.phone.a11y.ProtectedPages

private fun ok(value: Boolean, message: String) {
    if (!value) throw AssertionError(message)
}

private fun geometry() {
    var checked = 0
    for (density in 1..3) for (height in listOf(140, 220, 300, 360, 420, 780)) for (offset in listOf(0, 48, 72)) for (caption in listOf(0, 40, 112)) for (y in listOf(-999, 0, 60, 9999)) {
        val b = SkyBounds(8, 44, 8 + 720 * density, 44 + height * density)
        val w = 230 * density
        val h = 112 * density
        val p = b.place(9999, y, w, h, offset * density, 64 * density, 16 * density, caption * density, 6 * density)
        ok(p.x + w <= b.right && p.x >= b.left, "x escapes safe bounds: $p")
        ok(p.y >= b.top && p.y + h <= b.bottom, "root escapes safe bounds d=$density h=$height: $p")
        p.captionY?.let { cy ->
            ok(cy >= b.top && cy + caption * density <= b.bottom, "caption escapes safe bounds: $p")
            ok(cy >= p.y + h + 6 * density || cy + caption * density <= p.y - 6 * density, "caption overlaps root: $p")
        }
        if (p.canRecord) {
            val minY = b.top + maxOf(0, 64 * density + 16 * density - offset * density)
            ok(p.y >= minY, "recordable window allows upward swipe into system edge: d=$density h=$height o=$offset p=$p")
        }
        checked++
    }
    // Landscape with keyboard-open-height safe area: caption drops rather than overlapping/clipping.
    val landscape = SkyBounds(0, 0, 844, 300)
    val lp = landscape.place(0, 0, 360, 112, 48, 64, 16, 112, 6)
    ok(lp.canRecord && lp.y + 112 <= 300, "landscape root placement failed: $lp")
    lp.captionY?.let { ok(it + 112 <= 300 && (it >= lp.y + 118 || it + 112 <= lp.y - 6), "landscape caption overlap: $lp") }
    // Too-short landscape viewport marks recording unavailable instead of overflowing.
    val tiny = SkyBounds(0, 0, 640, 130).place(0, 999, 360, 112, 48, 64, 16, 60, 6)
    ok(!tiny.canRecord, "short landscape must not allow recording: $tiny")
    ok(tiny.y >= 0 && tiny.y + 112 <= 130, "short landscape root must stay inside: $tiny")
    println("geometry cases=$checked plus landscape/tiny")
}

private fun presentation() {
    val p = SkyPresentation()
    ok(!p.restricted && !p.canResume && !p.pending, "initial presentation")
    ok(p.foreground(5, SkyAccess.BLOCKED), "first blocked transition must apply")
    ok(p.restricted, "blocked must restrict")
    p.paused(false)
    ok(p.pending && p.title("待命") == "应用已禁止 · 正在暂停", "pending title: " + p.title("待命"))
    ok(!p.canResume, "pending pause cannot resume")
    p.paused(true)
    ok(p.title("待命") == "应用已禁止 · 动作已暂停", "confirmed blocked title: " + p.title("待命"))
    ok(!p.foreground(5, SkyAccess.AVAILABLE), "stale epoch must not roll back")
    ok(p.restricted, "stale epoch must keep restriction")
    ok(p.foreground(6, SkyAccess.AVAILABLE), "returning to allowed app must clear restriction")
    ok(!p.restricted && p.title("待命") == "动作已暂停", "return keeps paused title: " + p.title("待命"))
    ok(p.canResume, "returning allowed app enables Continue")
    var changes = 0
    repeat(100) { if (p.foreground(7L + it, SkyAccess.AVAILABLE)) changes++ }
    ok(changes == 0, "100 identical AVAILABLE events must not cause presentation changes")
    p.resumed()
    ok(!p.canResume && p.title("待命") == "待命", "resume clears paused title")
    ok(p.foreground(200, SkyAccess.PROTECTED) && p.restricted && p.title("x") == "系统保护 · 待核验", "protected title")
    ok(p.foreground(201, SkyAccess.UNAVAILABLE) && p.title("x") == "页面不可用 · 待核验", "unavailable title")
    println("presentation transitions passed")
}

private fun swipeAndFence() {
    val slide = SkySlide(64, 8)
    slide.down(3, 500f)
    ok(slide.move(3, 437f) == false, "63px is below threshold")
    ok(slide.move(3, 436f) == true, "64px crosses threshold")
    ok(slide.move(3, 438f) == true, "hysteresis keeps cancelled gesture")
    ok(slide.move(3, 445f) == false, "returning below threshold-slop sends again")
    ok(slide.move(7, 0f) == null, "other pointer ignored")
    ok(slide.move(3, 436f) == true, "second upward move cancels")

    val fence = SkyFence("qa-session")
    ok(!fence.begin(), "fence cannot begin before first render")
    ok(fence.render("qa-session", "", 1), "initial render accepted")
    ok(fence.begin(), "idle fence begins")
    ok(!fence.pause(), "pause while action busy is unconfirmed")
    ok(!fence.resume(), "cannot resume while busy")
    fence.end()
    ok(fence.resume(), "resume after busy end succeeds")
    ok(fence.begin(), "fence can execute after resume")
    val busy = fence.handoff("qa-session", "", 1, "next-run", "switch-1")
    ok(busy == "unknown", "handoff while busy reports unknown: $busy")
    fence.end()
    ok(!fence.resume(), "pending handoff blocks resume")
    ok(!fence.begin(), "pending handoff blocks execution")
    ok(fence.render("qa-session", "next-run", 2), "next run render accepted")
    ok(fence.resume(), "new run can resume after pending handoff cleared")
    ok(!fence.activate("switch-1"), "busy handoff grant cannot activate later")
    ok(fence.begin(), "fence free after handoff cleared")
    fence.end()

    val idle = SkyFence("qa-idle")
    ok(idle.render("qa-idle", "", 1), "idle render")
    ok(idle.handoff("qa-idle", "", 1, "next-idle", "grant-1") == "stopped", "idle handoff stops")
    ok(idle.activate("grant-1"), "scoped grant activates once")
    ok(!idle.activate("grant-1"), "duplicate grant rejected")
    ok(idle.begin(), "handler runs after grant")
    idle.end()
    ok(idle.render("qa-idle", "next-idle", 2), "next run rendered after grant")
    ok(!idle.render("qa-idle", "", 3), "retired run cannot be rendered again")
    idle.pause()
    ok(idle.handoff("qa-idle", "next-idle", 2, "third", "late") == "stale", "paused handoff stale")
    println("swipe+fence passed")
}

private fun captionsAndSafety() {
    val c = SkyCaptions()
    ok(c.accept("reply-1", 0, false), "first caption accepted")
    ok(!c.accept("reply-1", 0, false), "duplicate seq rejected")
    ok(c.accept("reply-1", 1, true), "final accepted")
    ok(!c.accept("reply-1", 2, false), "delta after final rejected")
    ok(c.accept("reply-2", 0, false), "new reply resets sequence")
    ok(!c.accept("reply-1", 9, true), "retired reply rejected")
    c.clear()
    ok(!c.accept("reply-2", 1, true), "clear retires active reply")

    ok(!PhoneSafety.allowed("com.icbc", "ICBC", "ICBC"), "listed bank must be protected")
    ok(!PhoneSafety.allowed("com.android.settings", "Settings", "Settings"), "settings must be protected")
    ok(!PhoneSafety.allowed("qa.synthetic.bank", "Synthetic Bank", "Synthetic Bank"), "bank label must be protected")
    ok(!PhoneSafety.allowed("qa.synthetic.notes", "Synthetic Bank", "Notes"), "protected launcher label")
    ok(PhoneSafety.allowed("qa.synthetic.notes", "Synthetic Notes", "Synthetic Notes"), "ordinary synthetic app allowed")
    ok(PhoneSafety.allowed("qa.synthetic.game", "QA Game", "QA Game"), "ordinary game allowed")
    ok(PhoneSafety.protected("请输入验证码"), "Chinese OTP prompt protected")
    ok(PhoneSafety.protected("Password"), "English password protected")
    ok(!PhoneSafety.protected("Weather"), "plain label not protected")
    ok(PhoneSafety.sensitiveValue("123456"), "digits-only value sensitive")
    ok(PhoneSafety.sensitiveValue("sk-qa-synthetic"), "synthetic key-shaped value sensitive")
    ok(!PhoneSafety.sensitiveValue("Review notes"), "ordinary value not sensitive")

    ok(ProtectedPages.isProtected("com.miui.securitycenter", emptyList()), "MIUI security center package protected")
    ok(ProtectedPages.isProtected("com.android.settings", listOf("无障碍")), "settings accessibility page protected")
    ok(ProtectedPages.isProtected("com.miui.settings", listOf("Developer options")), "MIUI settings developer page protected")
    ok(!ProtectedPages.isProtected("com.android.settings", listOf("Wi‑Fi")), "ordinary settings page not package-level blocked")
    ok(!ProtectedPages.isProtected("qa.synthetic.one", listOf("Accessibility")), "ordinary app title not package protected")
    println("captions+safety passed")
}

fun main() {
    geometry()
    presentation()
    swipeAndFence()
    captionsAndSafety()
    println("V20 SkyLogicCheck: all assertions passed")
}
