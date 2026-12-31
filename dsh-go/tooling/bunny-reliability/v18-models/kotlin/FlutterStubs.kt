package io.flutter.plugin.common

interface BinaryMessenger

class MethodCall(val method: String, val arguments: Any?)

class MethodChannel(val messenger: BinaryMessenger, val name: String) {
    interface Result {
        fun success(result: Any?)
        fun error(code: String, message: String?, details: Any?)
        fun notImplemented()
    }

    class RecordedEvent(val method: String, val arguments: Any?)

    var handler: ((MethodCall, Result) -> Unit)? = null

    fun setMethodCallHandler(handler: ((MethodCall, Result) -> Unit)?) {
        this.handler = handler
    }

    fun invokeMethod(method: String, arguments: Any?, result: Result) {
        events.add(RecordedEvent(method, arguments))
        result.success(true)
    }

    companion object {
        val instances = mutableMapOf<String, MethodChannel>()
        val events = mutableListOf<RecordedEvent>()
    }

    init {
        instances[name] = this
    }
}
