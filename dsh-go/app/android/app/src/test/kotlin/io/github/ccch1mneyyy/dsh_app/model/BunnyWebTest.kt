// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.model

import java.net.InetAddress
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.MediaType.Companion.toMediaType
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class BunnyWebTest {
    private val key = "unit-only-not-a-real-secret"
    private val provider = NativeProvider("anthropic-messages","https://api.minimax.cn/anthropic/v1",key)
    private fun data(raw: String, type: String = "application/json", status: Int = 200) =
        ProviderResponse(status, type, raw.byteInputStream())

    @Test fun onlyGlobalDestinations() {
        for (ip in listOf("127.0.0.1","0.0.0.0","10.1.2.3","100.64.0.1","169.254.169.254",
            "172.16.0.1","192.168.0.1","198.18.0.1","224.0.0.1","::1","fc00::1","fe80::1",
            "2002:7f00:1::","2001:db8::","::ffff:127.0.0.1","64:ff9b::a00:1")) {
            assertFalse(ip, PublicWeb.allowed(InetAddress.getByName(ip)))
        }
        for (ip in listOf("8.8.8.8","2606:4700:4700::1111")) assertTrue(PublicWeb.allowed(InetAddress.getByName(ip)))
        for (url in listOf("http://public.org","https://localhost","https://foo.local","https://[::1]",
            "https://host.org:8443","https://user@example.org","https://127.0.0.1","file:///data")) {
            assertTrue(url,runCatching { PublicWeb.host(url) }.isFailure)
        }
    }

    @Test fun searchIsOriginBoundAndFetchIsAnonymous() = BunnyWeb().use { web ->
        val input = JSONObject().put("query","安卓")
        val search = web.prepare(provider,input)
        assertEquals("https://api.minimax.cn/v1/coding_plan/search",search.url.toString())
        assertEquals("Bearer $key",search.header("Authorization"))
        assertEquals("安卓",JSONObject(provider.search("安卓").body).getString("q"))
        assertTrue(runCatching { web.prepare(NativeProvider("anthropic-messages","https://api.minimax.io.example.org",key),input) }.isFailure)
        assertTrue(runCatching { web.prepare(provider,input.put("url","https://example.org")) }.isFailure)
        val result = web.result(provider,search,data("""{"organic":[{"link":"https://example.org","title":"A","extra":"discard"}]}"""))
        assertFalse(result.toString().contains("discard"))
        assertTrue(runCatching { web.result(provider,search,data("""{"organic":[{"link":"https://example.org","title":"$key"}]}""")) }.isFailure)
        val page = web.prepare(provider,JSONObject().put("url","https://example.org/page"))
        assertEquals(0,page.headers.size)
        assertEquals("GET",page.method)
        assertTrue(web.result(provider,page,data("a".repeat(40000),"text/plain")).getBoolean("truncated"))
        val html = "<script>" + "x".repeat(45000) + "</script><style>hidden</style><p>A &amp; B</p>"
        assertEquals("A & B",web.result(provider,page,data(html,"text/html")).getString("content"))
        for (bad in listOf(data("a".repeat(2097153),"text/plain"),data("x","application/octet-stream"),
            data("redirect","text/html",302),data(key,"text/html"))) {
            assertTrue(runCatching { web.result(provider,page,bad) }.isFailure)
        }
    }

    @Test fun defaultBrokerRejectsWebBeforeResolvingProvider() {
        var resolved = false
        NativeModelBroker({ _,_ -> resolved = true; provider }).use { broker ->
            val client = OkHttpClient()
            val body = """{"providerId":"p","modelId":"m","web":{"query":"test"}}"""
            val request = Request.Builder().url(broker.session.baseUrl+"/v1/model/stream")
                .header("Authorization","Bearer ${broker.session.token}")
                .post(body.toRequestBody("application/json".toMediaType())).build()
            client.newCall(request).execute().use { assertEquals(400,it.code) }
            assertFalse(resolved)
        }
    }
}
