// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.diagnostics

/** Android accepts at most 128 bytes. Never include messages, arguments, file names or thread names. */
internal object LaunchEvidence {
    private const val PREFIX = "B1/"
    private val valid = Regex("""B1/[A-Z_]{1,24}/[a-zA-Z0-9_.$<>:/-]{1,100}""")
    @Volatile var phase = "PROVIDERS"

    fun encode(failure: Throwable): ByteArray {
        var cause = failure
        repeat(8) { cause = cause.cause ?: return@repeat }
        val frames = cause.stackTrace.take(3).joinToString("/") {
            it.className.substringAfterLast('.').takeLast(24) + "." +
                it.methodName.take(20) + ":" + it.lineNumber
        }
        val tag = cause.javaClass.name.substringAfterLast('.').takeLast(42)
        val detail = "$tag/$frames".replace(Regex("""[^a-zA-Z0-9_.$<>:/-]"""), "_").take(100)
        return "$PREFIX$phase/$detail".toByteArray(Charsets.US_ASCII)
    }

    fun decode(bytes: ByteArray?): String? {
        if (bytes == null || bytes.size > 128) return null
        return bytes.toString(Charsets.US_ASCII).takeIf(valid::matches)
    }

    fun wrap(previous: Thread.UncaughtExceptionHandler, record: (ByteArray) -> Unit) =
        Thread.UncaughtExceptionHandler { thread, error ->
            try {
                if (error !is OutOfMemoryError) record(encode(error))
            } catch (_: Throwable) {
                // Preserve the platform's normal termination path even on Binder failure.
            } finally {
                previous.uncaughtException(thread, error)
            }
        }
}
