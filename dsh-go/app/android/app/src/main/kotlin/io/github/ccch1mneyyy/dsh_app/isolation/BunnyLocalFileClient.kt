// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.isolation

import android.os.IBinder
import android.os.Parcel

internal object BunnyLocalFileWire {
    const val DESCRIPTOR = "io.github.ccch1mneyyy.dsh_app.BunnyLocalFile.v1"
    const val INFO = IBinder.FIRST_CALL_TRANSACTION
    const val READ = IBinder.FIRST_CALL_TRANSACTION + 1
    const val PLUGIN_BINDING = IBinder.FIRST_CALL_TRANSACTION + 3
    const val TASK = IBinder.FIRST_CALL_TRANSACTION + 2
    fun validScope(value: String): Boolean = value.matches(Regex("[A-Za-z0-9_-]{1,128}:[A-Za-z0-9_-]{1,64}"))
    const val MAX_RANGE = 64 * 1024
    const val MAX_REQUEST = 8 * 1024
    const val MAX_REPLY = 140 * 1024
    private val ID = Regex("^lf_[A-Za-z0-9_-]{8,120}$")
    private val ERRORS = setOf("local_file_unavailable", "local_file_revoked", "not_seekable",
        "size_unknown", "source_changed", "local_budget_exceeded", "insufficient_space", "invalid_request")
    fun validId(value: String?): Boolean = value != null && ID.matches(value)
    fun knownError(value: String?): String = if (value != null && value in ERRORS) value else "local_file_unavailable"
}

/** Worker-process client for the Main-owned SAF reference capability. Only an
 * opaque file id and bounded ranges cross this Binder; never a URI or path. */
internal class BunnyLocalFileClient(private val host: IBinder, private val session: String) {
    private fun transact(code: Int, fileId: String?, body: Parcel.() -> Unit): Parcel {
        if (code != BunnyLocalFileWire.PLUGIN_BINDING && !BunnyLocalFileWire.validId(fileId)) throw BunnyLocalFileException("local_file_unavailable")
        if (!session.matches(Regex("[0-9a-f]{64}"))) throw BunnyLocalFileException("local_file_unavailable")
        val data = Parcel.obtain()
        val reply = Parcel.obtain()
        try {
            data.writeInterfaceToken(BunnyLocalFileWire.DESCRIPTOR)
            data.writeString(session)
            if (fileId != null) data.writeString(fileId)
            data.body()
            if (!host.transact(code, data, reply, 0) || reply.dataSize() > BunnyLocalFileWire.MAX_REPLY) {
                throw BunnyLocalFileException("local_file_unavailable")
            }
            val status = try { reply.readString() } catch (_: Exception) { null }
            if (status != "ok") throw BunnyLocalFileException(BunnyLocalFileWire.knownError(status))
            return reply
        } catch (error: BunnyLocalFileException) {
            reply.recycle()
            throw error
        } catch (_: Exception) {
            reply.recycle()
            throw BunnyLocalFileException("local_file_unavailable")
        } finally {
            data.recycle()
        }
    }

    fun pluginBinding(): String {
        val reply = transact(BunnyLocalFileWire.PLUGIN_BINDING, null) {}
        try {
            val value = reply.readString().orEmpty()
            require(reply.dataAvail() == 0 && value.length in 3..321)
            return value
        } finally { reply.recycle() }
    }

    fun taskGrant(fileId: String, scope: String, finish: Boolean) {
        if (!BunnyLocalFileWire.validScope(scope)) throw BunnyLocalFileException("invalid_request")
        val reply = transact(BunnyLocalFileWire.TASK, fileId) {
            writeString(scope)
            writeInt(if (finish) 1 else 0)
        }
        try {
            if (reply.dataAvail() != 0) throw BunnyLocalFileException("invalid_request")
        } finally { reply.recycle() }
    }

    fun info(fileId: String): String {
        val reply = transact(BunnyLocalFileWire.INFO, fileId) { }
        try {
            val known = reply.readInt()
            val rawSize = reply.readLong()
            val seekable = reply.readInt()
            if (reply.dataAvail() != 0 || known !in 0..1 || seekable !in 0..1) throw BunnyLocalFileException("local_file_unavailable")
            val size = if (known == 1) rawSize else null
            if (size != null && size < 0) throw BunnyLocalFileException("local_file_unavailable")
            return "{\"size\":" + (size?.toString() ?: "null") + ",\"seekable\":" + (seekable == 1) + "}"
        } catch (error: BunnyLocalFileException) {
            throw error
        } catch (_: Exception) {
            throw BunnyLocalFileException("local_file_unavailable")
        } finally {
            reply.recycle()
        }
    }

    fun read(fileId: String, offset: Long, length: Int): ByteArray {
        if (offset < 0 || length !in 1..BunnyLocalFileWire.MAX_RANGE) throw BunnyLocalFileException("invalid_request")
        val reply = transact(BunnyLocalFileWire.READ, fileId) {
            writeLong(offset)
            writeInt(length)
        }
        try {
            val bytes = reply.createByteArray() ?: throw BunnyLocalFileException("local_file_unavailable")
            if (reply.dataAvail() != 0 || bytes.size > length) throw BunnyLocalFileException("local_file_unavailable")
            return bytes
        } catch (error: BunnyLocalFileException) {
            throw error
        } catch (_: Exception) {
            throw BunnyLocalFileException("local_file_unavailable")
        } finally {
            reply.recycle()
        }
    }

    override fun toString() = "BunnyLocalFileClient(REDACTED)"
}
