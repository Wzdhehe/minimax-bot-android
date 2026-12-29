package fixture

import io.github.ccch1mneyyy.dsh_app.notify.ChatNotifier

object NotifySink {
    var status: MutableMap<String, Any> = mutableMapOf("enabled" to true, "done" to true, "attention" to true)
    val shows = mutableListOf<ChatNotifier.Post>()
    val cancels = mutableListOf<Pair<String, String>>()
    fun reset() {
        status = mutableMapOf("enabled" to true, "done" to true, "attention" to true)
        shows.clear(); cancels.clear()
        io.github.ccch1mneyyy.dsh_app.notify.NotifyPlugin.foregroundResult = false
        io.github.ccch1mneyyy.dsh_app.notify.NotifyPlugin.foregroundCalls.clear()
        io.github.ccch1mneyyy.dsh_app.MainActivity.inForeground = false
        io.github.ccch1mneyyy.dsh_app.diagnostics.BunnyServiceFacts.noticePolls.set(0)
        io.github.ccch1mneyyy.dsh_app.diagnostics.BunnyServiceFacts.botForeground = false
    }
}
