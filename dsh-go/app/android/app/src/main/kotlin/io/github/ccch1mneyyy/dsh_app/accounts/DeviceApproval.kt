// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.accounts

import java.security.MessageDigest
import org.json.JSONObject

// Only the Flutter settings channel can issue a grant. The isolated runtime
// may consume it once. No credentials, coordinates or grants go to disk.
internal class DeviceApproval(private val now: () -> Long = System::currentTimeMillis) {
    private data class Grant(val action: String, val question: String, val version: String, val expires: Long)
    private val pending = mutableMapOf<String, Grant>()
    private val seen = mutableMapOf<String, Long>()

    @Synchronized fun approve(args: Map<*, *>) {
        val time = now()
        seen.entries.removeAll { it.value <= time }
        pending.entries.removeAll { it.value.expires <= time }
        val id = args["id"] as String
        val expires = (args["expires"] as Number).toLong()
        val version = args["version"] as String
        val question = args["question"] as String
        require(expires in (time + 1)..(time + 60000) && version.matches(Regex("[0-9a-f]{64}")))
        require(question.length in 1..512 && id.matches(Regex("perm_[a-zA-Z0-9-]{8,64}")))
        require(id !in seen && seen.size < 128)
        seen[id] = expires
        pending[id] = Grant(args["action"] as String, question, version, expires)
    }

    @Synchronized fun revoke(id: String) { pending.remove(id) }

    @Synchronized fun consume(q: JSONObject) {
        val grant = requireNotNull(pending.remove(q.getString("approval")))
        require(now() < grant.expires)
        val zone = q.getString("zone")
        val action: String
        val question: String
        val values = mutableListOf<String>()
        when (q.getString("op")) {
            "calendar" -> {
                action = "android_calendar_list"
                val start = q.getString("start")
                val end = q.getString("end")
                values.addAll(listOf(start, end))
                question = "允许读取本机可见日历，并将标题、起止时间和全天标记发送给当前模型？最多 25 条。\n$start 至 $end（不含结束日）\n本机日历 · $zone"
            }
            "clock" -> {
                action = "android_clock_read"
                question = "允许将本机时间、时区和下一次闹钟时间发送给当前模型？\n本机时钟 · $zone"
            }
            "alarm" -> {
                action = "android_alarm_set"
                val at = q.getString("at")
                val label = q.getString("label")
                values.addAll(listOf(at, label))
                question = "允许打开系统时钟设置一次闹钟？请在时钟里核对。\n" +
                    at.replace('T', ' ') + " · " + label.ifEmpty { "无标签" } + "\n本机时钟 · $zone"
            }
            "location" -> {
                action = "android_location_get"
                val mode = q.getString("mode")
                values.add(mode)
                val detail = when (mode) {
                    "area" -> "城市和区县（系统地理编码服务会接收取整后的坐标）"
                    "approximate" -> "大致经纬度"
                    "precise" -> "精确经纬度"
                    else -> error("invalid mode")
                }
                question = "允许在前台定位一次，将${detail}发送给当前模型？\n本机位置 · $zone"
            }
            else -> error("unsupported")
        }
        require(grant.action == action && grant.question == question)
        val fields = listOf(q.getString("owner"), q.getString("revision"), zone, q.getString("session"),
            q.getString("provider"), q.getString("model"), action) + values
        require(grant.version == version(fields))
    }

    companion object {
        fun version(fields: List<String>): String {
            require(fields.none { '\u0000' in it })
            return MessageDigest.getInstance("SHA-256").digest(fields.joinToString("\u0000").toByteArray())
                .joinToString("") { "%02x".format(it) }
        }
    }
}
