// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot.duplex.engine

import io.github.ccch1mneyyy.dsh_app.bot.SkydivePolicy
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.DataInputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Synthetic local RFC 6455 peer; loopback only, no credentials or external network. */
private class LocalPeer : AutoCloseable {
    private val server = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).apply { soTimeout = 5000 }
    val url = "ws://127.0.0.1:${server.localPort}/"
    @Volatile private var socket: Socket? = null
    @Volatile private var output: OutputStream? = null
    val types = CopyOnWriteArrayList<String>()
    val closed = CountDownLatch(1)
    private val thread = Thread(::run, "v201-loopback").apply { isDaemon = true; start() }

    private fun run() {
        try {
            val peer = server.accept().apply { soTimeout = 4000; tcpNoDelay = true }
            socket = peer
            val input = DataInputStream(peer.getInputStream().buffered())
            val out = peer.getOutputStream()
            output = out
            val headers = buildString {
                while (!endsWith("\r\n\r\n")) append(input.readUnsignedByte().toChar())
            }
            check(headers.contains("Authorization: Bearer synthetic"))
            val key = headers.substringAfter("Sec-WebSocket-Key: ").substringBefore("\r\n")
            val accept = Base64.getEncoder().encodeToString(
                MessageDigest.getInstance("SHA-1")
                    .digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray())
            )
            out.write(
                ("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n" +
                    "Sec-WebSocket-Accept: $accept\r\n\r\n").toByteArray()
            )
            out.flush()
            while (true) {
                val b0 = input.readUnsignedByte()
                val b1 = input.readUnsignedByte()
                val op = b0 and 0x0f
                val masked = (b1 and 0x80) != 0
                var len = b1 and 0x7f
                if (len == 126) len = input.readUnsignedShort()
                else if (len == 127) len = input.readLong().toInt()
                val mask = if (masked) ByteArray(4).also(input::readFully) else null
                val data = ByteArray(len).also(input::readFully)
                if (mask != null) for (i in data.indices) {
                    data[i] = (data[i].toInt() xor mask[i % 4].toInt()).toByte()
                }
                when (op) {
                    1 -> {
                        val obj = JSONObject(String(data, Charsets.UTF_8))
                        val type = obj.getString("type")
                        types.add(type)
                        if (type == "session.init") sendText("""{"type":"session.created"}""")
                    }
                    8 -> break
                    9 -> sendFrame(10, data)
                    else -> {}
                }
            }
        } catch (_: Exception) {
            // Expected when the engine cancels/closes the loopback socket.
        } finally {
            runCatching { socket?.close() }
            runCatching { server.close() }
            closed.countDown()
        }
    }

    @Synchronized private fun sendFrame(op: Int, data: ByteArray) {
        val out = output ?: return
        out.write(0x80 or op)
        when {
            data.size < 126 -> out.write(data.size)
            data.size < 65536 -> {
                out.write(126)
                out.write((data.size shr 8) and 0xff)
                out.write(data.size and 0xff)
            }
            else -> error("frame too large")
        }
        out.write(data)
        out.flush()
    }

    private fun sendText(text: String) = sendFrame(1, text.toByteArray(Charsets.UTF_8))

    override fun close() {
        runCatching { socket?.close() }
        runCatching { server.close() }
        thread.join(1500)
    }
}

private class FrameMedia(
    private val page: SkydivePolicy.Page,
    private val claimed: CountDownLatch? = null,
) : Media {
    lateinit var feed: (ShortArray) -> Unit
    var captures = 0
    var releases = 0
    @Volatile var active = true
    override fun start(unit: (ShortArray) -> Unit, stop: (String) -> Unit) { feed = unit }
    override fun valid() = active
    override fun capture(profile: Profile): Frame {
        captures++
        val raw = Frame(byteArrayOf(1, 2, 3), 1, 1, page::enqueue) { true }
        return raw.scoped {
            claimed?.countDown()
            true
        }
    }
    override fun play(samples: FloatArray, rate: Int) {}
    override fun mute(value: Boolean) {}
    override fun close() { releases++; active = false }
}

private class RecordingEvents : Events {
    val states = CopyOnWriteArrayList<Stats>()
    override fun state(value: Stats) { states.add(value) }
    override fun tool(id: String, name: String, arguments: JSONObject) {}
    override fun subtitle(delta: String) {}
}

private fun setup() = Setup(
    JSONArray("""[{"kind":"text","text":"synthetic"}]"""),
    JSONArray(),
    false,
)

private fun waitFor(what: String, timeoutMs: Long = 3000, condition: () -> Boolean) {
    val end = System.currentTimeMillis() + timeoutMs
    while (System.currentTimeMillis() < end) {
        if (condition()) return
        Thread.sleep(5)
    }
    assertTrue("timed out waiting for $what", condition())
}

class V201FrameEngineTest {
    @Test
    fun revokeAfterValidationBeforeEnqueueDropsOldFrame() {
        val policy = SkydivePolicy {}
        assertTrue(policy.switch("demo.alpha", 10, true))
        val page = requireNotNull(policy.current)
        val claimed = CountDownLatch(1)
        val media = FrameMedia(page, claimed)
        val peer = LocalPeer()
        val engine = OmniEngine(setup(), "synthetic", media, RecordingEvents(), peer.url)
        try {
            engine.connect()
            waitFor("engine LIVE") { engine.stats().phase == Phase.LIVE }
            val sentBefore = engine.stats().sentJsonBytes
            val feeder = Thread({ media.feed(ShortArray(16000)) }, "v201-feed")
            synchronized(page) {
                feeder.start()
                assertTrue("frame must reach claim before revoke", claimed.await(3, TimeUnit.SECONDS))
                // The engine is now blocked entering Page.enqueue (or about to).
                // Retiring while holding the page monitor wins before any ws.send.
                page.retire()
            }
            waitFor("engine CLOSED") { engine.stats().phase == Phase.CLOSED }
            feeder.join(2000)
            assertFalse(feeder.isAlive)
            assertEquals("scope_lost", engine.stats().terminal)
            assertEquals(0L, engine.stats().units)
            assertEquals("no JSON bytes may be sent for the retired frame",
                sentBefore, engine.stats().sentJsonBytes)
            engine.close()
            assertTrue("loopback socket closes", peer.closed.await(2, TimeUnit.SECONDS))
            assertEquals(listOf("session.init"), peer.types.toList())
            assertEquals(1, media.captures)
        } finally {
            engine.close()
            peer.close()
        }
    }

    @Test
    fun freshFrameEnqueuesOnce() {
        val policy = SkydivePolicy {}
        assertTrue(policy.switch("demo.alpha", 10, true))
        val page = requireNotNull(policy.current)
        val media = FrameMedia(page)
        val peer = LocalPeer()
        val engine = OmniEngine(setup(), "synthetic", media, RecordingEvents(), peer.url)
        try {
            engine.connect()
            waitFor("engine LIVE") { engine.stats().phase == Phase.LIVE }
            media.feed(ShortArray(16000))
            waitFor("one unit enqueued") { engine.stats().units == 1L }
            waitFor("peer received input.append") { peer.types.size >= 2 }
            assertEquals(listOf("session.init", "input.append"), peer.types.toList())
            assertEquals(1L, engine.stats().units)
            assertEquals(0L, engine.stats().droppedFrames)
            assertEquals(Phase.LIVE, engine.stats().phase)
            engine.close()
            assertTrue(peer.closed.await(2, TimeUnit.SECONDS))
        } finally {
            engine.close()
            peer.close()
        }
    }
}
