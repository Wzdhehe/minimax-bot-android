// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.isolation

/**
 * Pure byte-window arithmetic for SAF-backed local file references.
 *
 * An AssetFileDescriptor.length >= 0 is a hard upper bound even when the
 * underlying descriptor can address more bytes; UNKNOWN_LENGTH (-1) means the
 * bound must come from the actual file or provider-reported size. Callers map
 * rejected inputs to local_file_unavailable/invalid_request without touching a
 * descriptor outside the entry lock.
 */
internal object BunnyLocalFileBounds {
    const val UNKNOWN_LENGTH = -1L

    fun declaredLimit(rawLength: Long): Long? {
        require(rawLength >= UNKNOWN_LENGTH) { "invalid descriptor length" }
        return rawLength.takeIf { it >= 0L }
    }

    fun physicalLength(endOffset: Long, startOffset: Long): Long {
        require(startOffset >= 0L) { "negative start offset" }
        require(endOffset >= startOffset) { "end precedes start" }
        return endOffset - startOffset
    }

    fun absoluteOffset(startOffset: Long, offset: Long): Long {
        require(startOffset >= 0L && offset >= 0L) { "negative offset" }
        require(offset <= Long.MAX_VALUE - startOffset) { "offset overflow" }
        return startOffset + offset
    }

    fun effectiveSize(declared: Long?, physical: Long?, reported: Long?): Long? {
        if (declared != null) {
            require(declared >= 0L) { "negative declared length" }
            if (physical != null) {
                require(physical >= 0L) { "negative physical length" }
                return minOf(physical, declared)
            }
            return declared
        }
        val fallback = physical ?: reported
        if (fallback != null) require(fallback >= 0L) { "negative size" }
        return fallback
    }

    fun readableCount(offset: Long, requested: Int, declared: Long?): Int {
        require(offset >= 0L && requested > 0) { "invalid read range" }
        if (declared == null) return requested
        require(declared >= 0L) { "negative declared length" }
        if (offset >= declared) return 0
        return minOf(requested.toLong(), declared - offset).toInt()
    }
}
