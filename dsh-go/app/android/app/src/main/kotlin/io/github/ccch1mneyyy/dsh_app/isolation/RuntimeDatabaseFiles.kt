// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.isolation

import android.content.Context
import android.os.ParcelFileDescriptor
import android.os.Process
import android.system.Os
import android.system.OsConstants
import java.io.Closeable
import java.io.File
import java.io.IOException

internal enum class RuntimeDataCode(val wire: String) {
    OWNER_ONLY("runtime_data_owner_only"), WORKER_REQUIRED("runtime_data_worker_required"),
    UNAVAILABLE("runtime_data_unavailable"), CLOSED("runtime_data_closed"),
    INVALID("runtime_data_invalid"),
    DENIED("runtime_data_denied"),
    NOT_FOUND("runtime_data_not_found"), TOO_LARGE("runtime_data_too_large"), BUSY("runtime_data_busy"),
}

internal class RuntimeDataFailure(val code: RuntimeDataCode) : IOException(code.wire) {
    override fun toString() = "RuntimeDataFailure(${code.wire})"
}

/** Trusted Main file ownership, not a complete runtime lease or revocation API.
 * Only fixed primary and optional Bunny families can be opened. No
 * caller pathname, directory FD, credential or shell surface is exposed.
 * The launcher must stop the isolated execution unit before retiring ownership;
 * closing these copies alone cannot revoke a descriptor already transferred.
 */
internal class RuntimeDatabaseFiles private constructor(
    internal val physicalFiles: List<File>,
    private val descriptors: List<ParcelFileDescriptor>,
) : Closeable {
    private var closed = false

    /** Product launcher lease on the primary file's open-file-description.
     * Binder/VFS duplicates keep it held across Main death until the old guest
     * and any backup worker actually retire. No directory grant is required.
     * Never explicitly unlock while a transferred duplicate could survive. */
    @Synchronized fun acquireExecutionLease() {
        if (closed) throw RuntimeDataFailure(RuntimeDataCode.CLOSED)
        // Same order in all processes. Caller closes the entire owner on failure.
        for (index in descriptors.indices step 4) when (NativeRuntimePublication.tryDatabaseLease(descriptors[index].fd)) {
            0 -> Unit
            OsConstants.EAGAIN -> throw RuntimeDataFailure(RuntimeDataCode.BUSY)
            else -> throw RuntimeDataFailure(RuntimeDataCode.UNAVAILABLE)
        }
    }

    /** Caller owns these duplicates. No physical path or directory is returned. */
    // The snapshot worker must never see the Bunny family.
    @Synchronized fun duplicateForTransfer() = duplicate(4)

    @Synchronized fun duplicateForStartup() = duplicate(descriptors.size)

    private fun duplicate(count: Int): List<ParcelFileDescriptor> {
        if (closed) throw RuntimeDataFailure(RuntimeDataCode.CLOSED)
        val result = mutableListOf<ParcelFileDescriptor>()
        var transferred = false
        try {
            descriptors.take(count).forEach { result.add(ParcelFileDescriptor.dup(it.fileDescriptor)) }
            val duplicates = result.toList()
            transferred = true
            return duplicates
        } catch (_: Exception) {
            throw RuntimeDataFailure(RuntimeDataCode.UNAVAILABLE)
        } finally {
            if (!transferred) result.forEach { try { it.close() } catch (_: Exception) { } }
        }
    }

    @Synchronized override fun close() {
        if (closed) return
        closed = true
        var failed = false
        descriptors.forEach { try { it.close() } catch (_: Exception) { failed = true } }
        // Never delete, truncate or rename persistent files during close.
        if (failed) throw RuntimeDataFailure(RuntimeDataCode.UNAVAILABLE)
    }

    override fun toString() = "RuntimeDatabaseFiles(REDACTED)"

    companion object {
        private val suffixes = listOf("", "-wal", "-shm", "-journal")
        private const val PRIVATE_FILE = 384 // 0600

        fun open(context: Context, layout: RuntimeDatabaseLayout = RuntimeDatabaseLayout.PRIMARY): RuntimeDatabaseFiles {
            RuntimePrivateDirectory.requireOwnerWorker(context)
            val descriptors = mutableListOf<ParcelFileDescriptor>()
            var transferred = false
            try {
                val inodes = mutableSetOf<Pair<Long, Long>>()
                fun family(segments: List<String>, name: String) = RuntimePrivateDirectory.open(context, segments).use { directory ->
                    val paths = suffixes.map { File(directory.file, name + it) }
                    for (file in paths) {
                        val fd = Os.open(file.path, OsConstants.O_RDWR or OsConstants.O_CREAT or OsConstants.O_CLOEXEC or
                            OsConstants.O_NOFOLLOW or OsConstants.O_NONBLOCK, PRIVATE_FILE)
                        try {
                            val info = Os.fstat(fd)
                            if ((info.st_mode and OsConstants.S_IFMT) != OsConstants.S_IFREG || info.st_uid != Process.myUid() ||
                                info.st_nlink != 1L || (info.st_mode and 4095) != PRIVATE_FILE || !inodes.add(info.st_dev to info.st_ino)) {
                                throw RuntimeDataFailure(RuntimeDataCode.UNAVAILABLE)
                            }
                            Os.fsync(fd)
                            descriptors.add(ParcelFileDescriptor.dup(fd))
                        } finally { Os.close(fd) }
                    }
                    directory.sync()
                    paths
                }
                val files = family(listOf("v2", "sqlite"), "runtime-state.sqlite").toMutableList()
                if (layout == RuntimeDatabaseLayout.BUNNY) files.addAll(family(listOf("bunny", "data"), "bunny.sqlite"))
                val result = RuntimeDatabaseFiles(files, descriptors.toList())
                transferred = true
                return result
            } catch (_: Exception) {
                // Never propagate platform paths, causes or contents to logs.
                throw RuntimeDataFailure(RuntimeDataCode.UNAVAILABLE)
            } finally {
                if (!transferred) descriptors.forEach { try { it.close() } catch (_: Exception) { } }
            }
        }

    }
}
