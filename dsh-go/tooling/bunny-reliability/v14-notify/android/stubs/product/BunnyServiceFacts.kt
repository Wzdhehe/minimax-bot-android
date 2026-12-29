package io.github.ccch1mneyyy.dsh_app.diagnostics

object BunnyServiceFacts {
    @Volatile var botForeground: Boolean = false
    val noticePolls = java.util.concurrent.atomic.AtomicLong()
}
