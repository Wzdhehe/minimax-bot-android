// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Independent red tests for defects observed at fixed V20 baseline
 * 4b134ef767213cacb4653da50a7cc73b0f93538f. These assertions express the required
 * behavior and fail on the baseline; they are expected red until product fixes land.
 */
class V20PolicyRedTest {
    private val root: File = System.getProperty("v20.repoRoot")?.let(::File) ?: File(".").absoluteFile
    private fun source(rel: String) = File(root, rel).readText(Charsets.UTF_8)

    @Test
    fun ocrTimeoutOrBusyMustNotBeAcceptedAsNoText() {
        // PhoneOcr.read returns emptyList() on busy/timeout/execution failure.
        // For sparse screenshots this must reject the frame, not pass it through.
        val nodes = listOf("Canvas")
        assertTrue(PhoneOcrPolicy.needed(nodes))
        assertNull("OCR failure on a sparse screen must reject the frame",
            PhoneOcrPolicy.filter(nodes, emptyList()))
    }

    @Test
    fun duplexGestureCompletionMustAcknowledgePendingPause() {
        val src = source("dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/DuplexLink.kt")
        val start = src.indexOf("\"gesture\" -> {")
        assertTrue("gesture dispatch branch must exist", start >= 0)
        val end = src.indexOf("\"revoke\" -> {", start)
        assertTrue("revoke branch must follow gesture", end > start)
        val block = src.substring(start, end)
        assertTrue(
            "DuplexLink gesture completion must acknowledge a pending pause via window.paused(...) like SkydiveBridge.execute/switchApp",
            Regex("window\\.paused\\s*\\(").containsMatchIn(block)
        )
    }
}
