// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import android.content.Context
import io.github.ccch1mneyyy.dsh_app.accounts.AccountBroker
import io.github.ccch1mneyyy.dsh_app.model.*
import java.io.File

/** Shared only inside Main. The Flutter approval carries the visible question,
 * and optionally one picker result. Neither bytes nor provider secrets go to Node. */
internal object BunnyMmx {
    val gate = MmxGate()
    private val downloads = mutableSetOf<String>()
    private const val VOICE = "Chinese (Mandarin)_Warm_Bestie"
    private fun prefs(ctx: Context) = ctx.getSharedPreferences("bunny_mmx",Context.MODE_PRIVATE)
    private fun directory(ctx: Context) = File(ctx.noBackupFilesDir,"mmx")
    private fun selected(ctx: Context) = prefs(ctx).getString("provider",null)
    private fun voice(ctx: Context) = prefs(ctx).getString("voice",VOICE)!!
    private fun available(ctx: Context) = (BotProviderStore(ctx).catalog()["providers"] as List<*>)
        .filterIsInstance<Map<*,*>>().filter { row ->
            row["enabled"] == true && row["hasApiKey"] == true &&
                runCatching { NativeProvider("",row["baseUrl"] as String,"probe").mmxHost() }.isSuccess
        }
    private fun resolve(ctx: Context, id: String? = selected(ctx)): NativeProvider {
        if (id?.startsWith("mmx-")==true) {
            val (host,token)=AccountBroker.media(ctx,id)
            return NativeProvider("",host,token)
        }
        val row = available(ctx).first { it["providerId"] == id }
        val key = requireNotNull(BotProviderStore(ctx).readKeyForBroker(requireNotNull(id)))
        return NativeProvider("",row["baseUrl"] as String,key)
    }
    fun search(ctx: Context, fallback: NativeProvider) = if (selected(ctx) == null || selected(ctx)?.startsWith("mmx-")==true) fallback else resolve(ctx)
    private fun state(ctx: Context): Map<String,Any?> {
        val options = available(ctx).map { mapOf("id" to it["providerId"],"name" to it["name"],
            "host" to PublicWeb.host(it["baseUrl"] as String)) }
        val choices=options + listOfNotNull(AccountBroker.mediaId(ctx)?.let {
            mapOf("id" to it,"name" to "当前账号","host" to "MMX OAuth")
        })
        val files = directory(ctx).listFiles().orEmpty().filter { it.isFile && it.name.matches(
            Regex("mmx-[a-f0-9-]{36}[.](mp4|mp3|png|jpg|webp)")) }.sortedByDescending { it.lastModified() }
        val jobs = prefs(ctx).all.filterKeys { it.startsWith("task:") && it.substringAfter(':') == selected(ctx) }
        return mapOf("provider" to selected(ctx),"providers" to choices,"voice" to voice(ctx),
            "ready" to choices.any { it["id"] == selected(ctx) },
            "files" to files.map { mapOf("name" to it.name,"path" to it.absolutePath,"size" to it.length()) },
            "jobs" to jobs.values.filterIsInstance<Set<*>>().flatMap { it.toList() })
    }
    @Synchronized private fun job(ctx: Context,id: String,task: String,add: Boolean) {
        val key = "task:$id"
        val ids = prefs(ctx).getStringSet(key,emptySet())!!.toMutableSet()
        if (add) ids.add(task) else ids.remove(task)
        check(prefs(ctx).edit().putStringSet(key,ids).commit())
    }
    fun handle(ctx: Context,op: String,a: Map<*,*>): Any {
        check(ctx.packageName == "io.github.ccch1mneyyy.dsh_app.bunny.preview")
        val prefs = prefs(ctx)
        when (op) {
            "mmxState" -> return state(ctx)
            "mmxSave" -> {
                val id = a["provider"] as? String
                if (id != null) resolve(ctx,id)
                val voice = (a["voice"] as? String)?.trim().orEmpty().ifEmpty { VOICE }
                require(voice.matches(Regex("[A-Za-z0-9_() -]{1,96}")))
                gate.clear()
                check(prefs.edit().putString("provider",id).putString("voice",voice).commit())
                return state(ctx)
            }
            "mmxDelete" -> {
                val name = a["name"] as String
                require(name.matches(Regex("mmx-[a-f0-9-]{36}[.](mp4|mp3|png|jpg|webp)")))
                check(File(directory(ctx),name).delete())
                return state(ctx)
            }
        }
        val id = requireNotNull(selected(ctx))
        val provider = resolve(ctx,id)
        when (op) {
            "mmxVerify" -> BunnyWeb().use { MmxApi(provider,it).verify() }
            "mmxMic" -> return BunnyWeb().use { MmxApi(provider,it).transcribe(MmxInput("wav",a["bytes"] as ByteArray)) }
            "mmxApprove" -> {
                val input = (a["bytes"] as? ByteArray)?.let { MmxInput(a["extension"] as String,it) }
                val voice = voice(ctx)
                gate.approve(a["id"] as String,a["question"] as String) { command,attach ->
                    check(selected(ctx) == id)
                    if(id.startsWith("mmx-")) check(AccountBroker.mediaId(ctx)==id)
                    val output = BunnyWeb().use { MmxApi(provider,it,attach).generate(command,voice,input,directory(ctx)) }
                    if (output.has("task_id")) job(ctx,id,output.getString("task_id"),true)
                    output
                }
                android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({ gate.expire() },61000)
            }
            "mmxPoll" -> {
                val task = a["task"] as String
                require(prefs.getStringSet("task:$id",emptySet())!!.contains(task))
                check(synchronized(downloads) { downloads.add(task) })
                try {
                    val result = BunnyWeb().use { MmxApi(provider,it).video(task,directory(ctx)) }
                    val status = result.getString("status")
                    if (status == "Success" || status == "Failed") job(ctx,id,task,false)
                    return status
                } finally { synchronized(downloads) { downloads.remove(task) } }
            }
            else -> error("invalid_operation")
        }
        return true
    }
}
