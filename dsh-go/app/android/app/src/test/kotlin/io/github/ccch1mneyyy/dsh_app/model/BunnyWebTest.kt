// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.model

import java.net.InetAddress
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.Protocol
import okhttp3.ResponseBody.Companion.toResponseBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.MediaType.Companion.toMediaType
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class BunnyWebTest {
    @Test fun cancellingLateMediaApprovalOnlyRevokesThatId() {
        val gate = MmxGate { 0L }
        val command = MmxCommand("image generate","sample")
        val first = "perm_12345678"
        val second = "perm_87654321"
        var count = 0
        for (id in listOf(first, second)) gate.approve(id,command.question) { _,_ -> count++; JSONObject() }
        fun consume(id: String) = gate.consume(JSONObject().put("mmx",command.command)
            .put("approval",id).put("value",command.value)) {}
        gate.revoke(first)
        assertTrue(runCatching { consume(first) }.isFailure)
        consume(second)
        assertTrue(runCatching { consume(second) }.isFailure)
        assertEquals(1,count)
    }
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

    @Test fun limitedSearchIsKeylessAndExplicit() = BunnyWeb().use { web ->
        val third = NativeProvider("openai-completions", "https://chat.example.org", key)
        val input = JSONObject().put("encyclopedia", "zh").put("term", "科学 &limit=99")
        val req = web.prepare(third, input)
        assertEquals("zh.wikipedia.org",req.url.host)
        assertEquals("10", req.url.queryParameter("limit"))
        assertEquals("科学 &limit=99", req.url.queryParameter("q"))
        assertNull(req.header("Authorization"))
        assertNull(req.header("Cookie"))
        val value = web.result(third,req,data("""{"pages":[{"key":"Moon","title":"Moon","excerpt":"<span>Moon</span>"}]}"""))
        assertEquals("https://zh.wikipedia.org/wiki/Moon",value.getJSONArray("organic").getJSONObject(0).getString("link"))
        assertFalse(value.toString().contains("limit=99"))
        assertTrue(runCatching { web.prepare(third,input.put("encyclopedia","other")) }.isFailure)
        val fetch = web.prepare(third,JSONObject().put("url","https://public.example.org"))
        assertEquals(0,fetch.headers.size)
        assertEquals(ModelBrokerCode.RATE_LIMIT, (runCatching { web.result(third,req,data("",status=429)) }.exceptionOrNull() as ModelBrokerFailure).code)
    }

    @Test fun relativeRedirectsMustStayPublicAndOnOrigin() {
        val from="https://example.org/a"
        assertEquals("https://example.org/b",PublicWeb.next(from,"/b",0))
        for (target in listOf("//other.example.org","http://example.org","https://localhost","/b?%2574oken=1","/b?code=1","#credentials")) {
            assertTrue(target,runCatching { PublicWeb.next(from,target,0) }.isFailure)
        }
        assertTrue(runCatching { PublicWeb.next(from,"/b",4) }.isFailure)
    }

    @Test fun anonymousRedirectChainIsBoundedAndReportsFinalSource() = BunnyWeb().use { web ->
        fun fetch() = web.prepare(provider,JSONObject().put("url","https://example.org/a"))
        fun reply(request:Request, next:String?):Response {
            assertEquals(0,request.headers.size)
            return Response.Builder().request(request).protocol(Protocol.HTTP_1_1)
                .code(if(next==null) 200 else 302).message("fixture")
                .apply { if(next!=null) header("Location",next) }
                .header("Set-Cookie","fixture=ignored").body("".toResponseBody()).build()
        }
        val page=fetch()
        var calls=0
        web.follow(page) { req -> reply(req,if(++calls==5) null else "/hop$calls") }.close()
        assertEquals(5,calls)
        assertEquals("https://example.org/hop4",web.result(provider,page,data("ok","text/plain")).getString("source"))
        for (redirect in listOf("/a","https://other.example.org/","/path?token=unsafe","/loop")) {
            calls=0
            assertThrows(IllegalArgumentException::class.java) {
                web.follow(fetch()) { req ->
                    calls++
                    reply(req,if(redirect=="/loop") "/loop$calls" else redirect)
                }
            }
            assertEquals(if(redirect=="/loop") 5 else 1,calls)
        }
    }

    @Test fun chatIdentityIsIndependentFromSearchEntitlement() = BunnyWeb().use { web ->
        for(host in listOf("agent.minimax.cn/mavis/api/v1/llm/v1","third.example.org",
                "api.minimax.cn","api.minimax.io","api.minimaxi.com")) {
            val chat=NativeProvider("openai-completions","https://$host",key)
            val search=runCatching { web.prepare(chat,JSONObject().put("query","public")) }
            assertEquals(host.startsWith("api."),search.isSuccess)
            val read=web.prepare(chat,JSONObject().put("url","https://example.org/doc"))
            assertEquals(0,read.headers.size)
            for(status in listOf(402,403,408,429,503)) {
                val failure=assertThrows(ModelBrokerFailure::class.java) { web.result(chat,read,data("",status=status)) }
                assertEquals(providerStatus(status),failure.code)
            }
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

    @Test fun mmxApprovalIsBoundToTheVisibleRequestAndUsedOnce() {
        var now = 0L
        val gate = MmxGate { now }
        val id = "perm_12345678"
        val command = MmxCommand("vision describe","read")
        var count = 0
        fun approve() = gate.approve(id,command.question) { _,_ -> count++; JSONObject() }
        fun consume(value: String) = gate.consume(JSONObject().put("mmx",command.command)
            .put("approval",id).put("value",value)) {}
        approve()
        assertTrue(runCatching { consume("changed") }.isFailure)
        approve()
        consume("read")
        assertTrue(runCatching { consume("read") }.isFailure)
        approve()
        now = 60000
        assertTrue(runCatching { consume("read") }.isFailure)
        assertEquals(1,count)
    }

    @Test fun mediaCommandsUseTrustedOriginAndAnonymousDownload() {
        val dir = java.nio.file.Files.createTempDirectory("mmx").toFile()
        val transport = MmxTransport { request ->
            val cdn = request.url.host == "cdn.example.org"
            if (cdn) assertNull(request.header("Authorization")) else {
                assertEquals("api.minimax.cn",request.url.host)
                assertEquals("Bearer $key",request.header("Authorization"))
            }
            object : ProviderCall {
                override fun cancel() {}
                override fun close() {}
                override fun execute() = when (request.url.encodedPath) {
                    "/v1/coding_plan/vlm" -> {
                        val buf = okio.Buffer()
                        request.body!!.writeTo(buf)
                        assertEquals("data:image/png;base64,AQID",JSONObject(buf.readUtf8()).getString("image_url"))
                        data("""{"content":"red tree"}""")
                    }
                    "/v1/speech_to_text" -> data("""{"text":"hello"}""")
                    "/v1/t2a_v2" -> data("""{"data":{"audio":"494433"}}""")
                    "/v1/image_generation" -> data("""{"data":{"image_base64":["iVBORw0KGgoAAA=="]}}""")
                    "/v1/video_generation" -> data("""{"task_id":"abc"}""")
                    "/v1/query/video_generation" -> data("""{"task_id":"abc","file_id":"xyz","status":"Success"}""")
                    "/v1/files/retrieve" -> data("""{"file":{"download_url":"https://cdn.example.org/movie"}}""")
                    "/movie" -> data("0000ftypfile","video/mp4")
                    else -> error("unexpected endpoint")
                }
            }
        }
        try {
            val api = MmxApi(provider,transport)
            fun run(name: String, ext: String? = null) = api.generate(MmxCommand(name,"test"),"voice",
                ext?.let { MmxInput(it,byteArrayOf(1,2,3)) },dir)
            assertEquals("red tree",run("vision describe","png").getString("text"))
            assertTrue(runCatching { run("vision describe","zip") }.isFailure)
            assertEquals("hello",run("speech transcribe","wav").getString("text"))
            assertTrue(run("image generate").getString("file").endsWith(".png"))
            assertTrue(run("speech synthesize").getString("file").endsWith(".mp3"))
            assertTrue(api.video(run("video generate").getString("task_id"),dir).getString("file").endsWith(".mp4"))
            assertEquals(3,dir.listFiles()!!.size)
        } finally { dir.deleteRecursively() }
    }
}
