// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import kotlin.system.exitProcess

// Host JVM micro-benchmarks of real pure-Kotlin validation/switch helpers.
// These numbers are NOT Android/ART measurements and NOT device power data.
private fun bench(name: String, ops: Int, warm: Int, block: (Int) -> Long) {
    var sink = 0L
    for (i in 0 until warm) sink = sink xor block(i)
    val start = System.nanoTime()
    for (i in 0 until ops) sink = sink xor block(i)
    val elapsed = System.nanoTime() - start
    val ns = elapsed.toDouble() / ops
    println("BENCH " + name + " ops=" + ops + " totalMs=" + (elapsed / 1_000_000.0) + " nsPerOp=" + ns + " sink=" + sink)
}

fun main() {
    bench("PhoneSafety.allowed", 100000, 100000) {
        if (PhoneSafety.allowed("com.example.chat", "Chat", "com.example.chat")) 1L else 0L
    }
    bench("PhoneSafety.protected", 200000, 100000) {
        if (PhoneSafety.protected("synthetic list item label")) 1L else 0L
    }
    bench("PhoneSafety.secretText", 200000, 100000) {
        if (PhoneSafety.secretText("synthetic list item label")) 1L else 0L
    }
    run {
        val p = SkyPresentation()
        var epoch = 0L
        var sink = 0L
        for (i in 0 until 100000) { epoch++; if (p.foreground(epoch, SkyAccess.AVAILABLE)) sink++ }
        val start = System.nanoTime()
        val ops = 5000000
        for (i in 0 until ops) {
            epoch++
            if (p.foreground(epoch, if ((i and 1) == 0) SkyAccess.AVAILABLE else SkyAccess.BLOCKED)) sink++
        }
        val elapsed = System.nanoTime() - start
        println("BENCH SkyPresentation.foreground ops=" + ops + " totalMs=" + (elapsed / 1_000_000.0) + " nsPerOp=" + (elapsed.toDouble() / ops) + " sink=" + sink)
    }
    run {
        var invalid = 0L
        val p = SkydivePolicy { invalid++ }
        var app = "a.app"
        var window = 1
        val start = System.nanoTime()
        val ops = 200000
        for (i in 0 until ops) {
            window = if ((i and 1) == 0) 2 else 1
            p.switch(app, window, true)
        }
        val elapsed = System.nanoTime() - start
        println("BENCH SkydivePolicy.sameAppWindowSwitch ops=" + ops + " totalMs=" + (elapsed / 1_000_000.0) + " nsPerOp=" + (elapsed.toDouble() / ops) + " invalidations=" + invalid)
    }
    run {
        val p = SkydivePolicy { }
        val start = System.nanoTime()
        val ops = 100000
        for (i in 0 until ops) {
            p.switch(if ((i and 1) == 0) "a.app" else "b.app", 1 + (i and 3), true)
        }
        val elapsed = System.nanoTime() - start
        println("BENCH SkydivePolicy.crossAppSwitch ops=" + ops + " totalMs=" + (elapsed / 1_000_000.0) + " nsPerOp=" + (elapsed.toDouble() / ops))
    }
    run {
        val fence = SkyFence("perf-session")
        fence.render("perf-session", "run", 0)
        var ok = 0L
        val start = System.nanoTime()
        val ops = 1000000
        for (i in 0 until ops) {
            if (fence.render("perf-session", "run", 0)) ok++
        }
        val elapsed = System.nanoTime() - start
        println("BENCH SkyFence.render ops=" + ops + " totalMs=" + (elapsed / 1_000_000.0) + " nsPerOp=" + (elapsed.toDouble() / ops) + " ok=" + ok)
    }
    exitProcess(0)
}
