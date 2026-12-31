// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import org.junit.Assert.*
import org.junit.Test

class SkyPresentationTest {
    @Test
    fun restrictedSpeechCannotReturnOnNextScreen() {
        val captions = DuplexCaption()
        val delta = "response.spoken.delta"
        assertEquals("a", captions.push(delta, 3, 0, "a"))
        captions.retire()
        assertNull(captions.push("turn_eos", 3, 1, "ab"))
        captions.retire(4)
        captions.retire(2)
        assertNull(captions.push(delta, 4, 0, "b"))
        assertEquals("c", captions.push(delta, 5, 0, "c"))
    }

    @Test
    fun switchesDoNotInventPauseOrResume() {
        val ui = SkyPresentation()
        repeat(100) { assertFalse(ui.foreground(it.toLong(), SkyAccess.AVAILABLE)) }
        assertEquals("正在操作", ui.title("正在操作"))
        assertTrue(ui.foreground(100, SkyAccess.BLOCKED))
        assertTrue(ui.title("正在操作").contains("已禁止"))
        assertFalse(ui.title("已暂停").contains("已暂停"))
        ui.paused(false)
        assertFalse(ui.canResume)
        assertFalse(ui.title("已暂停").contains("已暂停"))
        ui.paused(true)
        assertFalse(ui.canResume)
        assertTrue(ui.title("正在听").contains("已暂停"))
        assertFalse(ui.foreground(99, SkyAccess.AVAILABLE))
        assertFalse(ui.foreground(100, SkyAccess.AVAILABLE))
        assertTrue(ui.foreground(101, SkyAccess.PROTECTED))
        assertTrue(ui.title("观察屏幕").contains("系统保护"))
        assertTrue(ui.foreground(102, SkyAccess.AVAILABLE))
        assertTrue(ui.canResume)
        assertTrue(ui.title("正在操作").contains("已暂停"))
        ui.resumed()
        assertEquals("正在听", ui.title("正在听"))
    }

    @Test
    fun delayedActivityDoesNotAcknowledgeStop() {
        val ui = SkyPresentation()
        ui.paused(false)
        assertEquals("正在暂停动作", ui.title("已暂停"))
        ui.paused(true)
        assertEquals("动作已暂停", ui.title("正在操作"))
        ui.foreground(1, SkyAccess.UNAVAILABLE)
        assertFalse(ui.canResume)
    }

    @Test
    fun safeInsetsLargeTextLandscapeKeyboardAndEdges() {
        for (b in
            listOf(
                SkyBounds(12, 36, 308, 485),
                SkyBounds(50, 16, 570, 210),
                SkyBounds(8, 44, 246, 172),
            )) {
            val width = minOf(360, b.right - b.left)
            for (x in listOf(-400, 900)) for (height in listOf(48, 96, 120)) for (sub in
                listOf(0, 52, 96)) {
                val p = b.place(x, 900, width, height, 48, 64, 16, sub, 6)
                assertTrue(p.x >= b.left && p.x + width <= b.right)
                assertTrue(p.y >= b.top && p.y + height <= b.bottom)
                if (p.canRecord) assertTrue(p.y + 48 >= b.top + 80)
                p.captionY?.let { y ->
                    assertTrue(y >= b.top && y + sub <= b.bottom)
                    assertTrue(y >= p.y + height + 6 || y + sub + 6 <= p.y)
                }
            }
        }
    }
}
