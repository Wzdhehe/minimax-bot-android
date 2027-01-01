// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.diagnostics

fun main() {
    val nested = UnsatisfiedLinkError("private path")
    nested.stackTrace = Array(10) { StackTraceElement("io.test.Frame", "attach", "secret", 7) }
    val error = IllegalStateException("secret", nested)
    val caller = Thread.currentThread()
    var delivered = 0
    var attempts = 0
    val previous = Thread.UncaughtExceptionHandler { who, exception ->
        check(who === caller && (exception === error || exception is OutOfMemoryError))
        delivered++
    }
    LaunchEvidence.phase = "FLUTTER_ATTACH"
    run {
        val bytes = LaunchEvidence.encode(error)
        val text = checkNotNull(LaunchEvidence.decode(bytes))
        require(text.startsWith("B1/FLUTTER_ATTACH/UnsatisfiedLinkError/Frame.attach:7"))
        check("private" !in text && "secret" !in text && bytes.size <= 128)
    }
    val handler = LaunchEvidence.wrap(previous) { _ ->
        attempts++
        error("Binder unavailable")
    }
    handler.uncaughtException(caller, error)
    check(attempts == 1 && delivered == 1)
    handler.uncaughtException(caller, OutOfMemoryError())
    check(attempts == 1 && delivered == 2)
    check(LaunchEvidence.decode(null) == null)
    check(LaunchEvidence.decode(ByteArray(129)) == null)
    check(LaunchEvidence.decode("other/private".toByteArray()) == null)
    check(LaunchEvidence.decode("B1/ENGINE/data\nsecret".toByteArray()) == null)
    nested.stackTrace = Array(25) { StackTraceElement("a".repeat(300), "m".repeat(300), null, 124) }
    val long = LaunchEvidence.encode(error)
    check(long.size <= 128 && LaunchEvidence.decode(long) != null)
    println("PASS")
}
