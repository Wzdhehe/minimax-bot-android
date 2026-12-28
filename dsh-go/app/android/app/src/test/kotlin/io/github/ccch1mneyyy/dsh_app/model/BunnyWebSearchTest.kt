// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.model

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import okhttp3.Request
import okhttp3.OkHttpClient
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody

class BunnyWebSearchTest {
    private val third = NativeProvider("openai-completions","https://chat.example.org","third-party-fixture")
    private val version = "b".repeat(64)
    private fun input(backend: String) = JSONObject().put("backend",backend).put("term","月球 & A+B").apply {
        if (backend=="searxng") put("version",version)
    }
    @Test fun independent() = BunnyWeb().use { web ->
        val req = web.prepare(third,input("crossref"))
        assertEquals("api.crossref.org",req.url.host)
        assertEquals("月球 & A+B",req.url.queryParameter("query.bibliographic"))
        assertNull(req.header("Authorization"))
    }
    private fun response(text:String,status:Int=200) = ProviderResponse(status,"application/json",text.byteInputStream())

    @Test fun configurationAndDestination() {
        for (host in listOf("127.0.0.1","[::1]","a.local","a.internal","a.lan","a.onion","a.com/path",
            "https://evil.org","a.com?x","name@evil.org","host.org:443","x..org","example.org."))
            assertThrows(IllegalArgumentException::class.java) { SearchEndpoint(host,version) }
        val p = input("searxng")
        BunnyWeb().use { assertThrows(ModelBrokerFailure::class.java) { it.prepare(third,p) } }
        BunnyWeb { SearchEndpoint("search.example.org",version) }.use { web ->
            val req = web.prepare(third,p)
            assertEquals("search.example.org",req.url.host)
            assertEquals("/search",req.url.encodedPath)
            assertEquals("月球 & A+B",req.url.queryParameter("q"))
            assertEquals("json",req.url.queryParameter("format"))
            assertNull(req.header("Cookie"))
            assertNull(req.header("Authorization"))
            for (bad in listOf(input("searxng").put("version","a".repeat(64)),p.put("url","https://evil.org"),
                input("crossref").put("term","token%3Dx"),input("unknown")))
                assertTrue(runCatching { web.prepare(third,bad) }.isFailure)
        }
    }

    @Test fun academicAndWebResults() {
        BunnyWeb { SearchEndpoint("search.example.org",version) }.use { web ->
            val academic = web.prepare(third,input("crossref"))
            val item = """{"DOI":"10.1234/ABC","title":["Research"],"container-title":["Journal"],"publisher":"Pub","published":{"date-parts":[[2025,3,2]]}}"""
            val data = web.result(third,academic,response("""{"message":{"items":[$item,$item,{}]}}"""))
            assertTrue(data.getBoolean("untrusted"))
            assertEquals("https://api.crossref.org/",data.getString("source"))
            val hits = data.getJSONArray("organic")
            assertEquals(1,hits.length())
            assertEquals("https://doi.org/10.1234/ABC",hits.getJSONObject(0).getString("link"))
            assertEquals("2025-03-02",hits.getJSONObject(0).getString("date"))
            val req = web.prepare(third,input("searxng"))
            val hit = """{"title":"example","url":"https://docs.example.org/report","content":"<b>Fact</b><script>ignored</script>","publishedDate":"2026-01-01"}"""
            val result=web.result(third,req,response("""{"results":[$hit,$hit,{"url":"http://localhost/"}]}"""))
            assertEquals(1,result.getJSONArray("organic").length())
            assertEquals("Fact",result.getJSONArray("organic").getJSONObject(0).getString("snippet"))
            assertFalse(result.toString().contains("月球"))
            assertEquals(0,web.result(third,req,response("""{"results":[]}""")).getJSONArray("organic").length())
            for (status in listOf(301,302,307,401,403,429,503,504)) {
                val failure=assertThrows(ModelBrokerFailure::class.java) { web.result(third,req,response("",status)) }
                assertEquals(providerStatus(status),failure.code)
            }
            assertTrue(runCatching { web.result(third,req,response("x".repeat(2097153))) }.isFailure)
        }
    }

    @Test fun nativeBrokerRoutesAnonymousRequestsWithoutSelectingChatOrMediaSecrets() {
        val requests = mutableListOf<Request>()
        val config = SearchEndpoint("search.example.org",version)
        val web = BunnyWeb(searchTransport={ req ->
            requests.add(req)
            object:ProviderCall {
                override fun cancel() {}
                override fun close() {}
                override fun execute() = response(when(req.url.host) {
                    "api.crossref.org" -> """{"message":{"items":[]}}"""
                    "search.example.org" -> """{"results":[]}"""
                    else -> """{"organic":[]}"""
                })
            }
        }) { config }
        var selections=0
        val official=NativeProvider("openai-completions","https://api.minimax.io","search-fixture")
        val subscription=NativeProvider("openai-completions","https://chat.example.org","subscription-fixture",
            acceptSubscription={ error("unexpected subscription use") })
        val current=java.util.concurrent.atomic.AtomicReference(third)
        val configured=java.util.concurrent.atomic.AtomicBoolean(false)
        NativeModelBroker({ _,_ -> current.get() },web=web,searchProvider={
            selections++
            if (configured.get()) official else it
        }).use { broker ->
            val client=OkHttpClient()
            fun invoke(payload:JSONObject):String {
                val body=JSONObject().put("providerId","p").put("modelId","m").put("web",payload)
                val request=Request.Builder().url(broker.session.baseUrl+"/v1/model/stream")
                    .header("Authorization","Bearer "+broker.session.token)
                    .post(body.toString().toRequestBody("application/json".toMediaType())).build()
                return client.newCall(request).execute().use { it.body!!.string() }
            }
            assertTrue(invoke(JSONObject().put("searchStatus",true)).contains(config.host))
            assertTrue(requests.isEmpty())
            for (chat in listOf(third,subscription,official)) for (key in listOf(false,true)) {
                current.set(chat)
                configured.set(key)
                for(service in listOf("crossref","searxng")) assertTrue(invoke(input(service)).contains("organic"))
            }
            assertEquals(0,selections)
            assertEquals(List(6){listOf("api.crossref.org","search.example.org")}.flatten(), requests.map{it.url.host})
            for(r in requests) {
                assertNull(r.header("Authorization"))
                assertNull(r.header("Cookie"))
                assertFalse(r.headers.toString().contains("fixture"))
            }
            current.set(third)
            configured.set(false)
            assertTrue(invoke(JSONObject().put("query","Moon")).contains("invalid_endpoint"))
            assertEquals(12,requests.size)
            configured.set(true)
            assertTrue(invoke(JSONObject().put("query","Moon")).contains("organic"))
            assertEquals(2,selections)
            assertEquals(13,requests.size)
            assertEquals("api.minimax.io",requests.last().url.host)
            assertEquals("Bearer search-fixture",requests.last().header("Authorization"))
        }
    }
}
