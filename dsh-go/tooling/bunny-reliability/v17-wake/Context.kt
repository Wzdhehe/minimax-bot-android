// SPDX-License-Identifier: AGPL-3.0-only
package android.content
class Context {
    companion object { const val MODE_PRIVATE = 0 }
    val resources = this
    val configuration = this
    val locales = listOf(java.util.Locale.US)
    private val prefs = mutableMapOf<String,Set<String>>()
    fun getSharedPreferences(name:String, mode:Int) = this
    fun getStringSet(name:String, fallback:Set<String>) = prefs[name] ?: fallback
    fun edit() = this
    fun putStringSet(name:String, value:Set<String>) = apply { prefs[name]=value }
    fun apply() {}
}
