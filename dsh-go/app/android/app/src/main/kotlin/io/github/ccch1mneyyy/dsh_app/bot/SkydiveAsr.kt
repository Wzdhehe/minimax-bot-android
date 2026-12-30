// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import io.github.ccch1mneyyy.dsh_app.model.*
import io.github.ccch1mneyyy.dsh_app.nativemedia.SpeechGate
import io.github.ccch1mneyyy.dsh_app.voice.pcm16Wav
import okhttp3.RequestBody
import okio.BufferedSink
import java.util.concurrent.atomic.AtomicReference

/** One physical hold. A quiet edge never commits a clip. */
internal class VoiceClip {
    private val gate = SpeechGate(false)
    private val samples = ShortArray(LIMIT_SECONDS * 16000)
    private var size = 0
    private var speech = false
    val full get() = size >= samples.size
    val valid get() = !full && size >= 4800 && speech

    fun append(frame: ShortArray) {
        require(frame.size == FRAME && !full)
        frame.copyInto(samples, size)
        size += FRAME
        if (gate.consume(SpeechGate.levelOf(frame, FRAME), size / 16L) == SpeechGate.Edge.START) speech = true
    }

    fun tail(frame: ShortArray, count: Int) {
        require(count in 0 until FRAME && size + count < samples.size)
        frame.copyInto(samples, size, 0, count)
        size += count
    }

    fun wav(): ByteArray {
        check(valid)
        return pcm16Wav(samples, size)
    }

    fun clear() = samples.fill(0)
    companion object {
        const val LIMIT_SECONDS = 60
        const val FRAME = 320
    }
}

internal class VoiceTurn(val session: String, val run: String, val revision: Long, val id: String) {
    private enum class Phase { STARTING, HELD, RELEASED, REQUEST, DONE }
    private val phase = AtomicReference(Phase.STARTING)
    private val call = AtomicReference<ProviderCall?>()
    val opening get() = phase.get() == Phase.STARTING
    val live get() = phase.get() != Phase.DONE
    val capturing get() = opening || phase.get() == Phase.HELD
    fun started() = phase.compareAndSet(Phase.STARTING, Phase.HELD)
    fun finish(): Boolean {
        if (phase.compareAndSet(Phase.STARTING, Phase.DONE)) return false
        return phase.compareAndSet(Phase.HELD, Phase.RELEASED)
    }
    fun claim() = phase.compareAndSet(Phase.RELEASED, Phase.REQUEST)
    fun complete() = phase.compareAndSet(Phase.REQUEST, Phase.DONE)
    fun cancel() {
        phase.set(Phase.DONE)
        call.getAndSet(null)?.cancel()
    }

    fun event(type: String) = mapOf<String, Any>("type" to type, "sessionId" to session,
        "runId" to run, "revision" to revision, "pressId" to id)

    fun recognize(wav: ByteArray, provider: NativeProvider, network: MmxTransport, current: () -> Boolean): String {
        // Even a 503 Retry-After: 0 must not replay a billable multipart POST.
        val once = MmxTransport { request ->
            val body = checkNotNull(request.body)
            network.media(request.newBuilder().post(object : RequestBody() {
                override fun isOneShot() = true
                override fun contentType() = body.contentType()
                override fun contentLength() = body.contentLength()
                override fun writeTo(sink: BufferedSink) = body.writeTo(sink)
            }).build())
        }
        check(phase.get() == Phase.REQUEST && current())
        return MmxApi(provider, once) {
            check(call.compareAndSet(null, it))
            check(phase.get() == Phase.REQUEST && current())
        }.transcribe(MmxInput("wav", wav), strictText = true).also { check(live && current()) }
    }
}
