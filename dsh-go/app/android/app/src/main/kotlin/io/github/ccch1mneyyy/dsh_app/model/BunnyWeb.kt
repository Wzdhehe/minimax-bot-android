// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.model

import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.net.InetAddress
import java.net.Proxy
import java.net.URI
import java.net.URLDecoder
import java.net.UnknownHostException
import java.util.concurrent.TimeUnit
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Response
import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject

/** Only DNS names over HTTPS. Validate the addresses OkHttp actually connects
 * to, including all answers on every new connection. No proxy or automatic redirects. */
internal object PublicWeb {
    fun host(url: String): String {
        val uri = URI(url)
        val host = uri.host?.lowercase() ?: error("invalid_url")
        require(uri.scheme == "https" && uri.port in listOf(-1, 443) &&
            uri.rawUserInfo == null && uri.rawFragment == null && url.length <= 2048 &&
            host.matches(Regex("[a-z0-9.-]+[.][a-z]{2,63}")) &&
            listOf(".local", ".internal", ".localhost", ".home.arpa", ".onion").none { host.endsWith(it) })
        return host
    }

    private val secret = Regex("""(?i)[\p{Cc}\p{Cf}\\]|(?:authorization|password|passwd|api[-_ ]?key|token|secret|cookie|验证码|密码)\s*[:=：]|[?&](?:key|code|signature|session|auth)=|bearer\s+\S+|\bsk-[a-z0-9_-]{12,}""")

    fun publicText(raw: String) {
        var decoded = raw
        repeat(3) {
            require(!secret.containsMatchIn(decoded))
            if (!Regex("%[0-9a-fA-F]{2}").containsMatchIn(decoded)) return
            decoded = URLDecoder.decode(decoded, "UTF-8")
        }
        error("invalid_encoding")
    }

    fun next(from: String, location: String, hops: Int): String {
        require(hops in 0..3 && location.isNotBlank() && location.length <= 2048)
        publicText(location)
        val target = from.toHttpUrl().resolve(location) ?: error("invalid_redirect")
        val url = target.toString()
        require(host(url) == host(from) && target.host == host(from))
        publicText(url)
        return url
    }

    fun allowed(address: InetAddress): Boolean {
        val b = address.address.map { it.toInt() and 255 }
        if (b.size == 16) {
            // Global unicast only. Exclude special-use, documentation and transition ranges.
            return b[0] in 32..63 && !(b[0] == 32 && (b[1] == 2 ||
                b[1] == 1 && (b[2] < 2 || b[2] == 13 && b[3] == 184))) &&
                !(b[0] == 63 && b[1] == 255 && b[2] < 16)
        }
        val (a, s, t) = b
        return a in 1..223 && a != 10 && a != 127 && !(a == 100 && s in 64..127) &&
            !(a == 169 && s == 254) && !(a == 172 && s in 16..31) &&
            !(a == 192 && (s == 168 || s == 0 && t in listOf(0,2) || s == 88 && t == 99)) &&
            !(a == 198 && (s in 18..19 || s == 51 && t == 100)) && !(a == 203 && s == 0 && t == 113)
    }
}

internal fun interface MmxTransport { fun media(request: Request): ProviderCall }
internal fun publicWebClient() = OkHttpClient.Builder()
        .proxy(Proxy.NO_PROXY).followRedirects(false).followSslRedirects(false)
        .retryOnConnectionFailure(false).callTimeout(30, TimeUnit.SECONDS)
        .dns(object : Dns {
            override fun lookup(hostname: String): List<InetAddress> {
                val addresses = Dns.SYSTEM.lookup(hostname)
                if (addresses.isEmpty() || !addresses.all(PublicWeb::allowed)) throw UnknownHostException()
                return addresses
            }
        }).build()

internal class SearchEndpoint(val host: String, val version: String) {
    init {
        require(host.length <= 253 && version.matches(Regex("[a-f0-9]{64}")))
        require(host.split('.').all { it.matches(Regex("[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")) })
        require(PublicWeb.host("https://$host/")==host && "https://$host/".toHttpUrl().host==host)
        require(host.substringAfterLast('.') !in setOf("arpa","lan","home","test","invalid","example"))
    }
}

internal class BunnyWeb(private val searchTransport: ((Request) -> ProviderCall)? = null, private val endpoint: () -> SearchEndpoint? = { null }) : Closeable, MmxTransport {
    private class Search(val backend: String, val version: String?)
    fun searchStatus(): JSONObject {
        val config = endpoint()
        return JSONObject().put("untrusted",true).put("host",config?.host).put("version",config?.version)
    }
    private class Trail(var source: String)
    private class Encyclopedia(val language: String)
    private val client = publicWebClient()
    // OkHttp can otherwise resubmit a 503 with Retry-After: 0.
    // Isolate hosts and avoid automatic 421 replay on coalesced HTTP/2 connections.
    private val searchClient = client.newBuilder().protocols(listOf(okhttp3.Protocol.HTTP_1_1)).addNetworkInterceptor { chain ->
        val request = chain.request()
        val search = request.tag(Search::class.java)
        if (search?.version != null && endpoint()?.version != search.version)
            throw java.io.IOException("search_config_changed")
        val reply = chain.proceed(request)
        if (reply.code==503) reply.newBuilder().removeHeader("Retry-After").build() else reply
    }.build()
    // Only anonymous GETs carry a trail. One OkHttp call shares its deadline
    // and cancellation across all hops. Never forward authenticated headers.
    private val fetchClient = client.newBuilder().addInterceptor { chain ->
        follow(chain.request(), chain::proceed)
    }.build()

    internal fun follow(initial: Request, proceed: (Request) -> Response): Response {
        var request = initial
        require(request.method == "GET" && request.headers.size == 0)
        val trail = requireNotNull(request.tag(Trail::class.java))
        val visited = mutableSetOf(request.url.toString())
        var response = proceed(request)
        while (response.code in setOf(301, 302, 303, 307, 308)) {
            val location = response.use { requireNotNull(it.header("Location")) }
            val next = PublicWeb.next(request.url.toString(), location, visited.size - 1)
            require(visited.add(next))
            request = Request.Builder().url(next).get().build()
            trail.source = next
            response = proceed(request)
        }
        return response
    }

    fun prepare(provider: NativeProvider, web: JSONObject): Request {
        val keys = web.keys().asSequence().toSet()
        val builder = Request.Builder()
        if (web.has("backend")) {
            val backend = web.get("backend") as String
            val term = web.get("term") as String
            require(term.isNotBlank() && term.length<=450)
            PublicWeb.publicText(term)
            val version: String?
            val url = when (backend) {
                "crossref" -> {
                    require(keys==setOf("backend","term"))
                    version = null
                    "https://api.crossref.org/works".toHttpUrl().newBuilder()
                        .addQueryParameter("query.bibliographic",term)
                        .addQueryParameter("rows","10")
                        .addQueryParameter("select","DOI,title,container-title,publisher,published")
                }
                "searxng" -> {
                    require(keys==setOf("backend","term","version"))
                    val config = endpoint() ?: throw ModelBrokerFailure(ModelBrokerCode.INVALID_ENDPOINT)
                    version = web.get("version") as String
                    if (version!=config.version) throw ModelBrokerFailure(ModelBrokerCode.INVALID_ENDPOINT)
                    "https://${config.host}/search".toHttpUrl().newBuilder()
                        .addQueryParameter("q",term).addQueryParameter("categories","general")
                        .addQueryParameter("format","json")
                }
                else -> error("invalid_search")
            }
            builder.url(url.build()).header("Accept","application/json")
                .header("User-Agent","BunnyAndroid/1.0 (https://github.com/Wzdhehe/minimax-bot-android)")
                .tag(Search::class.java, Search(backend,version))
        } else if (keys == setOf("encyclopedia", "term")) {
            val lang = web.get("encyclopedia") as String
            val term = web.get("term") as String
            require(lang in setOf("zh", "en") && term.isNotBlank() && term.length <= 450)
            PublicWeb.publicText(term)
            val url = "https://$lang.wikipedia.org/w/rest.php/v1/search/page".toHttpUrl()
                .newBuilder().addQueryParameter("q", term).addQueryParameter("limit", "10").build()
            builder.url(url).header("Accept", "application/json")
                .header("User-Agent", "BunnyAndroid/1.0 (https://github.com/Wzdhehe/minimax-bot-android)")
                .tag(Encyclopedia::class.java, Encyclopedia(lang))
        } else if (keys == setOf("query")) {
            val query = web.get("query") as String
            require(query.isNotBlank() && query.length <= 512 && query.none { it.isISOControl() })
            PublicWeb.publicText(query)
            val search = provider.search(query)
            builder.url(search.url).post(search.body.toRequestBody("application/json".toMediaType()))
            search.headers.forEach { (name, value) -> builder.header(name, value) }
        } else {
            require(keys == setOf("url"))
            val url = web.get("url") as String
            val host = PublicWeb.host(url)
            PublicWeb.publicText(url)
            builder.url(url).get().tag(Trail::class.java, Trail(url))
            require(builder.build().url.host == host)
        }
        return builder.build()
    }

    fun open(request: Request): ProviderCall {
        if (searchTransport != null && request.tag(Trail::class.java)==null) return searchTransport.invoke(request)
        val transport = if (request.tag(Trail::class.java) != null) fetchClient else searchClient
        return OkHttpProviderCall(transport.newCall(request))
    }
    private val mediaClient by lazy { client.newBuilder().readTimeout(180,TimeUnit.SECONDS)
        .writeTimeout(90,TimeUnit.SECONDS).callTimeout(180,TimeUnit.SECONDS).build() }
    override fun media(request: Request) = OkHttpProviderCall(mediaClient.newCall(request))

    // Extract static text before applying the model budget. Skip script/style
    // bodies even if a site puts a large application bundle before the article.
    private fun pageText(html: String): Pair<String, Boolean> {
        val out = StringBuilder()
        var pos = 0
        while (pos < html.length && out.length <= 32000) {
            val start = html.indexOf('<',pos).let { if (it < 0) html.length else it }
            if (pos < start) out.append(html,pos,minOf(start,pos+32001-out.length))
            if (start == html.length) break
            if (html.startsWith("<!--",start)) {
                val end = html.indexOf("-->",start+4)
                if (end < 0) break
                pos = end+3
                continue
            }
            val end = html.indexOf('>',start+1)
            if (end < 0) break
            val tag = html.substring(start+1,minOf(start+12,end)).takeWhile { it.isLetterOrDigit() }.lowercase()
            pos = end+1
            if (tag == "script" || tag == "style" || tag == "svg" || tag == "template") {
                val close = html.indexOf("</$tag",pos,ignoreCase=true)
                if (close < 0) break
                pos = close
            }
            if (out.isNotEmpty() && !out.last().isWhitespace()) out.append(' ')
        }
        return out.toString().replace("&nbsp;"," ").replace("&lt;","<").replace("&gt;",">")
            .replace("&quot;","\"").replace("&#39;","'").replace("&amp;","&").trim() to (out.length > 32000)
    }

    fun result(provider: NativeProvider, request: Request, response: ProviderResponse): JSONObject {
        val encyclopedia = request.tag(Encyclopedia::class.java)
        val independent = request.tag(Search::class.java)
        val search = request.method == "POST" || encyclopedia != null || independent != null
        if (response.status !in 200..299) throw ModelBrokerFailure(providerStatus(response.status))
        val type = response.contentType?.substringBefore(';')?.trim()?.lowercase()
        require(if (search) type == "application/json" else
            type in setOf("text/plain","text/html","text/markdown","text/csv","application/json","application/xhtml+xml"))
        val bytes = ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        while (true) {
            val count = response.body.read(buffer)
            if (count < 0) break
            require(bytes.size() + count <= 2 * 1024 * 1024)
            bytes.write(buffer, 0, count)
        }
        val text = bytes.toByteArray().decodeToString(throwOnInvalidSequence = true)
        require(!text.contains('\u0000'))
        val source = if (encyclopedia != null || independent != null) "https://${request.url.host}/" else
            request.tag(Trail::class.java)?.source ?: request.url.toString()
        val value = JSONObject().put("source", source).put("untrusted",true)
        if (search) {
            requireNativeJsonBudget(text, ModelBrokerCode.INVALID_RESPONSE)
            val raw = JSONObject(text)
            require(raw.optJSONObject("base_resp")?.optInt("status_code",0) == 0 || !raw.has("base_resp"))
            val academic = independent?.backend=="crossref"
            val general = independent?.backend=="searxng"
            val items = when {
                academic -> raw.getJSONObject("message").getJSONArray("items")
                general -> raw.getJSONArray("results")
                else -> raw.getJSONArray(if (encyclopedia != null) "pages" else "organic")
            }
            val hits = JSONArray()
            val seen = mutableSetOf<String>()
            for (i in 0 until minOf(50,items.length())) {
                if (hits.length()>=10) break
                val item = items.optJSONObject(i) ?: continue
                val link = when {
                    academic -> {
                        val doi = item.optString("DOI")
                        if (!doi.matches(Regex("10[.][0-9]{4,9}/[^\\s?#]+")) ||
                            doi.split('/').any { it=="." || it==".." }) continue
                        "https://doi.org/".toHttpUrl().newBuilder().addPathSegments(doi).build().toString()
                    }
                    general -> item.optString("url")
                    encyclopedia != null -> {
                        val key = item.optString("key")
                        if (key.isBlank() || key in setOf(".", "..")) continue
                        source.toHttpUrl().newBuilder().addPathSegment("wiki").addPathSegment(key).build().toString()
                    }
                    else -> item.optString("link")
                }
                val host = runCatching { PublicWeb.publicText(link); PublicWeb.host(link) }.getOrNull() ?: continue
                if (!seen.add(if (academic) link.lowercase() else link)) continue
                val title = if (academic) item.optJSONArray("title")?.optString(0).orEmpty() else item.optString("title")
                val snippet = when {
                    academic -> listOfNotNull(item.optJSONArray("container-title")?.optString(0),
                        item.optString("publisher").takeIf { it.isNotBlank() }).distinct().joinToString(" · ")
                    general -> pageText(item.optString("content").take(4096)).first
                    encyclopedia != null -> pageText(item.optString("excerpt").take(4096)).first
                    else -> item.optString("snippet")
                }
                val date = when {
                    academic -> item.optJSONObject("published")?.optJSONArray("date-parts")?.optJSONArray(0)?.let { parts ->
                        (0 until minOf(3,parts.length())).joinToString("-") { parts.optInt(it).toString().padStart(2,'0') }
                    }.orEmpty()
                    general -> item.optString("publishedDate")
                    else -> item.optString("date")
                }
                hits.put(JSONObject().put("link",link).put("title",title.take(300).ifBlank { host })
                    .put("snippet",snippet.take(800)).put("date",date.take(64)).put("source",host))
            }
            value.put("organic",hits)
        } else {
            val html = type == "text/html" || type == "application/xhtml+xml"
            val (visible, clipped) = if (html) pageText(text) else text to false
            require(visible.isNotBlank())
            val body = visible.take(32000).dropLastWhile { it.isHighSurrogate() }
            value.put("contentType",type).put("content",body).put("truncated",body.length < visible.length || clipped)
        }
        provider.guardResponse(value)
        require(value.toString().length < 240 * 1024)
        return value
    }

    override fun close() {
        client.dispatcher.cancelAll()
        client.connectionPool.evictAll()
        client.dispatcher.executorService.shutdown()
    }
}
