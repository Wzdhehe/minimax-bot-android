package io.github.ccch1mneyyy.dsh_app.notify

import android.content.Context
import fixture.NotifySink

class ChatNotifier(private val app: Context) {
    data class Post(
        val group: String,
        val key: String,
        val attention: Boolean,
        val title: String,
        val text: String,
        val publicText: String,
        val sessionId: String,
        val host: String,
        val kind: String,
        val eventId: String?,
        val canApprove: Boolean = false,
        val fullText: String? = null,
        val expiresAtMs: Long? = null,
    )
    fun status(): Map<String, Any> = NotifySink.status.toMap()
    fun show(post: Post) { NotifySink.shows.add(post) }
    fun cancel(group: String, key: String) { NotifySink.cancels.add(group to key) }
    fun cancelGroup(group: String) {}
    fun cancelAll() {}
}
