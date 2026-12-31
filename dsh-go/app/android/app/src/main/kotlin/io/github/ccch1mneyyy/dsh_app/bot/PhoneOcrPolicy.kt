// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import io.github.ccch1mneyyy.dsh_app.phone.a11y.ScreenMask

internal sealed interface OcrRead {
    class Success(val lines: List<String>) : OcrRead
    enum class Failure : OcrRead { BUSY, TIMEOUT, INTERRUPTED, UNAVAILABLE, FAILED }
}

internal object PhoneOcrPolicy {
    fun needed(nodes: List<String>) = nodes.asSequence().map { it.trim() }
        .filter { it.isNotEmpty() }.distinct().take(4).count() < 4

    fun filter(nodes: List<String>, read: OcrRead): List<String>? = when (read) {
        is OcrRead.Failure -> null
        is OcrRead.Success -> sanitize(nodes, read.lines)
    }

    // An untyped empty list from an older caller has no proof of success.
    fun filter(nodes: List<String>, lines: List<String>): List<String>? =
        if (lines.isEmpty() && needed(nodes)) null else sanitize(nodes, lines)

    // null rejects the whole frame. Never forward a masked image as if it were safe.
    private fun sanitize(nodes: List<String>, lines: List<String>): List<String>? {
        if (lines.any { PhoneSafety.protected(it) || PhoneSafety.secretText(it) || ScreenMask.mask(it) != it }) return null
        return lines.asSequence().map { it.trim() }.filter { it.isNotEmpty() && it !in nodes }
            .map { it.take(96) }.distinct().take(16).toList()
    }
}
