// SPDX-License-Identifier: AGPL-3.0-only
package android.os
object Looper { fun getMainLooper() = this }
class Handler(looper:Looper) {
    companion object { var posts=0; var accept=true }
    fun post(task:Runnable):Boolean {
        posts++
        if (accept) task.run()
        return accept
    }
    fun removeCallbacks(task:Runnable) {}
}
