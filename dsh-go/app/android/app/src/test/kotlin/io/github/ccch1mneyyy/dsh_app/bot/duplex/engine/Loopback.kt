// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot.duplex.engine

import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import java.util.Base64
import java.util.zip.Inflater

/** Local RFC 6455 peer. Count the masked frames, not JSON or an estimated gzip size. */
internal class Loopback : AutoCloseable {
    private val server = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).apply { soTimeout = 5000 }
    val url = "ws://127.0.0.1:" + server.localPort + "/"
    private lateinit var peer: Socket
    private lateinit var input: DataInputStream
    var bytes = 0
    var compressed = false

    fun accept(deflate: Boolean) {
        peer = server.accept().apply { soTimeout = 5000; tcpNoDelay = true }
        input = DataInputStream(peer.getInputStream().buffered())
        val headers = buildString {
            while (!endsWith("\r\n\r\n")) append(input.readUnsignedByte().toChar())
        }
        check("Authorization: Bearer synthetic\r\n" in headers)
        check("Sec-WebSocket-Extensions: permessage-deflate\r\n" in headers)
        val key = headers.substringAfter("Sec-WebSocket-Key: ").substringBefore("\r\n")
        val hash = MessageDigest.getInstance("SHA-1").digest(
            (key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray())
        val ext = if (deflate) "Sec-WebSocket-Extensions: permessage-deflate; " +
            "client_no_context_takeover; server_no_context_takeover\r\n" else ""
        peer.getOutputStream().write(("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\n" +
            "Upgrade: websocket\r\nSec-WebSocket-Accept: " +
            Base64.getEncoder().encodeToString(hash) + "\r\n" + ext + "\r\n").toByteArray())
    }

    fun event(text: String) {
        val data = text.toByteArray()
        check(data.size < 65536)
        val header = if (data.size < 126) byteArrayOf(-127, data.size.toByte())
            else byteArrayOf(-127, 126, (data.size shr 8).toByte(), data.size.toByte())
        peer.getOutputStream().write(header + data)
    }

    fun read(): JSONObject {
        bytes = 0
        val out = ByteArrayOutputStream()
        do {
            val op = input.readUnsignedByte()
            if (bytes == 0) compressed = (op and 64) != 0
            val length = input.readUnsignedByte()
            check(length >= 128)
            val n = when (val value = length and 127) {
                127 -> { bytes += 8; input.readLong().toInt() }
                126 -> { bytes += 2; input.readUnsignedShort() }
                else -> value
            }
            check(n in 0..1000000)
            bytes += n + 6
            val key = ByteArray(4).also(input::readFully)
            val data = ByteArray(n).also(input::readFully)
            for (i in data.indices) data[i] = (data[i].toInt() xor key[i % 4].toInt()).toByte()
            if ((op and 15) == 9) {
                check(n <= 125 && out.size() == 0)
                peer.getOutputStream().write(byteArrayOf(-118, n.toByte()) + data)
                return read()
            }
            out.write(data)
        } while ((op and 128) == 0)
        if (!compressed) return JSONObject(out.toString("UTF-8"))
        val inflater = Inflater(true)
        try {
            inflater.setInput(out.toByteArray() + byteArrayOf(0,0,-1,-1))
            val data = ByteArray(1000000)
            val n = inflater.inflate(data)
            check(inflater.needsInput())
            return JSONObject(String(data, 0, n, Charsets.UTF_8))
        } finally { inflater.end() }
    }

    override fun close() {
        if (::peer.isInitialized) peer.close()
        server.close()
    }
}
