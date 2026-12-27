// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.diagnostics

import android.app.usage.StorageStatsManager
import android.content.Context
import android.os.Process
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import android.os.ParcelFileDescriptor
import android.system.Os
import android.system.OsConstants
import org.json.JSONObject
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.Paths
import java.util.concurrent.atomic.AtomicBoolean

internal data class StorageStat(val device: Long, val inode: Long, val type: Char,
                                val size: Long, val blocks: Long)

internal interface StorageTree {
    fun stat(path: Path): StorageStat
    fun children(path: Path, expected: StorageStat, visit: (Path) -> Boolean)
}

private object AndroidStorageTree : StorageTree {
    override fun stat(path: Path): StorageStat {
        val s = Os.lstat(path.toString())
        val type = when {
            OsConstants.S_ISDIR(s.st_mode) -> 'd'
            OsConstants.S_ISREG(s.st_mode) -> 'f'
            OsConstants.S_ISLNK(s.st_mode) -> 'l'
            else -> '?'
        }
        return StorageStat(s.st_dev,s.st_ino,type,s.st_size,s.st_blocks)
    }

    override fun children(path: Path, expected: StorageStat, visit: (Path) -> Boolean) {
        // Pin each parent while visiting children. The only descriptor alias
        // is kernel-owned; no app entry is ever resolved as a symbolic link.
        val fd = Os.open(path.toString(), OsConstants.O_RDONLY or OsConstants.O_NONBLOCK or
            OsConstants.O_NOFOLLOW or OsConstants.O_CLOEXEC, 0)
        try {
            val held = Os.fstat(fd)
            check(OsConstants.S_ISDIR(held.st_mode) && held.st_dev == expected.device && held.st_ino == expected.inode)
            ParcelFileDescriptor.dup(fd).use { pin ->
                Files.newDirectoryStream(Paths.get("/proc/self/fd/${pin.fd}")).use { entries ->
                    for (child in entries) if (!visit(child)) break
                }
            }
        } finally { Os.close(fd) }
    }
}

private class Usage {
    var files = 0
    var directories = 0
    var logical = 0L
    var allocated = 0L
    var largest = 0L
    fun add(s: StorageStat) {
        if (s.type == 'd') directories++ else { files++; logical += s.size }
        // POSIX st_blocks is in 512-byte units, independent of filesystem block size.
        allocated += s.blocks * 512L
        if (s.type == 'f') largest = maxOf(largest, s.blocks * 512L)
    }
    fun result() = mapOf("files" to files, "directories" to directories,
        "logicalBytes" to logical, "allocatedBytes" to allocated, "largestFileAllocatedBytes" to largest)
}

internal class StorageAudit(private val tree: StorageTree, private val assets: Map<String,String> = emptyMap(),
                            private val limit: Int = 12000, private val budgetMs: Long = 1200,
                            private val clock: () -> Long = { System.nanoTime() / 1_000_000 }) {
    private fun category(path: String): String {
        val name = path.removeSuffix("/").substringAfterLast('/')
        return when {
            path.startsWith("app_webview/") || path.startsWith("app_webview_") -> "webView"
            path.startsWith("cache/") -> "cache"
            path.startsWith("code_cache/") -> "codeCache"
            path.startsWith("no_backup/ubuntu-v2/cache/") -> when {
                name.startsWith("unpack-") && name.endsWith(".part") -> "ubuntuStaging"
                else -> assets[name] ?: "ubuntuOtherCache"
            }
            path.startsWith("no_backup/ubuntu-v2/jobs/") -> "ubuntuJobs"
            path.startsWith("no_backup/ubuntu-v2/transfer/") -> "ubuntuTransfer"
            path.startsWith("no_backup/ubuntu-v2/") -> "ubuntuOther"
            path.startsWith("no_backup/v2/sqlite/backups/") -> "backups"
            path.startsWith("no_backup/bunny/data/") || path.startsWith("no_backup/v2/sqlite/") ||
                path.startsWith("databases/") -> when {
                    name.endsWith("-wal") -> "wal"
                    name.endsWith("-shm") || name.endsWith("-journal") -> "sqliteAux"
                    else -> "databases"
                }
            path.startsWith("no_backup/files/") || path.startsWith("files/workspace/") ||
                path.startsWith("app_flutter/BunnyDeliverables/") -> "workspace"
            path.startsWith("no_backup/bot-state/") -> "botState"
            path.startsWith("no_backup/mmx/") -> "mmx"
            path.startsWith("files/runtime/rootfs/") && "/node_modules/" in path -> "legacyModules"
            path.startsWith("files/runtime/logs/") -> "logs"
            path.startsWith("files/runtime/staging/") || path.startsWith("files/runtime.reset/") ||
                path.startsWith("files/runtime-keep/") -> "legacyStaging"
            path.startsWith("files/runtime/") -> "legacyRuntime"
            path.startsWith("shared_prefs/") -> "preferences"
            path.startsWith("app_flutter/") || path.startsWith("files/flutter_assets/") -> "flutter"
            path.startsWith("no_backup/") -> "otherPrivate"
            else -> "other"
        }
    }

    fun scan(root: Path): Map<String,Any> {
        val start = clock()
        val seen = HashSet<Pair<Long,Long>>()
        val groups = mutableMapOf<String,Usage>()
        val total = Usage()
        var visited = 0
        var skipped = 0
        var duplicates = 0
        var errors = 0
        var truncated = false
        var device: Long? = null
        fun walk(path: Path, relative: String, depth: Int): Boolean {
            if (visited >= limit || clock() - start >= budgetMs || Thread.currentThread().isInterrupted) {
                truncated = true
                return false
            }
            visited++
            try {
                val s = tree.stat(path)
                if (device == null) device = s.device
                if (s.type !in "df" || s.device != device) { skipped++; return true }
                if (!seen.add(s.device to s.inode)) { duplicates++; return true }
                total.add(s)
                groups.getOrPut(category(relative)) { Usage() }.add(s)
                if (s.type == 'd') {
                    if (depth >= 24) { truncated = true; return true }
                    tree.children(path,s) { child -> walk(child, relative + child.fileName +
                        "/",depth+1) }
                }
            } catch (_: Exception) { errors++ }
            return !truncated
        }
        walk(root,"",0)
        return mapOf("complete" to (!truncated && errors == 0), "visited" to visited,
            "elapsedMs" to (clock()-start), "errors" to errors, "skipped" to skipped,
            "duplicates" to duplicates, "total" to total.result(),
            "groups" to groups.mapValues { it.value.result() })
    }
}

// Same-UID query only, no usage-access permission. Some OEM implementations
// block on the storage service. Bound the wait and never stack such queries.
private val querying = AtomicBoolean()
private fun uidStats(context: Context): FutureTask<Map<String,Long>>? {
    if (!querying.compareAndSet(false,true)) return null
    val query = FutureTask {
        try {
            val manager = context.getSystemService(StorageStatsManager::class.java)!!
            val stats = manager.queryStatsForUid(context.applicationInfo.storageUuid,Process.myUid())
            mapOf("appBytes" to stats.appBytes, "dataBytesIncludingCache" to stats.dataBytes,
                "cacheBytes" to stats.cacheBytes)
        } finally { querying.set(false) }
    }
    try { Thread(query,"bunny-storage-uid").start() }
    catch (_: Exception) { querying.set(false); return null }
    return query
}

private val measuring = AtomicBoolean()
internal fun bunnyStorage(context: Context): Map<String,Any> {
    if (!measuring.compareAndSet(false,true)) return mapOf("complete" to false)
    return try {
        val platform = uidStats(context)
        // Only read the tiny signed catalog. Never instantiate Ubuntu or WebView.
        val catalog = runCatching {
            val bytes = ByteArray(131072)
            val count = context.assets.open("ubuntu/boot.json").use { input ->
                var n = 0
                while (n < bytes.size) {
                    val r = input.read(bytes,n,bytes.size-n)
                    if (r <= 0) break
                    n += r
                }
                n
            }
            val files = JSONObject(String(bytes,0,count,Charsets.UTF_8)).getJSONObject("files")
            mapOf(files.getJSONObject("Image").getString("sha256") to "ubuntuKernel",
                files.getJSONObject("root.zst").getString("sha256") to "ubuntuRoot")
        }.getOrDefault(emptyMap())
        val info = context.applicationInfo
        val report = StorageAudit(AndroidStorageTree,catalog).scan(Paths.get(info.dataDir))
        val result = report.toMutableMap()
        runCatching { AndroidStorageTree.stat(Paths.get(info.sourceDir)) }.getOrNull()?.let {
            if (it.type == 'f') result["baseApkBytes"] = it.size
        }
        runCatching { platform?.get(350,TimeUnit.MILLISECONDS) }.getOrNull()?.let {
            result["androidUid"] = it
        }
        result
    } catch (_: Exception) { mapOf("complete" to false) }
    finally { measuring.set(false) }
}
