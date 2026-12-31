// SPDX-License-Identifier: AGPL-3.0-only
package io.flutter.plugin.common

class MethodChannel {
    interface Result {
        fun success(result: Any?)
        fun error(code: String, message: String?, details: Any?)
        fun notImplemented()
    }
    val calls = mutableListOf<Pair<String, Any?>>()
    var reply: Any? = true
    var onInvoke: ((String, Any?, Result?) -> Unit)? = null
    fun invokeMethod(name: String, data: Any?, result: Result? = null) {
        calls.add(name to data)
        val handler = onInvoke
        if (handler != null) handler(name, data, result) else result?.success(reply)
    }
    fun reset() { calls.clear(); onInvoke = null; reply = true }
}
