// SPDX-License-Identifier: AGPL-3.0-only
package bunny.ubuntu

import io.github.ccch1mneyyy.dsh_app.model.BunnyWeb
import io.github.ccch1mneyyy.dsh_app.model.NativeModelBroker
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URI
import java.nio.charset.StandardCharsets.UTF_8

/** Optional JVM test route. No credentials leave the fixture. */
class Route(private val tasks: TaskBroker) : Host.Route {
    private val broker = NativeModelBroker(
        resolveProvider = { _, _ -> error("unexpected_provider_access") },
        web = BunnyWeb(),
        ubuntu = { q, cancelled -> tasks.command(q) { cancelled() } },
    )
    override fun send(body: JSONObject): JSONObject {
        val conn = URI(broker.session.baseUrl + "/v1/model/stream").toURL().openConnection() as HttpURLConnection
        conn.setRequestProperty("Authorization", "Bearer " + broker.session.token)
        conn.setRequestProperty("Content-Type", "application/json")
        conn.setRequestProperty("Connection", "close")
        conn.doOutput = true
        conn.readTimeout = 150000
        try {
            val bytes = JSONObject().put("providerId","p").put("modelId","m").put("web",body)
                .toString().toByteArray(UTF_8)
            conn.setFixedLengthStreamingMode(bytes.size)
            conn.outputStream.use { it.write(bytes) }
            check(conn.responseCode == 200)
            val lines = conn.inputStream.bufferedReader(UTF_8).use { it.readLines() }
            check(lines[2] == "data: [DONE]")
            return JSONObject(lines[0].removePrefix("data: ")).getJSONObject("web")
        } finally { conn.disconnect() }
    }
    override fun close() = broker.close()
}
