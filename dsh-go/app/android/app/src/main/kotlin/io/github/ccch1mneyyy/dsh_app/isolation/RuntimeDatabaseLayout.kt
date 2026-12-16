// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.isolation

/** Selected by the signed APK, never by a guest request or a directory name. */
internal enum class RuntimeDatabaseLayout(val id: String) {
    PRIMARY("primary"), BUNNY("primary+bunny");

    val keys: List<String> get() = if (this == PRIMARY) primary else primary + secondary
    fun accepts(fields: Set<String>) = fields == base + keys

    companion object {
        private val primary = listOf("db", "wal", "shm", "journal")
        private val secondary = primary.map { "bunny_$it" }
        private val base = setOf("session", "descriptor", "model_host", "model_session", "file_host",
            "file_session", "snapshot_host", "snapshot_session", "local_host", "local_session")
        val allKeys = primary + secondary
        fun fromManifest(value: Any?): RuntimeDatabaseLayout = when (value) {
            null, PRIMARY.id -> PRIMARY // Existing signed manifests predate this field.
            BUNNY.id -> BUNNY
            else -> throw IllegalArgumentException("bot_assets_invalid")
        }
    }
}
