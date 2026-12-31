@file:Suppress("PackageDirectoryMismatch")
// SPDX-License-Identifier: AGPL-3.0-only
// Independent host SDK fakes (deterministic main queue + clock) compiled
// before android.jar. They contain no product code.
package android.os

class FakeRuntime {
    companion object {
        @Volatile var now = 1000L
        private var seq = 0L
        private val tasks = mutableListOf<Triple<Long, Long, Runnable>>()
        @Synchronized fun reset(start: Long = 1000L) { now = start; tasks.clear(); seq = 0 }
        @Synchronized fun post(r: Runnable): Boolean {
            tasks.add(Triple(now, ++seq, r)); return true
        }
        @Synchronized fun postDelayed(r: Runnable, ms: Long): Boolean {
            tasks.add(Triple(now + maxOf(0L, ms), ++seq, r)); return true
        }
        @Synchronized fun pending() = tasks.size
        @Synchronized fun remove(r: Runnable) { tasks.removeAll { it.third === r } }
        @Synchronized fun runNext(): Boolean {
            val next = tasks.minWithOrNull(compareBy({ it.first }, { it.second })) ?: return false
            tasks.remove(next)
            if (next.first > now) now = next.first
            next.third.run()
            return true
        }
        @Synchronized fun advance(ms: Long) {
            val target = now + ms
            while (true) {
                val next = tasks.filter { it.first <= target }.minWithOrNull(compareBy({ it.first }, { it.second })) ?: break
                tasks.remove(next)
                now = maxOf(now, next.first)
                next.third.run()
            }
            now = target
        }
        @Synchronized fun drain(limit: Int = 10000) {
            var n = 0
            while (n++ < limit && runNext()) {}
            if (pending() != 0) error("queue did not drain")
        }
    }
}

class Handler(looper: Looper) {
    fun post(r: Runnable): Boolean = FakeRuntime.post(r)
    fun postDelayed(r: Runnable, ms: Long): Boolean = FakeRuntime.postDelayed(r, ms)
    fun removeCallbacks(r: Runnable) { FakeRuntime.remove(r) }
    fun removeCallbacksAndMessages(token: Any?) { FakeRuntime.reset(FakeRuntime.now) }
}

class Looper {
    companion object {
        @JvmStatic fun getMainLooper() = Looper()
    }
}

object SystemClock {
    @JvmStatic fun elapsedRealtime(): Long = FakeRuntime.now
}
