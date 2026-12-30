// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.model

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.util.Base64
import java.util.UUID
import okhttp3.MultipartBody
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.MediaType.Companion.toMediaType
import org.json.JSONObject

// MiniMax-AI/cli@95de8fee src/client/endpoints.ts and src/commands/{image,video,speech,vision}.
// Explicit CLI subcommands only. No argv, environment, caller URL or local paths.
internal class MmxInput(val extension: String, val bytes: ByteArray)
internal class MmxCommand(val command: String, val value: String) {
    val question get() = "MMX · $command\n$value\n将发送至 MiniMax，可能计费。是否允许？"
    init {
        require(command in setOf("image generate","video generate","speech synthesize","speech transcribe","vision describe"))
        require(value.length in 1..400 && value == value.trim() && value.none { it.isISOControl() })
    }
}
internal class MmxGate(private val clock: () -> Long = System::currentTimeMillis) {
    private class Grant(val question: String, val until: Long, val action: (MmxCommand, (ProviderCall)->Unit) -> JSONObject)
    private val pending = mutableMapOf<String, Grant>()
    @Synchronized fun approve(id: String, question: String, action: (MmxCommand, (ProviderCall)->Unit) -> JSONObject) {
        pending.entries.removeAll { it.value.until <= clock() }
        require(id.matches(Regex("perm_[a-zA-Z0-9-]{8,64}")) && question.length <= 500)
        require(pending.size < 4 && id !in pending)
        pending[id] = Grant(question,clock()+60000,action)
    }
    @Synchronized fun revoke(id: String) { pending.remove(id) }
    @Synchronized fun expire() { pending.entries.removeAll { it.value.until <= clock() } }
    @Synchronized fun clear() = pending.clear()
    fun consume(web: JSONObject, attach: (ProviderCall)->Unit): JSONObject {
        require(web.keys().asSequence().toSet() == setOf("mmx","value","approval"))
        val command = MmxCommand(web.get("mmx") as String,web.get("value") as String)
        val grant = synchronized(this) { pending.remove(web.get("approval") as String) }
        require(grant != null && grant.until > clock() && command.question == grant.question)
        return grant.action(command,attach)
    }
}

internal class MmxApi(private val provider: NativeProvider, private val network: MmxTransport,
    private val attach: (ProviderCall)->Unit = {}) {
    private fun json(path: String, body: JSONObject? = null, audio: MmxInput? = null): JSONObject {
        val builder = provider.mmx(path)
        if (audio != null) {
            require(audio.extension in setOf("wav","mp3","m4a","flac","ogg") && audio.bytes.size in 1..10485760)
            builder.post(MultipartBody.Builder().setType(MultipartBody.FORM)
                .addFormDataPart("model","asr-1.0").addFormDataPart("response_format","json")
                .addFormDataPart("file","speech."+audio.extension,audio.bytes.toRequestBody("application/octet-stream".toMediaType())).build())
        } else if (body != null) builder.post(body.toString().toRequestBody("application/json".toMediaType()))
        return network.media(builder.build()).use { call ->
            attach(call)
            val res = call.execute()
            if (res.status !in 200..299) throw ModelBrokerFailure(ModelBrokerCode.PROVIDER_REJECTED)
            require(res.contentType?.substringBefore(';')?.trim()?.lowercase() == "application/json")
            val max = if (path in listOf("/v1/image_generation","/v1/t2a_v2")) 16*1024*1024 else 1024*1024
            val out = ByteArrayOutputStream()
            copyLimited(res.body,out,max)
            val raw = out.toString("UTF-8")
            requireNativeJsonBudget(raw,ModelBrokerCode.INVALID_RESPONSE)
            val result = JSONObject(raw)
            if (result.has("base_resp") && result.getJSONObject("base_resp").getInt("status_code") != 0)
                throw ModelBrokerFailure(ModelBrokerCode.PROVIDER_REJECTED)
            provider.guardResponse(result)
            result
        }
    }

    fun verify() {
        val info = json(provider.usagePath())
        require(info.optJSONArray("model_remains") != null || info.has("available_amount"))
    }

    fun transcribe(audio: MmxInput, strictText: Boolean = false): String {
        val reply = json("/v1/speech_to_text", audio = audio)
        // Android JSONObject.getString coerces nulls and objects. Never dispatch those as speech.
        if (strictText) require(reply.opt("text") is String)
        val text = reply.getString("text").trim()
        if (strictText) { require(text.length <= 12000); return text }
        return text.also { require(it.isNotBlank()) }.take(12000)
    }

    fun generate(cmd: MmxCommand, voice: String, input: MmxInput?, dir: File): JSONObject {
        val result = JSONObject().put("command",cmd.command)
        when (cmd.command) {
            "vision describe" -> {
                require(input != null && input.extension in setOf("jpeg","png","webp","gif") && input.bytes.size in 1..10485760)
                val uri = "data:image/"+input.extension+";base64,"+Base64.getEncoder().encodeToString(input.bytes)
                val description = json("/v1/coding_plan/vlm",JSONObject().put("prompt",cmd.value).put("image_url",uri))
                    .getString("content").trim()
                require(description.isNotEmpty())
                result.put("text",description.take(12000)).put("untrusted",true)
            }
            "speech transcribe" -> result.put("text",transcribe(requireNotNull(input))).put("untrusted",true)
            "video generate" -> {
                val reply = json("/v1/video_generation",JSONObject().put("model","MiniMax-Hailuo-2.3").put("prompt",cmd.value))
                result.put("task_id",checkedId(reply.getString("task_id"))).put("status","submitted")
            }
            "image generate" -> {
                val reply = json("/v1/image_generation",JSONObject().put("model","image-01").put("n",1)
                    .put("response_format","base64").put("prompt",cmd.value))
                val bytes = Base64.getDecoder().decode(reply.getJSONObject("data").getJSONArray("image_base64").getString(0))
                val ext = when {
                    bytes.size > 8 && bytes[0] == 0x89.toByte() && String(bytes,1,3) == "PNG" -> "png"
                    bytes.size > 3 && bytes[0] == (-1).toByte() && bytes[1] == (-40).toByte() -> "jpg"
                    bytes.size > 12 && String(bytes,8,4) == "WEBP" -> "webp"
                    else -> error("invalid_image")
                }
                result.put("file",publish(dir,ext) { it.writeBytes(bytes) })
            }
            "speech synthesize" -> {
                require(voice.matches(Regex("[A-Za-z0-9_() -]{1,96}")))
                val reply = json("/v1/t2a_v2",JSONObject().put("model","speech-2.8-hd").put("text",cmd.value)
                    .put("stream",false).put("output_format","hex").put("voice_setting",JSONObject().put("voice_id",voice))
                    .put("audio_setting",JSONObject().put("format","mp3").put("sample_rate",32000).put("channel",1).put("bitrate",128000)))
                val hex = reply.getJSONObject("data").getString("audio")
                require(hex.length >= 6 && hex.length % 2 == 0)
                val bytes = ByteArray(hex.length/2) { i -> (hex[i*2].digitToInt(16)*16+hex[i*2+1].digitToInt(16)).toByte() }
                require(String(bytes,0,3) == "ID3" || bytes[0] == (-1).toByte() && bytes[1].toInt() and 224 == 224)
                result.put("file",publish(dir,"mp3") { it.writeBytes(bytes) })
            }
        }
        return result
    }

    fun video(task: String, dir: File): JSONObject {
        val status = json("/v1/query/video_generation?task_id="+checkedId(task))
        require(status.getString("task_id") == task)
        val state = status.getString("status")
        require(state in setOf("Queueing","Processing","Failed","Unknown","Success"))
        val result = JSONObject().put("task_id",task).put("status",state)
        if (state != "Success") return result
        val file = json("/v1/files/retrieve?file_id="+checkedId(status.getString("file_id")))
        val url = file.getJSONObject("file").getString("download_url")
        val host = PublicWeb.host(url)
        val request = Request.Builder().url(url).build()
        require(request.url.host == host)
        return result.put("file",publish(dir,"mp4") { tmp ->
            network.media(request).use { call ->
                attach(call)
                val response = call.execute()
                require(response.status == 200)
                tmp.outputStream().use { copyLimited(response.body,it,256*1024*1024) }
                tmp.inputStream().use { require(String(ByteArray(8).also { buf -> java.io.DataInputStream(it).readFully(buf) },4,4) == "ftyp") }
            }
        })
    }
    private fun checkedId(id: String) = id.also { require(it.matches(Regex("[A-Za-z0-9_-]{1,100}"))) }
    private fun publish(dir: File, ext: String, write: (File)->Unit): String {
        dir.mkdirs()
        val tmp = File.createTempFile("mmx",".part",dir)
        try {
            write(tmp)
            val file = File(dir,"mmx-"+UUID.randomUUID()+"."+ext)
            check(tmp.renameTo(file))
            return file.name
        } finally { tmp.delete() }
    }
    private fun copyLimited(input: java.io.InputStream, output: java.io.OutputStream, max: Int) {
        val buf = ByteArray(32768)
        var remaining = max
        while (true) {
            val n = input.read(buf)
            if (n < 0) return
            remaining -= n
            if (remaining < 0 || Thread.currentThread().isInterrupted) throw IOException()
            output.write(buf,0,n)
        }
    }
}
