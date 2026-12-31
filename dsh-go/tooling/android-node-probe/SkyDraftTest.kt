// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

fun main() {
    val draft = SkyDraft()
    val first = draft.begin()!!
    check(draft.begin() == null)
    draft.edited()
    draft.edited()
    check(draft.settle(first, true) == SkyDraft.Result.IGNORE)
    val old = draft.begin()!!
    draft.edited()
    val latest = draft.begin()!!
    check(draft.settle(old, true) == SkyDraft.Result.IGNORE)
    check(draft.pending == latest)
    check(draft.settle(latest, false) == SkyDraft.Result.KEEP)
    val retry = draft.begin()!!
    check(draft.settle(latest, true) == SkyDraft.Result.IGNORE)
    check(draft.settle(retry, true) == SkyDraft.Result.CLEAR)
    check(draft.settle(retry, true) == SkyDraft.Result.IGNORE)
    val view = SkyPresentation()
    view.foreground(1, SkyAccess.BLOCKED)
    view.paused(false)
    view.uncertain()
    view.foreground(2, SkyAccess.AVAILABLE)
    view.paused(true)
    check(!view.canResume && view.title("").contains("手动检查"))
    println("PASS draft, edit generations, delayed receipts and unknown outcome")
}
