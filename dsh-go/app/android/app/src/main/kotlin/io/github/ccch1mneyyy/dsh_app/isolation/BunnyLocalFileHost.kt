// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.isolation

import android.os.Binder
import android.os.IBinder
import android.os.Parcel
import android.os.Process
import java.io.Closeable
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.Semaphore
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Main-only Binder capability for one isolated runtime epoch. The guest may
 * inspect and read only opaque ids authorized for the current turn; every
 * transaction checks sender UID, session token, shape and size. Trusted Main
 * I/O runs under the cleared calling identity so SAF grants apply to this app.
 */
internal class BunnyLocalFileHost(
    private val ownerUid: Int,
    private val isolatedUid: Int,
    private val peer: IBinder,
    private val epoch: Long,
    private val pluginBinding: (() -> String)? = null,
) : Binder(), Closeable {
    val session = ByteArray(32).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }
    private val closed = AtomicBoolean(false)
    private val slots = Semaphore(4)
    private val death = IBinder.DeathRecipient { close() }
    init {
        attachInterface(null, BunnyLocalFileWire.DESCRIPTOR)
        peer.linkToDeath(death, 0)
    }

    override fun onTransact(code: Int, data: Parcel, reply: Parcel?, flags: Int): Boolean {
        if (code != BunnyLocalFileWire.INFO && code != BunnyLocalFileWire.READ && code != BunnyLocalFileWire.TASK &&
            code != BunnyLocalFileWire.PLUGIN_BINDING) return super.onTransact(code, data, reply, flags)
        val uid = getCallingUid()
        if (reply == null) return true
        var acquired = false
        var callingIdentity: Long? = null
        try {
            if (uid != isolatedUid || Process.myUid() != ownerUid ||
                !SqliteBackupWire.synchronous(flags, true) ||
                data.dataSize() > BunnyLocalFileWire.MAX_REQUEST || data.hasFileDescriptors()) {
                respondError(reply, "local_file_unavailable")
                return true
            }
            data.enforceInterface(BunnyLocalFileWire.DESCRIPTOR)
            val nonce = data.readString()
            if (nonce == null || nonce.length != 64 ||
                !MessageDigest.isEqual(session.toByteArray(Charsets.US_ASCII), nonce.toByteArray(Charsets.UTF_8))) {
                respondError(reply, "local_file_unavailable")
                return true
            }
            // Independent read-only operation on the authenticated Binder.
            // No file id, requested owner, or client parameters are accepted.
            if (code == BunnyLocalFileWire.PLUGIN_BINDING) {
                if (pluginBinding == null || closed.get() || data.dataAvail() != 0 || !slots.tryAcquire()) {
                    respondError(reply, "local_file_unavailable")
                    return true
                }
                acquired = true
                callingIdentity = clearCallingIdentity()
                val binding = pluginBinding.invoke()
                if (closed.get() || binding.length !in 3..321) respondError(reply, "local_file_unavailable")
                else {
                    reset(reply)
                    reply.writeString("ok")
                    reply.writeString(binding)
                }
                return true
            }
            val fileId = data.readString()
            val task = code == BunnyLocalFileWire.TASK
            val scope = if (task) data.readString().orEmpty() else ""
            val finish = if (task) data.readInt() else 0
            var offset = 0L
            var length = 0
            if (code == BunnyLocalFileWire.READ) {
                offset = data.readLong()
                length = data.readInt()
            }
            if ((task && (!BunnyLocalFileWire.validScope(scope) || finish !in 0..1)) ||
                !BunnyLocalFileWire.validId(fileId) || data.dataAvail() != 0 ||
                (code == BunnyLocalFileWire.READ && (offset < 0 || length !in 1..BunnyLocalFileWire.MAX_RANGE))) {
                respondError(reply, "invalid_request")
                return true
            }
            if (closed.get() || !slots.tryAcquire()) {
                respondError(reply, "local_file_unavailable")
                return true
            }
            acquired = true
            callingIdentity = clearCallingIdentity()
            if (task) {
                BunnyLocalFileRegistry.taskGrant(fileId!!, scope, epoch, finish == 1)
                reply.writeString("ok")
            } else if (code == BunnyLocalFileWire.INFO) {
                val info = BunnyLocalFileRegistry.info(fileId!!, epoch)
                if (closed.get()) respondError(reply, "local_file_unavailable")
                else respondInfo(reply, info.first, info.second)
            } else {
                val bytes = BunnyLocalFileRegistry.read(fileId!!, epoch, offset, length)
                if (closed.get()) respondError(reply, "local_file_unavailable")
                else respondBytes(reply, bytes)
            }
        } catch (error: BunnyLocalFileException) {
            respondError(reply, error.code)
        } catch (_: Exception) {
            respondError(reply, "local_file_unavailable")
        } finally {
            callingIdentity?.let { restoreCallingIdentity(it) }
            if (acquired) slots.release()
        }
        return true
    }

    override fun close() {
        if (!closed.compareAndSet(false, true)) return
        try { peer.unlinkToDeath(death, 0) } catch (_: Exception) { }
    }

    private fun reset(reply: Parcel) {
        reply.setDataPosition(0)
        reply.setDataSize(0)
    }

    private fun respondError(reply: Parcel, code: String) {
        reset(reply)
        reply.writeString(code)
    }

    private fun respondInfo(reply: Parcel, size: Long?, seekable: Boolean) {
        reset(reply)
        reply.writeString("ok")
        reply.writeInt(if (size == null) 0 else 1)
        reply.writeLong(size ?: 0L)
        reply.writeInt(if (seekable) 1 else 0)
    }

    private fun respondBytes(reply: Parcel, bytes: ByteArray) {
        reset(reply)
        reply.writeString("ok")
        reply.writeByteArray(bytes)
    }

    override fun toString() = "BunnyLocalFileHost(REDACTED)"
}
