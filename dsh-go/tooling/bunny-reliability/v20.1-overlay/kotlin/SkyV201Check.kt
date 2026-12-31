// SPDX-License-Identifier: AGPL-3.0-only
// Independent V20.1 JVM checks over real SkyState.kt, SkyPresentation.kt,
// PhoneSafety.kt, ProtectedPages.kt and UiTree.kt. Synthetic input only.
package io.github.ccch1mneyyy.dsh_app.bot

import io.github.ccch1mneyyy.dsh_app.phone.a11y.ProtectedPages

private fun ok(value: Boolean, message: String) {
    if (!value) throw AssertionError(message)
}

private fun draftLifecycle() {
    val d = SkyDraft()
    ok(d.pending == null, "new draft has no pending submit")
    d.edited()
    val first = d.begin() ?: error("first submit id missing")
    ok(d.pending == first, "pending id retained")
    ok(d.begin() == null, "same edit version must not submit twice")
    d.edited()
    ok(d.settle(first, true) == SkyDraft.Result.IGNORE, "edited draft ignores late acceptance")
    ok(d.pending == null, "late ack clears pending marker only")
    val second = d.begin() ?: error("edited version can submit again")
    ok(second != first, "new edit version gets a new command id")
    ok(d.settle("qa-wrong-id", true) == SkyDraft.Result.IGNORE, "unknown command ignored")
    ok(d.pending == second, "foreign callback must not settle current submit")
    ok(d.settle(second, false) == SkyDraft.Result.KEEP, "rejected submit keeps draft")
    val third = d.begin() ?: error("rejected submit can retry same draft")
    ok(third != second, "retry uses a fresh command id")
    ok(d.settle(third, true) == SkyDraft.Result.CLEAR, "accepted unchanged draft clears")
    ok(d.pending == null, "cleared after acceptance")
    // Editing and typing the original string back still counts as a new version.
    val same = SkyDraft()
    same.edited()
    val a = same.begin() ?: error("same-text a")
    same.edited()
    same.edited()
    ok(same.settle(a, true) == SkyDraft.Result.IGNORE, "edit generation catches revert-to-original text")
    println("draft lifecycle passed")
}

private fun presentationUncertainty() {
    val p = SkyPresentation()
    ok(!p.restricted && !p.canResume && !p.pending && !p.unknown, "initial presentation")
    ok(!p.foreground(1, SkyAccess.AVAILABLE), "initial available transition is a no-op")
    ok(p.foreground(2, SkyAccess.BLOCKED), "blocked transition applies")
    ok(p.foreground(3, SkyAccess.AVAILABLE), "available transition clears restriction")
    p.paused(true)
    ok(p.canResume, "confirmed paused safe point can resume when available")
    p.uncertain()
    ok(p.unknown, "uncertain flag set")
    ok(!p.canResume, "uncertain outcome must disable continue")
    ok(p.title("待命") == "操作结果未知，请手动检查，勿重复执行", "uncertain title: " + p.title("待命"))
    ok(!p.foreground(4, SkyAccess.AVAILABLE), "available foreground cannot clear uncertainty")
    ok(p.unknown && !p.canResume, "late foreground does not resurrect continue")
    val q = SkyPresentation()
    q.foreground(10, SkyAccess.BLOCKED)
    q.paused(false)
    ok(q.pending && !q.canResume, "blocked pending pause cannot resume")
    q.paused(true)
    ok(!q.canResume, "blocked access cannot resume before returning to allowed foreground")
    ok(q.foreground(10, SkyAccess.AVAILABLE) == false, "stale epoch cannot roll back restriction")
    ok(q.restricted, "stale epoch keeps restriction")
    ok(q.foreground(11, SkyAccess.AVAILABLE), "new epoch clears restriction")
    ok(q.canResume, "confirmed safe point allows continue after return")
    var changes = 0
    repeat(50) { if (q.foreground(12L + it, SkyAccess.AVAILABLE)) changes++ }
    ok(changes == 0, "repeated available events are ignored")
    println("presentation uncertainty passed")
}

private fun geometryAndSwipe() {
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
    val landscape = SkyBounds(0, 0, 844, 300)
    val lp = landscape.place(0, 0, 360, 112, 48, 64, 16, 112, 6)
    ok(lp.canRecord && lp.y + 112 <= 300, "landscape root placement failed: $lp")
    val tiny = SkyBounds(0, 0, 640, 130).place(0, 999, 360, 112, 48, 64, 16, 60, 6)
    ok(!tiny.canRecord, "short landscape must not allow recording: $tiny")
    ok(tiny.y >= 0 && tiny.y + 112 <= 130, "short landscape root must stay inside: $tiny")

    val slide = SkySlide(64, 8)
    slide.down(3, 500f)
    ok(slide.move(3, 437f) == false, "63px below threshold")
    ok(slide.move(3, 436f) == true, "64px cancels")
    ok(slide.move(3, 438f) == true, "hysteresis holds cancel")
    ok(slide.move(3, 445f) == false, "returning below threshold-slop restores")
    ok(slide.move(7, 0f) == null, "other pointer ignored")
    ok(slide.move(3, 436f) == true, "second upward move cancels")

    val fence = SkyFence("qa-session")
    ok(!fence.begin(), "fence cannot begin before render")
    ok(fence.render("qa-session", "", 1), "initial render accepted")
    ok(fence.begin(), "idle fence begins")
    ok(!fence.pause(), "pause while busy unconfirmed")
    ok(!fence.resume(), "cannot resume while busy")
    fence.end()
    ok(fence.resume(), "resume after busy end succeeds")
    ok(fence.begin(), "fence executes after resume")
    ok(fence.handoff("qa-session", "", 1, "next-run", "switch-1") == "unknown", "busy handoff is unknown")
    fence.end()
    ok(!fence.resume() && !fence.begin(), "pending handoff blocks resume/execute")
    ok(fence.render("qa-session", "next-run", 2), "next run render accepted")
    ok(fence.resume(), "new run resumes after pending handoff cleared")
    ok(!fence.activate("switch-1"), "old handoff grant cannot activate")
    println("geometry=$checked swipe+fence passed")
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

    ok(!PhoneSafety.allowed("com.icbc", "ICBC", "ICBC"), "listed bank protected")
    ok(!PhoneSafety.allowed("com.android.settings", "Settings", "Settings"), "settings protected")
    ok(!PhoneSafety.allowed("qa.synthetic.bank", "Synthetic Bank", "Synthetic Bank"), "bank label protected")
    ok(PhoneSafety.allowed("qa.synthetic.notes", "Synthetic Notes", "Synthetic Notes"), "ordinary app allowed")
    ok(PhoneSafety.protected("请输入验证码"), "Chinese OTP prompt protected")
    ok(PhoneSafety.protected("Password"), "English password protected")
    ok(!PhoneSafety.protected("Weather"), "plain label not protected")
    ok(PhoneSafety.sensitiveValue("123456"), "digits-only value sensitive")
    ok(PhoneSafety.sensitiveValue("sk-qa-synthetic"), "synthetic key value sensitive")
    ok(!PhoneSafety.sensitiveValue("Review notes"), "ordinary value not sensitive")
    ok(ProtectedPages.isProtected("com.miui.securitycenter", emptyList()), "MIUI security center protected")
    ok(ProtectedPages.isProtected("com.android.settings", listOf("无障碍")), "settings accessibility protected")
    ok(ProtectedPages.isProtected("com.miui.settings", listOf("Developer options")), "developer options protected")
    ok(!ProtectedPages.isProtected("com.android.settings", listOf("Wi-Fi")), "ordinary Wi-Fi settings not package blocked")
    ok(!ProtectedPages.isProtected("qa.synthetic.one", listOf("Accessibility")), "ordinary app title not protected")
    println("captions+safety passed")
}

fun main() {
    draftLifecycle()
    presentationUncertainty()
    geometryAndSwipe()
    captionsAndSafety()
    println("V20.1 SkyV201Check: all assertions passed")
}
