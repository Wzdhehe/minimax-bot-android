// SPDX-License-Identifier: AGPL-3.0-only
// Minimal compile stub for DuplexState.kt (DuplexStore is not exercised by the
// DuplexControls/DuplexCaption harness; no Android runtime or real org.json).
package org.json

class JSONObject {
    private val values = LinkedHashMap<String, Any?>()
    constructor()
    constructor(source: String) { values["source"] = source }
    fun optString(key: String, fallback: String = ""): String = values[key] as? String ?: fallback
    fun optBoolean(key: String, fallback: Boolean = false): Boolean = values[key] as? Boolean ?: fallback
    fun put(key: String, value: Any?): JSONObject { values[key] = value; return this }
    fun getString(key: String): String = values[key] as? String ?: error("missing")
    fun length(): Int = values.size
    override fun toString(): String = values.toString()
}
