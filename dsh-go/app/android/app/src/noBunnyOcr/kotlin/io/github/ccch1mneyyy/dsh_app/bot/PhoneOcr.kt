// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

internal object PhoneOcr {
    fun read(@Suppress("UNUSED_PARAMETER") jpeg: ByteArray): OcrRead = OcrRead.Failure.UNAVAILABLE
}
