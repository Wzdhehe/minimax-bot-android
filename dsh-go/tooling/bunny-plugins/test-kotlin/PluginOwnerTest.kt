// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.accounts

import org.json.JSONObject

// Synthetic profile state only. No Android vault or network.
fun main() {
    val rows = JSONObject()
    for (name in listOf("A","B")) rows.put(name, JSONObject().put("name",name)
        .put("login",JSONObject().put("refresh","synthetic")))
    val vault = object : Vault {
        var current: JSONObject? = JSONObject().put("active","A").put("rows",rows)
        override fun read() = current
        override fun write(record: JSONObject?) { current = record }
    }
    fun open() = Profiles(vault, { _,_ -> JSONObject() }, { error("unexpected") })
    fun ticket(p: Profiles): String {
        val (owner, epoch) = p.pluginBinding().split('|')
        val input = """["session-v12","$owner","$epoch"]"""
        return java.security.MessageDigest.getInstance("SHA-256").digest(input.toByteArray())
            .joinToString("") { "%02x".format(it) }
    }
    val p = open()
    val initial = ticket(p)
    check(p.pluginBinding().startsWith("profile-A|"))
    check(p.pluginDownloadEpoch(initial) == p.version())
    fun change(id: String) { p.action("switch",mapOf("epoch" to p.version(), "id" to id)) }
    change("B")
    check(p.pluginBinding().startsWith("profile-B|"))
    check(runCatching { p.pluginDownloadEpoch(initial) }.exceptionOrNull() is AccountError)
    change("A")
    check(ticket(p) != initial)
    check(runCatching { p.pluginDownloadEpoch(initial) }.exceptionOrNull() is AccountError)
    val next = open()
    check(next.pluginBinding().startsWith("profile-A|") && ticket(next) != ticket(p))
    repeat(2) { next.action("logout",mapOf("epoch" to next.version())) }
    check(next.pluginBinding().startsWith("local|"))
    check(runCatching { next.pluginDownloadEpoch(null) }.exceptionOrNull() is AccountError)
    println("PASS: plugin owner, ABA, download guard, restart, logout")
}
