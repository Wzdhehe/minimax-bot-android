package fixture

import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.nio.charset.StandardCharsets
import java.util.concurrent.CopyOnWriteArrayList

class FakeServer : AutoCloseable {
    data class Request(val method: String, val path: String, val headers: Map<String, String>, val body: String)
    data class Response(
        val status: Int = 200,
        val body: String = "",
        val headers: Map<String, String> = emptyMap(),
        val abort: Boolean = false,
    )
    @Volatile var handler: (Request) -> Response = { Response(200, "{}") }
    val requests = CopyOnWriteArrayList<Request>()
    private val socket = ServerSocket(0, 64, InetAddress.getByName("127.0.0.1"))
    private val acceptThread = Thread({
        try {
            while (!socket.isClosed) {
                val client = try { socket.accept() } catch (_: Exception) { break }
                Thread({ serve(client) }, "fake-http").apply { isDaemon = true; start() }
            }
        } catch (_: Exception) {}
    }, "fake-http-accept").apply { isDaemon = true; start() }
    val port: Int get() = socket.localPort
    val baseUrl: String get() = "http://127.0.0.1:$port"

    private fun serve(client: Socket) {
        client.use { s ->
            try {
                val input = BufferedInputStream(s.getInputStream())
                val head = ByteArrayOutputStream()
                var state = 0
                while (state < 4) {
                    val b = input.read()
                    if (b < 0) return
                    head.write(b)
                    state = when {
                        (state == 0 || state == 2) && b == '\r'.code -> state + 1
                        (state == 1 || state == 3) && b == '\n'.code -> state + 1
                        else -> 0
                    }
                    if (head.size() > 65536) return
                }
                val lines = head.toString(StandardCharsets.ISO_8859_1.name()).split("\r\n")
                val first = lines[0].split(" ")
                if (first.size < 2) return
                val method = first[0]
                val path = first[1].substringBefore('?')
                val headers = LinkedHashMap<String, String>()
                for (line in lines.drop(1)) {
                    val i = line.indexOf(':')
                    if (i > 0) headers[line.substring(0, i).trim().lowercase()] = line.substring(i + 1).trim()
                }
                val length = headers["content-length"]?.toIntOrNull() ?: 0
                val bodyBytes = ByteArray(length)
                var read = 0
                while (read < length) {
                    val n = input.read(bodyBytes, read, length - read)
                    if (n < 0) break
                    read += n
                }
                val req = Request(method, path, headers, String(bodyBytes, 0, read, StandardCharsets.UTF_8))
                requests.add(req)
                val resp = try { handler(req) } catch (_: Exception) { Response(500, "{\"error\":\"fixture\"}") }
                if (resp.abort) { s.close(); return }
                val payload = resp.body.toByteArray(StandardCharsets.UTF_8)
                val out = StringBuilder()
                out.append("HTTP/1.1 ${resp.status} ${statusText(resp.status)}\r\n")
                val merged = LinkedHashMap<String, String>()
                merged["Content-Type"] = "application/json"
                merged.putAll(resp.headers)
                merged["Content-Length"] = payload.size.toString()
                merged["Connection"] = "close"
                for ((k, v) in merged) out.append("$k: $v\r\n")
                out.append("\r\n")
                val output = s.getOutputStream()
                output.write(out.toString().toByteArray(StandardCharsets.ISO_8859_1))
                output.write(payload)
                output.flush()
            } catch (_: Exception) {}
        }
    }
    private fun statusText(code: Int) = when (code) { 200 -> "OK"; 204 -> "No Content"; 302 -> "Found"; 500 -> "Internal Server Error"; 503 -> "Service Unavailable"; else -> "Status" }
    override fun close() { try { socket.close() } catch (_: Exception) {} }
}
