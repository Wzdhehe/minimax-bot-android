package io.github.ccch1mneyyy.dsh_app.notify

class NotifyPlugin {
    companion object {
        fun foregroundSchedule(session: String, kind: String, id: String): Boolean {
            foregroundCalls.add(listOf(session, kind, id))
            return foregroundResult
        }
        var foregroundResult: Boolean = false
        val foregroundCalls = mutableListOf<List<String>>()
    }
}
