// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.isolation

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class BunnyLocalFileBoundsTest {
    @Test fun explicitLengthCapsPhysicalSizeInBothDirections() {
        assertEquals(80L, BunnyLocalFileBounds.effectiveSize(80L, 120L, null))
        assertEquals(120L, BunnyLocalFileBounds.effectiveSize(200L, 120L, null))
        assertEquals(80L, BunnyLocalFileBounds.effectiveSize(80L, null, 999L))
    }

    @Test fun unknownLengthUsesPhysicalForSeekableAndReportedForStreams() {
        assertNull(BunnyLocalFileBounds.declaredLimit(-1L))
        assertEquals(120L, BunnyLocalFileBounds.effectiveSize(null, 120L, 77L))
        assertEquals(77L, BunnyLocalFileBounds.effectiveSize(null, null, 77L))
        assertNull(BunnyLocalFileBounds.effectiveSize(null, null, null))
        assertEquals(500L, BunnyLocalFileBounds.declaredLimit(500L))
    }

    @Test fun startOffsetAndOverflowAreChecked() {
        assertEquals(25L, BunnyLocalFileBounds.physicalLength(100L, 75L))
        assertThrows(IllegalArgumentException::class.java) {
            BunnyLocalFileBounds.physicalLength(10L, 20L)
        }
        assertThrows(IllegalArgumentException::class.java) {
            BunnyLocalFileBounds.physicalLength(Long.MIN_VALUE, 0L)
        }
        assertThrows(IllegalArgumentException::class.java) {
            BunnyLocalFileBounds.physicalLength(100L, -1L)
        }
        assertEquals(12L, BunnyLocalFileBounds.absoluteOffset(7L, 5L))
        assertThrows(IllegalArgumentException::class.java) {
            BunnyLocalFileBounds.absoluteOffset(5L, Long.MAX_VALUE)
        }
    }

    @Test fun readRequestCrossingDeclaredLimitReturnsOnlyRemainingBytes() {
        assertEquals(10, BunnyLocalFileBounds.readableCount(70L, 20, 80L))
        assertEquals(20, BunnyLocalFileBounds.readableCount(0L, 20, 80L))
        assertEquals(0, BunnyLocalFileBounds.readableCount(85L, 20, 80L))
        assertEquals(20, BunnyLocalFileBounds.readableCount(70L, 20, null))
        assertThrows(IllegalArgumentException::class.java) {
            BunnyLocalFileBounds.readableCount(-1L, 20, 80L)
        }
        assertThrows(IllegalArgumentException::class.java) {
            BunnyLocalFileBounds.readableCount(0L, 0, 80L)
        }
    }

    @Test fun invalidDescriptorLengthsAndSizesAreRejected() {
        assertThrows(IllegalArgumentException::class.java) {
            BunnyLocalFileBounds.declaredLimit(-2L)
        }
        assertThrows(IllegalArgumentException::class.java) {
            BunnyLocalFileBounds.effectiveSize(-1L, 10L, null)
        }
        assertThrows(IllegalArgumentException::class.java) {
            BunnyLocalFileBounds.effectiveSize(null, null, -5L)
        }
    }
}
