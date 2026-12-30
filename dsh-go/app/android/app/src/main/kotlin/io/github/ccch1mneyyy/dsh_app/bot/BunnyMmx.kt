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
    internal fun selected(ctx: Context): String? {
        val settings=prefs(ctx)
        return credentialSource(settings.getBoolean("disabled",false),settings.getString("provider",null),
            settings.contains("voice")) { AccountBroker.mediaId(ctx) }
    }
    internal fun credentialSource(disabled:Boolean,saved:String?,legacyVoice:Boolean,account:()->String?):String? {
        if(disabled) return null
        if(saved!=null && !saved.startsWith("mmx-")) return saved
        if(saved==null && legacyVoice) return null
        return account()
    }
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
    internal fun voiceProvider(ctx: Context, expected: String): NativeProvider {
        check(selected(ctx) == expected)
        return resolve(ctx, expected).also { check(selected(ctx) == expected) }
    }
    fun search(ctx: Context, fallback: NativeProvider) = if (selected(ctx) == null || selected(ctx)?.startsWith("mmx-")==true) fallback else resolve(ctx)
    private fun state(ctx: Context, compact:Boolean=false): Map<String,Any?> {
        val options = available(ctx).map { mapOf("id" to it["providerId"],"name" to it["name"],
            "host" to PublicWeb.host(it["baseUrl"] as String)) }
        val choices=options + listOfNotNull(AccountBroker.mediaId(ctx)?.let {
            mapOf("id" to it,"name" to "当前账号","host" to "MMX OAuth")
        })
        val current=selected(ctx)
        if(compact) return mapOf("ready" to choices.any { it["id"] == current },"provider" to current)
        val files = directory(ctx).listFiles().orEmpty().filter { it.isFile && it.name.matches(
            Regex("mmx-[a-f0-9-]{36}[.](mp4|mp3|png|jpg|webp)")) }.sortedByDescending { it.lastModified() }
        val jobs = prefs(ctx).all.filterKeys { it.startsWith("task:") && it.substringAfter(':') == current }
        val mode=credentialSource(prefs(ctx).getBoolean("disabled",false),prefs(ctx).getString("provider",null),
            prefs(ctx).contains("voice")) { "mmx-current" }
        return mapOf("followAccount" to (mode=="mmx-current"),"provider" to current,"providers" to choices,"voice" to voice(ctx),
            "ready" to choices.any { it["id"] == current },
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
            "mmxRevoke" -> { gate.revoke(a["id"] as String); return true }
            "mmxState" -> return state(ctx,a["compact"]==true)
            "mmxSave" -> {
                val id = a["provider"] as? String
                if (id != null && id!="mmx-current") resolve(ctx,id)
                val voice = (a["voice"] as? String)?.trim().orEmpty().ifEmpty { VOICE }
                require(voice.matches(Regex("[A-Za-z0-9_() -]{1,96}")))
                gate.clear()
                check(prefs.edit().putString("provider",id).putBoolean("disabled",id==null).putString("voice",voice).commit())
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
        if(op=="mmxPoll" || op=="mmxVerify" || op=="mmxApprove") require(a["provider"]==id)
        val provider = resolve(ctx,id)
        check(selected(ctx)==id)
        when (op) {
            "mmxVerify" -> BunnyWeb().use { MmxApi(provider,it).verify(); check(selected(ctx)==id) }
            "mmxMic" -> return BunnyWeb().use { MmxApi(provider,it).transcribe(MmxInput("wav",a["bytes"] as ByteArray)).also { check(selected(ctx)==id) } }
            "mmxApprove" -> {
                val input = (a["bytes"] as? ByteArray)?.let { MmxInput(a["extension"] as String,it) }
                val voice = voice(ctx)
                gate.approve(a["id"] as String,a["question"] as String) { command,attach ->
                    check(selected(ctx) == id)
                    if(id.startsWith("mmx-")) check(AccountBroker.mediaId(ctx)==id)
                    val output = BunnyWeb().use { MmxApi(provider,it,attach).generate(command,voice,input,directory(ctx)) }
                    if (output.has("task_id")) job(ctx,id,output.getString("task_id"),true)
                    check(selected(ctx)==id)
                    output
                }
                android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({ gate.expire() },61000)
            }
            "mmxPoll" -> {
                val task = a["task"] as String
                require(prefs.getStringSet("task:$id",emptySet())!!.contains(task))
                check(synchronized(downloads) { downloads.add("$id:$task") })
                try {
                    val result = BunnyWeb().use { MmxApi(provider,it).video(task,directory(ctx)) }
                    val status = result.getString("status")
                    if (status == "Success" || status == "Failed") job(ctx,id,task,false)
                    check(selected(ctx)==id)
                    return status
                } finally { synchronized(downloads) { downloads.remove("$id:$task") } }
            }
            else -> error("invalid_operation")
        }
        return true
    }
}
