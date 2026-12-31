package android.os

object Looper {
    private val main = Looper
    fun getMainLooper(): Looper = main
    fun myLooper(): Looper = main
}

class Handler(val looper: Looper) {
    fun post(runnable: Runnable): Boolean {
        runnable.run()
        return true
    }

    fun postDelayed(runnable: Runnable, delayMillis: Long): Boolean {
        runnable.run()
        return true
    }

    fun removeCallbacks(runnable: Runnable) {}
}

object SystemClock {
    var elapsed: Long = 0L
    fun elapsedRealtime(): Long = elapsed
}

object Process {
    fun myUid(): Int = 10001
}

class UserManager {
    var userProfiles: List<Any> = listOf(Any())
}
