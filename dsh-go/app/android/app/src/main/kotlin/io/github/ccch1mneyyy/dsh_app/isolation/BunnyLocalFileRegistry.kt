// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.isolation

import android.content.res.AssetFileDescriptor
import android.os.ParcelFileDescriptor
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import java.io.Closeable
import java.io.InputStream
import java.security.SecureRandom
import java.util.concurrent.atomic.AtomicBoolean

internal class BunnyLocalFileException(val code: String) : Exception(code)

/**
 * Main-process registry for SAF-backed local file references. Only opaque ids,
 * names and metadata leave Main; URIs, paths and descriptors stay here. Access
 * is scoped to one runtime epoch and to the file ids authorized for the current
 * turn. Removing, ending a turn or runtime retirement closes open handles.
 */
internal object BunnyLocalFileRegistry {
    private const val MAX_ENTRIES = 8

    private class Entry(
        val epoch: Long,
        val afd: AssetFileDescriptor?,
        val pfd: ParcelFileDescriptor?,
        val startOffset: Long,
        val seekable: Boolean,
        val stream: InputStream?,
        val initialSize: Long?,
        val declaredLength: Long?,
        val name: String?,
        val mime: String?,
        val mediaKind: String?,
    ) : Closeable {
        private val lock = Any()
        private val closed = AtomicBoolean(false)
        private var sequentialOffset = 0L

        fun currentInfo(): Pair<Long?, Boolean> {
            synchronized(lock) {
                if (closed.get()) throw BunnyLocalFileException("local_file_unavailable")
                if (!seekable) return initialSize to false
                val fd = pfd?.fileDescriptor ?: throw BunnyLocalFileException("local_file_unavailable")
                return try {
                    val end = Os.lseek(fd, 0, OsConstants.SEEK_END)
                    try { Os.lseek(fd, startOffset, OsConstants.SEEK_SET) } catch (_: Exception) { }
                    val physical = try {
                        BunnyLocalFileBounds.physicalLength(end, startOffset)
                    } catch (_: IllegalArgumentException) {
                        throw BunnyLocalFileException("local_file_unavailable")
                    }
                    val size = try {
                        BunnyLocalFileBounds.effectiveSize(declaredLength, physical, initialSize)
                    } catch (_: IllegalArgumentException) {
                        throw BunnyLocalFileException("local_file_unavailable")
                    }
                    size to true
                } catch (error: BunnyLocalFileException) {
                    throw error
                } catch (_: SecurityException) {
                    throw BunnyLocalFileException("local_file_revoked")
                } catch (_: ErrnoException) {
                    throw BunnyLocalFileException("local_file_unavailable")
                } catch (_: Exception) {
                    throw BunnyLocalFileException("local_file_unavailable")
                }
            }
        }

        fun read(offset: Long, length: Int): ByteArray {
            synchronized(lock) {
                if (closed.get()) throw BunnyLocalFileException("local_file_unavailable")
                if (length !in 1..BunnyLocalFileWire.MAX_RANGE) throw BunnyLocalFileException("invalid_request")
                if (offset < 0) throw BunnyLocalFileException("invalid_request")
                val readable = try {
                    BunnyLocalFileBounds.readableCount(offset, length, declaredLength)
                } catch (_: IllegalArgumentException) {
                    throw BunnyLocalFileException("invalid_request")
                }
                if (!seekable) {
                    if (offset != sequentialOffset) throw BunnyLocalFileException("not_seekable")
                    if (readable == 0) return ByteArray(0)
                    val input = stream ?: throw BunnyLocalFileException("local_file_unavailable")
                    val buffer = ByteArray(readable)
                    return try {
                        val count = input.read(buffer, 0, readable)
                        if (count <= 0) ByteArray(0) else {
                            sequentialOffset += count
                            buffer.copyOf(count)
                        }
                    } catch (_: SecurityException) {
                        throw BunnyLocalFileException("local_file_revoked")
                    } catch (_: Exception) {
                        throw BunnyLocalFileException("local_file_unavailable")
                    }
                }
                val absolute = try {
                    BunnyLocalFileBounds.absoluteOffset(startOffset, offset)
                } catch (_: IllegalArgumentException) {
                    throw BunnyLocalFileException("invalid_request")
                }
                if (readable == 0) return ByteArray(0)
                val fd = pfd?.fileDescriptor ?: throw BunnyLocalFileException("local_file_unavailable")
                val buffer = ByteArray(readable)
                return try {
                    val count = Os.pread(fd, buffer, 0, readable, absolute)
                    if (count < 0) throw BunnyLocalFileException("local_file_unavailable")
                    buffer.copyOf(minOf(count, readable))
                } catch (error: BunnyLocalFileException) {
                    throw error
                } catch (error: ErrnoException) {
                    throw BunnyLocalFileException(
                        if (error.errno == OsConstants.ENOSPC) "insufficient_space" else "local_file_unavailable")
                } catch (_: SecurityException) {
                    throw BunnyLocalFileException("local_file_revoked")
                } catch (_: Exception) {
                    throw BunnyLocalFileException("local_file_unavailable")
                }
            }
        }

        override fun close() {
            synchronized(lock) {
                if (!closed.compareAndSet(false, true)) return
                try { stream?.close() } catch (_: Exception) { }
                try { afd?.close() } catch (_: Exception) { }
                try { pfd?.close() } catch (_: Exception) { }
            }
        }
    }

    private val lock = Any()
    private val entries = LinkedHashMap<String, Entry>()
    private val activeTurn = LinkedHashSet<String>()
    // A queued file is reserved but unreadable until its exact input starts.
    private data class Reservation(val scope: String, var active: Boolean = false)
    private val tasks = mutableMapOf<String, Reservation>()
    private val random = SecureRandom()
    private var epoch = 0L

    val currentEpoch: Long get() = synchronized(lock) { epoch }

    fun newId(): String {
        val bytes = ByteArray(16)
        random.nextBytes(bytes)
        return "lf_" + bytes.joinToString("") { (it.toInt() and 0xff).toString(16).padStart(2, '0') }
    }

    /** Starts a new isolated runtime; no grant or open handle survives it. */
    fun beginRuntime(): Long {
        val retired: List<Entry>
        val next: Long
        synchronized(lock) {
            retired = entries.values.toList()
            entries.clear()
            tasks.clear()
            activeTurn.clear()
            epoch += 1
            next = epoch
        }
        retired.forEach { it.close() }
        return next
    }

    /** Retires one runtime epoch and closes every handle it could have used. */
    fun endRuntime(epoch: Long) {
        val retired: List<Entry>
        synchronized(lock) {
            if (this.epoch != epoch) return
            retired = entries.values.toList()
            entries.clear()
            tasks.clear()
            activeTurn.clear()
            this.epoch += 1
        }
        retired.forEach { it.close() }
    }

    fun add(afd: AssetFileDescriptor?, pfd: ParcelFileDescriptor?, startOffset: Long, seekable: Boolean,
            stream: InputStream?, size: Long?, declaredLength: Long?, name: String? = null,
            mime: String? = null, mediaKind: String? = null): String {
        val id = newId()
        val retired = ArrayList<Entry>()
        synchronized(lock) {
            if (epoch == 0L) throw BunnyLocalFileException("local_file_unavailable")
            while (entries.size >= MAX_ENTRIES) {
                val oldest = entries.keys.firstOrNull { it !in activeTurn && it !in tasks }
                    ?: throw BunnyLocalFileException("local_budget_exceeded")
                activeTurn.remove(oldest)
                entries.remove(oldest)?.let { retired.add(it) }
            }
            entries[id] = Entry(epoch, afd, pfd, startOffset, seekable, stream, size, declaredLength, name, mime, mediaKind)
        }
        retired.forEach { it.close() }
        return id
    }

    /** Replaces the authorized turn subset after validating every id in this epoch. */
    fun authorize(ids: List<String>) {
        val unique = ids.distinct()
        if (unique.size != ids.size || ids.any { !BunnyLocalFileWire.validId(it) }) {
            throw BunnyLocalFileException("local_file_unavailable")
        }
        synchronized(lock) {
            if (epoch == 0L) throw BunnyLocalFileException("local_file_unavailable")
            for (id in unique) {
                val entry = entries[id] ?: throw BunnyLocalFileException("local_file_unavailable")
                if (entry.epoch != epoch || id in tasks) throw BunnyLocalFileException("local_file_unavailable")
            }
            activeTurn.clear()
            activeTurn.addAll(unique)
        }
    }

    fun reserveTask(id: String, scope: String) = synchronized(lock) {
        val entry = entries[id]
        if (entry == null || entry.epoch != epoch || id in activeTurn ||
            !BunnyLocalFileWire.validScope(scope) || entry.mediaKind != "file") {
            throw BunnyLocalFileException("local_file_unavailable")
        }
        val existing = tasks[id]
        if (existing != null && existing.scope != scope) throw BunnyLocalFileException("local_file_revoked")
        if (existing == null) tasks[id] = Reservation(scope)
    }

    fun taskGrant(id: String, scope: String, hostEpoch: Long, finish: Boolean) {
        val retired = synchronized(lock) {
            val reservation = tasks[id]
            if (epoch != hostEpoch || reservation == null || reservation.scope != scope)
                throw BunnyLocalFileException("local_file_revoked")
            if (finish) {
                tasks.remove(id)
                entries.remove(id)
            } else {
                reservation.active = true
                null
            }
        }
        retired?.close()
    }

    fun revokeTurn() {
        synchronized(lock) { activeTurn.clear() }
    }

    fun endTurn() {
        val retired = ArrayList<Entry>()
        synchronized(lock) {
            val ids = activeTurn.toList()
            activeTurn.clear()
            for (id in ids) entries.remove(id)?.let { retired.add(it) }
        }
        retired.forEach { it.close() }
    }

    fun release(id: String?) {
        if (id == null) return
        val retired: Entry?
        synchronized(lock) {
            tasks.remove(id)
            activeTurn.remove(id)
            retired = entries.remove(id)
        }
        retired?.close()
    }

    fun releaseAll() {
        val retired: List<Entry>
        synchronized(lock) {
            activeTurn.clear()
            retired = entries.values.toList()
            entries.clear()
            tasks.clear()
        }
        retired.forEach { it.close() }
    }

    private fun authorization(id: String, hostEpoch: Long): Pair<String, Entry?> {
        if (!BunnyLocalFileWire.validId(id)) return "local_file_unavailable" to null
        synchronized(lock) {
            if (hostEpoch != epoch) return "local_file_unavailable" to null
            val entry = entries[id] ?: return "local_file_unavailable" to null
            if (entry.epoch != epoch) return "local_file_unavailable" to null
            if (!activeTurn.contains(id) && tasks[id]?.active != true) return "local_file_revoked" to entry
            return "ok" to entry
        }
    }

    fun info(id: String, hostEpoch: Long): Pair<Long?, Boolean> {
        val (status, entry) = authorization(id, hostEpoch)
        if (status != "ok" || entry == null) throw BunnyLocalFileException(status)
        return entry.currentInfo()
    }

    fun read(id: String, hostEpoch: Long, offset: Long, length: Int): ByteArray {
        if (!BunnyLocalFileWire.validId(id)) throw BunnyLocalFileException("local_file_unavailable")
        if (offset < 0 || length !in 1..BunnyLocalFileWire.MAX_RANGE) throw BunnyLocalFileException("invalid_request")
        val (status, entry) = authorization(id, hostEpoch)
        if (status != "ok" || entry == null) throw BunnyLocalFileException(status)
        return entry.read(offset, length)
    }

    /**
     * Model-only bounded read for one authorized turn. Verifies the current
     * runtime epoch, active-turn grant, registered kind/mime, seekability and
     * byte length before returning content. Re-checks the grant per chunk so a
     * concurrent revoke/end-turn stops the read.
     */
    fun readMedia(id: String, expectedKind: String, expectedMime: String, maxBytes: Int): ByteArray {
        if (maxBytes <= 0 || !BunnyLocalFileWire.validId(id)) throw BunnyLocalFileException("invalid_request")
        val epoch = currentEpoch
        if (epoch == 0L) throw BunnyLocalFileException("local_file_unavailable")
        val first = authorization(id, epoch)
        val entry = first.second ?: throw BunnyLocalFileException(if (first.first == "ok") "local_file_unavailable" else first.first)
        if (first.first != "ok") throw BunnyLocalFileException(first.first)
        if (entry.mediaKind != expectedKind || entry.mime != expectedMime) throw BunnyLocalFileException("invalid_request")
        val info = entry.currentInfo()
        if (!info.second) throw BunnyLocalFileException("not_seekable")
        val size = info.first ?: throw BunnyLocalFileException("size_unknown")
        if (size <= 0 || size > maxBytes) throw BunnyLocalFileException("file_too_large")
        val total = size.toInt()
        val out = ByteArray(total)
        var offset = 0
        while (offset < total) {
            val check = authorization(id, epoch)
            if (check.first != "ok" || check.second !== entry) {
                throw BunnyLocalFileException(if (check.first == "ok") "local_file_unavailable" else check.first)
            }
            val chunk = entry.read(offset.toLong(), minOf(BunnyLocalFileWire.MAX_RANGE, total - offset))
            if (chunk.isEmpty()) throw BunnyLocalFileException("local_file_unavailable")
            System.arraycopy(chunk, 0, out, offset, chunk.size)
            offset += chunk.size
        }
        return out
    }
}
