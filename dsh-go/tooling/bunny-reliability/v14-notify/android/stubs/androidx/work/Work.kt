package androidx.work

import android.content.Context
import fixture.FakeAndroid
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit

class Data private constructor(private val values: Map<String, Any?>) {
    fun getBoolean(key: String, defaultValue: Boolean): Boolean = (values[key] as? Boolean) ?: defaultValue
    fun getString(key: String, defaultValue: String?): String? = (values[key] as? String) ?: defaultValue
    class Builder {
        private val values = LinkedHashMap<String, Any?>()
        fun putBoolean(key: String, value: Boolean): Builder { values[key] = value; return this }
        fun putString(key: String, value: String?): Builder { values[key] = value; return this }
        fun build(): Data = Data(values.toMap())
    }
}

enum class NetworkType { CONNECTED, NOT_REQUIRED }
class Constraints private constructor(val networkType: NetworkType?) {
    class Builder {
        private var network: NetworkType? = null
        fun setRequiredNetworkType(type: NetworkType): Builder { network = type; return this }
        fun build(): Constraints = Constraints(network)
    }
}

abstract class WorkRequest {
    var id: UUID = UUID.randomUUID()
    var inputData: Data = Data.Builder().build()
    var initialDelayMs: Long = 0L
    var constraints: Constraints? = null
    var expedited: Boolean = false
    var periodicIntervalMs: Long? = null
}

class OneTimeWorkRequest : WorkRequest() {
    class Builder(private val workerClass: Class<out Worker>) {
        private val request = OneTimeWorkRequest()
        fun setInitialDelay(duration: Long, unit: TimeUnit): Builder { request.initialDelayMs = unit.toMillis(duration); return this }
        fun setConstraints(constraints: Constraints): Builder { request.constraints = constraints; return this }
        fun setInputData(data: Data): Builder { request.inputData = data; return this }
        fun setExpedited(policy: OutOfQuotaPolicy): Builder { request.expedited = true; return this }
        fun build(): OneTimeWorkRequest = request
    }
}

class PeriodicWorkRequest : WorkRequest() {
    class Builder(workerClass: Class<out Worker>, repeatInterval: Long, repeatIntervalTimeUnit: TimeUnit) {
        private val request = PeriodicWorkRequest().apply { periodicIntervalMs = repeatIntervalTimeUnit.toMillis(repeatInterval) }
        fun setInitialDelay(duration: Long, unit: TimeUnit): Builder { request.initialDelayMs = unit.toMillis(duration); return this }
        fun build(): PeriodicWorkRequest = request
    }
}

enum class ExistingWorkPolicy { REPLACE, KEEP }
enum class ExistingPeriodicWorkPolicy { KEEP }
enum class OutOfQuotaPolicy { RUN_AS_NON_EXPEDITED_WORK_REQUEST }

class Operation {
    val result: Future<Any?> = CompletableFuture.completedFuture("SUCCESS")
}

open class WorkManager {
    companion object {
        fun getInstance(context: Context): WorkManager = FakeAndroid.workManager
    }
    open fun cancelUniqueWork(name: String) {}
    open fun enqueueUniqueWork(name: String, policy: ExistingWorkPolicy, request: OneTimeWorkRequest): Operation = Operation()
    open fun enqueueUniquePeriodicWork(name: String, policy: ExistingPeriodicWorkPolicy, request: PeriodicWorkRequest): Operation = Operation()
}

class WorkerParameters(val id: UUID = UUID.randomUUID(), val inputData: Data = Data.Builder().build(), var stopped: Boolean = false)

abstract class Worker(private val context: Context, private val parameters: WorkerParameters) {
    val applicationContext: Context get() = context
    val id: UUID get() = parameters.id
    val inputData: Data get() = parameters.inputData
    val isStopped: Boolean get() = parameters.stopped
    open fun onStopped() {}
    abstract fun doWork(): Result
    class Result private constructor(val state: String) {
        companion object {
            fun success(): Result = Result("success")
            fun retry(): Result = Result("retry")
            fun failure(): Result = Result("failure")
        }
        override fun toString(): String = "Result($state)"
    }
}
