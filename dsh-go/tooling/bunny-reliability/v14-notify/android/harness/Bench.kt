package harness

import io.github.ccch1mneyyy.dsh_app.runtime.*
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

private fun median(values: List<Double>): Double {
    val sorted = values.sorted()
    val n = sorted.size
    return if (n % 2 == 1) sorted[n / 2] else (sorted[n / 2 - 1] + sorted[n / 2]) / 2.0
}

fun main(args: Array<String>) {
    val out = args.firstOrNull() ?: "android-bench.json"
    val runs = 5
    val rows = JSONArray()
    fun bench(name: String, iterations: Int, block: () -> Long) {
        block(); // warmup
        val times = mutableListOf<Double>()
        var checksum = 0L
        repeat(runs) {
            val t0 = System.nanoTime()
            checksum += block()
            times.add((System.nanoTime() - t0) / 1_000_000.0)
        }
        val row = JSONObject()
        row.put("name", name)
        row.put("iterations", iterations)
        row.put("warmups", 1)
        row.put("runs", runs)
        row.put("samplesMs", JSONArray(times))
        row.put("medianMs", median(times))
        row.put("minMs", times.minOrNull() ?: 0.0)
        row.put("maxMs", times.maxOrNull() ?: 0.0)
        row.put("checksum", checksum)
        rows.put(row)
    }
    bench("BunnyPollCadence.next x2e6", 2_000_000) {
        val c = BunnyPollCadence()
        val plan = BunnyWakePlan(0, 0, false)
        var sum = 0L
        var i = 0
        while (i < 2_000_000) {
            sum += c.next(1000L + i, plan, i % 11 == 0, i % 7 == 0, i % 13 == 0)
            i++
        }
        sum
    }
    bench("BunnyWakePlan.due x2e6", 2_000_000) {
        val plan = BunnyWakePlan(5000, 0, false)
        var sum = 0L
        var i = 0
        while (i < 2_000_000) {
            if (plan.due(i.toLong(), i % 2 == 0)) sum += 1
            i++
        }
        sum
    }
    bench("BunnyNoticeLedger.update x50k", 50_000) {
        val event = BunnyNotice("s", "chat", "e")
        val plan = BunnyWakePlan(0, 0, false)
        var sum = 0L
        var i = 0
        while (i < 50_000) {
            val ledger = BunnyNoticeLedger()
            ledger.update(listOf(event), emptyList(), false, {}, {})
            if (ledger.update(listOf(event), emptyList(), false, {}, {})) sum += 1
            i++
        }
        sum
    }
    val root = JSONObject()
    root.put("generatedAt", java.time.Instant.now().toString())
    root.put("productSha", System.getenv("PRODUCT_SHA") ?: "unknown")
    root.put("jvm", System.getProperty("java.version"))
    root.put("note", "JVM microbenchmark only; not device CPU, battery, wakeups or FPS")
    root.put("benchmarks", rows)
    File(out).parentFile?.mkdirs()
    File(out).writeText(root.toString(2))
    println("ANDROID_BENCH out=" + out)
}
