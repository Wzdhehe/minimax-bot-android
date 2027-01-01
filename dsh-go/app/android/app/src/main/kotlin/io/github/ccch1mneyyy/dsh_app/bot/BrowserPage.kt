// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import android.content.Context
import io.github.ccch1mneyyy.dsh_app.model.BrowserDns
import io.github.ccch1mneyyy.dsh_app.model.AddressBlocked
import android.graphics.*
import android.view.*
import android.webkit.*
import android.widget.FrameLayout
import io.github.ccch1mneyyy.dsh_app.model.publicWebClient
import okhttp3.Request
import java.io.ByteArrayInputStream
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import okhttp3.HttpUrl.Companion.toHttpUrl

/** WebView never follows HTTP redirects. Fetch the main resource on a worker
 * and deliver one checked response under its final URL, preserving relative links. */
internal class BrowserPage(context:Context, val origin:String, private val onStatus: (String)->Unit) : FrameLayout(context) {
    @Volatile var web = WebView(context)
        private set
    private val userAgent = web.settings.userAgentString.filter { it.code in 32..126 }
    var committedUrl: String? = null
        private set
    val pendingUrl get() = if (!ready) current ?: retry?.first else null
    @Volatile private var partial = false
    private val network = publicWebClient().newBuilder().callTimeout(8,TimeUnit.SECONDS).build()
    private val mainNetwork = network.newBuilder().dns(BrowserDns()).build()
    private val worker = Executors.newSingleThreadExecutor()
    private val history = BrowserHistory()
    private val resources=BrowserLoadBudget()
    private val pointer = BrowserPointer(context)
    private val handler = android.os.Handler(android.os.Looper.getMainLooper())
    private data class Document(val url:String,val response:WebResourceResponse,val serial:Int)
    private val pending = AtomicReference<Document?>()
    private var current:String? = null
    private var retry:Pair<String,String>? = null
    private var deadline:Runnable? = null
    private var touched=false
    val canShareIcons get() = !closed && !touched && !manual && ready && web.isShown
    @Volatile private var paused=false
    fun hidePreview() {
        if(manual) fragmentEpoch++ // invalidate a deferred tap on a removed host
        pointer.cancel()
        pauseMedia()
    }
    fun pauseMedia() {
        if (!closed && ready) web.evaluateJavascript(
            """document.querySelectorAll('video,audio').forEach(v=>v.pause())""",null)
    }
    fun pause() {
        pauseMedia()
        paused=true
        network.dispatcher.cancelAll()
        web.onPause()
    }
    fun resume() {
        paused=false
        web.onResume()
    }
    var manual = false
        set(value) {
            field=value
            if(value) touched=true
            pointer.visibility=if (value) GONE else VISIBLE
            pointer.cancel()
            web.isFocusableInTouchMode=value
        }
    @Volatile private var closed = false
    private fun changed(status:String) { if (!closed) onStatus(status) }
    var ready = false
    @Volatile var failed = false
    var progress = 0
    @Volatile var document = 0
    val script = context.assets.open("bunny-browser.js").bufferedReader().use { it.readText() }
    fun can(action:String) = history.target(action)!=null
    fun history(action:String) = open(requireNotNull(history.target(action)),action)
    fun retry() {
        require(failed)
        val (url,action)=requireNotNull(retry)
        open(url,action)
    }
    private fun clearDeadline() {
        deadline?.let { handler.removeCallbacks(it) }
        deadline=null
    }
    private fun fail(reason:String) {
        if (closed || failed) return
        clearDeadline()
        failed=true
        ready=false
        web.visibility=INVISIBLE
        pending.set(null)
        network.dispatcher.cancelAll()
        web.stopLoading()
        changed(reason)
    }
    fun interrupt() {
        pointer.cancel()
        fragmentEpoch++
        if(loadingFragment) {
            loadingFragment=false
            network.dispatcher.cancelAll()
            changed("ready")
        }
        if (!failed && !ready) fail("interrupted")
    }
    fun open(raw:String, action:String="navigate") {
        check(!closed)
        val url=BrowserUrls.check(raw,origin).toHttpUrl().toString()
        clearDeadline()
        network.dispatcher.cancelAll()
        pending.set(null)
        current=null
        committedUrl=null
        fragmentEpoch++
        loadingFragment=false
        val serial=++document
        resources.begin(serial)
        ready=false
        failed=false
        progress=0
        retry=url to action
        partial=false
        // Main-frame callbacks have no navigation ID. A distinct view also
        // disambiguates two consecutive requests for the exact same URL.
        if (serial > 1) {
            val old=web
            web=WebView(context)
            old.stopLoading()
            removeView(old)
            old.destroy()
            configure()
        }
        web.visibility=INVISIBLE
        changed("loading")
        deadline=Runnable { if(document==serial && !ready) fail("timeout") }
        handler.postDelayed(requireNotNull(deadline),10000)
        worker.execute {
            try {
                val doc=fetch(url,true,serial)
                handler.post {
                    if (!closed && serial==document && !failed) {
                        current=doc.url
                        changed("loading")
                        pending.set(doc)
                        web.loadUrl(doc.url)
                    }
                }
            } catch (ex:Exception) {
                val reason=when(ex) {
                    is javax.net.ssl.SSLException -> "tls"
                    is AddressBlocked -> "address_blocked"
                    is java.net.UnknownHostException -> "dns"
                    is java.net.ConnectException -> "connect"
                    is java.net.ProtocolException -> "http"
                    is java.io.InterruptedIOException -> "timeout"
                    is java.io.IOException -> "network"
                    else -> ex.message?.takeIf { it in setOf("redirect","rate_limited","unsupported") } ?: "blocked"
                }
                handler.post { if (!closed && serial==document) fail(reason) }
            }
        }
    }

    @Volatile private var fragmentEpoch=0L
    private var loadingFragment=false
    fun fragment(url:String, frame:String, callback:(String?)->Unit) {
        check(!closed && !manual && ready && !loadingFragment)
        val serial=document
        val token=++fragmentEpoch
        loadingFragment=true
        changed("loading")
        worker.execute {
            val html=runCatching {
                val response=fetch(url,true,serial,token,frame).response
                response.data.bufferedReader(Charsets.UTF_8).use { it.readText() }
            }.getOrNull()
            handler.post {
                if(!closed && serial==document && fragmentEpoch==token && !manual && ready) {
                    loadingFragment=false
                    changed("ready")
                    callback(html)
                }
            }
        }
    }

    private fun fetch(raw:String, main:Boolean, serial:Int, token:Long?=null, frame:String="", range:BrowserMedia?=null):Document {
        var url=raw
        val visited=mutableSetOf<String>()
        while(true) {
            check(!closed && !paused && serial==document && !failed)
            val checked=BrowserUrls.check(url,origin)
            val request=Request.Builder().url(checked.substringBefore('#')).apply {
                header("User-Agent",userAgent)
                if(range!=null) {
                    check(!main)
                    header("Range",range.header)
                    header("Accept-Encoding","identity")
                }
                if (main) header("Accept","text/html,text/plain;q=0.9")
                if(token!=null) {
                    check(token==fragmentEpoch)
                    BrowserUrls.fragment(checked,origin)
                    if(frame.isEmpty()) header("HX-Request","true")
                    else {
                        require(frame.matches(Regex("[A-Za-z][A-Za-z0-9_-]{0,63}")))
                        header("Turbo-Frame",frame)
                    }
                }
            }.build()
            require(request.url.host==origin && visited.add(request.url.toString()))
            if(!main) resources.admit(serial)
            (if (main) mainNetwork else network).newCall(request).execute().use { response ->
                if(response.code in setOf(301,302,303,307,308)) {
                    url=try { BrowserUrls.redirect(origin,checked,requireNotNull(response.header("Location")),visited.size-1) }
                    catch (_:Exception) { error("redirect") }
                } else {
                    if(response.code==429) error("rate_limited")
                    if(!response.isSuccessful)throw java.net.ProtocolException()
                    require(!closed && serial==document && !failed)
                    require(response.header("Content-Disposition")?.contains("attachment",true)!=true)
                    val body=requireNotNull(response.body)
                    val type=body.contentType()
                    val mime=type?.let { it.type+"/"+it.subtype } ?: "text/plain"
                    val video=!main && BrowserMedia.video(mime)
                    if(range!=null || response.code==206) {
                        require(video && range!=null && response.code==206)
                        require(response.header("Content-Encoding") in listOf(null,"identity"))
                    }
                    if(main && mime !in setOf("text/html","text/plain")) error("unsupported")
                    if(!main) require(video || mime in setOf("text/css","image/png","image/jpeg","image/webp","image/gif","image/avif","font/woff2"))
                    val limit=if(token==null) BrowserMedia.LIMIT else {
                        require(mime=="text/html" && type?.charset(Charsets.UTF_8)==Charsets.UTF_8)
                        65536L
                    }
                    require(!body.source().request(limit+1))
                    val bytes=body.bytes()
                    check(!closed && !paused && !failed && document==serial)
                    if(!main) resources.accept(serial,bytes.size)
                    val headers=mutableMapOf("Cache-Control" to "no-store","X-Content-Type-Options" to "nosniff",
                        "Permissions-Policy" to "camera=(), microphone=(), geolocation=(), payment=(), usb=(), display-capture=()",
                        "Referrer-Policy" to "no-referrer","X-DNS-Prefetch-Control" to "off",
                        "Content-Security-Policy" to "default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; form-action 'none'; frame-src 'none'; base-uri 'none'; script-src 'none'; connect-src 'none'; worker-src 'none'; object-src 'none'; script-src-attr 'none'; media-src 'self'; manifest-src 'none'")
                    if(video) headers["Content-Length"]=bytes.size.toString()
                    if(range!=null) {
                        val content=requireNotNull(response.header("Content-Range"))
                        range.validate(content,bytes.size)
                        headers["Content-Range"]=content
                        headers["Accept-Ranges"]="bytes"
                    }
                    return Document(checked.toHttpUrl().toString(),WebResourceResponse(mime,
                        if(video) null else type?.charset()?.name() ?: "UTF-8",
                        if(range==null) 200 else 206,if(range==null) "OK" else "Partial Content",
                        headers,ByteArrayInputStream(bytes)),serial)
                }
            }
        }
    }

    init {
        configure()
        addView(pointer,LayoutParams(-1,-1))
    }
    private fun configure() {
        addView(web,0,LayoutParams(-1,-1))
        CookieManager.getInstance().setAcceptThirdPartyCookies(web,false)
        web.settings.apply {
            allowContentAccess=false
            allowFileAccess=false
            javaScriptEnabled=true
            javaScriptCanOpenWindowsAutomatically=false
            useWideViewPort=true
            loadWithOverviewMode=true
            mediaPlaybackRequiresUserGesture=true
            domStorageEnabled=false
            cacheMode=WebSettings.LOAD_NO_CACHE
            mixedContentMode=WebSettings.MIXED_CONTENT_NEVER_ALLOW
            setSupportMultipleWindows(false)
            // Intercept every request below. Blocking loads here can reject them before interception.
            setGeolocationEnabled(false)
        }
        web.importantForAutofill=View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        web.setDownloadListener { _,_,_,_,_-> }
        web.isFocusableInTouchMode=manual
        web.setOnLongClickListener { true }
        web.webChromeClient=object:WebChromeClient() {
            override fun onPermissionRequest(request:PermissionRequest) { request.deny() }
            override fun onGeolocationPermissionsShowPrompt(origin:String,callback:GeolocationPermissions.Callback) {
                callback.invoke(origin,false,false)
            }
            override fun onProgressChanged(view:WebView,newProgress:Int) {
                if(view===web && !closed && !ready && !failed && current!=null && newProgress>progress) {
                    progress=newProgress.coerceIn(0,99)
                    changed("progress")
                }
            }
        }
        web.webViewClient=object:WebViewClient() {
            override fun shouldOverrideUrlLoading(view:WebView,r:WebResourceRequest):Boolean {
                if (view===web && !closed && manual && ready && !paused && !failed && view.isShown && r.isForMainFrame && r.method=="GET" && r.hasGesture()) {
                    val link=BrowserManualLink(r.url.toString(),document,fragmentEpoch)
                    handler.post {
                        if (view===web && view.isShown && link.current(document,fragmentEpoch,manual,ready,paused,failed,closed)) {
                            runCatching { open(link.url) }
                        }
                    }
                }
                return true
            }
            override fun shouldInterceptRequest(view:WebView,r:WebResourceRequest):WebResourceResponse =
                try {
                    val serial=document
                    require(view===web && !closed && !paused && !failed && r.method=="GET")
                    val url=r.url.toString()
                    if(r.isForMainFrame) {
                        val doc=requireNotNull(pending.get())
                        require(view===web && doc.serial==serial && doc.url.substringBefore('#')==url.substringBefore('#') && pending.compareAndSet(doc,null))
                        doc.response
                    } else {
                        val range=r.requestHeaders.entries.firstOrNull { it.key.equals("Range",true) }?.value
                        fetch(url,false,serial,range=range?.let { BrowserMedia.parse(it) }).response
                    }
                } catch (_:Exception) {
                    if(!r.isForMainFrame && view===web && !partial) {
                        handler.post {
                            if(view===web && !closed && !failed && !partial) {
                                partial=true
                                if(ready) changed("partial")
                            }
                        }
                    }
                    WebResourceResponse("text/plain","UTF-8",403,"Blocked",mapOf("Cache-Control" to "no-store"),
                        ByteArrayInputStream("Page unavailable".toByteArray()))
                }
            override fun onReceivedSslError(view:WebView,handler:SslErrorHandler,error:android.net.http.SslError) {
                handler.cancel()
                if(view===web && !closed && error.url==current)fail("tls")
            }
            override fun onPageStarted(view:WebView,url:String,icon:Bitmap?) {
                if(view!==web || closed || current==null) return
                if(url.substringBefore('#')!=current?.substringBefore('#')) {
                    document++
                    fail("blocked")
                }
            }
            override fun onReceivedHttpError(view:WebView,r:WebResourceRequest,response:WebResourceResponse) {
                if (view===web && r.isForMainFrame && current?.substringBefore('#')==r.url.toString().substringBefore('#')) fail("blocked")
            }
            override fun onReceivedError(view:WebView,r:WebResourceRequest,error:WebResourceError) {
                if (view===web && r.isForMainFrame && current?.substringBefore('#')==r.url.toString().substringBefore('#')) fail("network")
            }
            override fun onPageFinished(view:WebView,url:String) {
                val target=current ?: return
                if(view!==web || closed || failed || ready || pending.get()!=null || target.substringBefore('#')!=url.substringBefore('#')) return
                val serial=document
                view.evaluateJavascript("""(function(){return !!document.body && (document.body.innerText.trim().length>0 || Array.from(document.images).some(i=>i.naturalWidth>1) || !!document.querySelector('video[controls]'));})()""") { visible ->
                    if(view!==web || closed || failed || ready || serial!=document) return@evaluateJavascript
                    if(view.url?.substringBefore('#')!=target.substringBefore('#')) {
                        fail("redirect")
                        return@evaluateJavascript
                    }
                    if(visible!="true") { fail("blank"); return@evaluateJavascript }
                    val action=retry?.second ?: return@evaluateJavascript
                    clearDeadline()
                    history.commit(target,action)
                    committedUrl=target
                    view.clearHistory()
                    retry=target to "reload"
                    ready=true
                    progress=100
                    view.visibility=VISIBLE
                    changed(if(partial)"partial" else "ready")
                }
            }
            override fun onRenderProcessGone(view:WebView,detail:RenderProcessGoneDetail):Boolean {
                if(view!==web || closed)return true
                failed=true
                ready=false
                changed("gone")
                return true
            }
        }
    }
    override fun onInterceptTouchEvent(ev:MotionEvent) = !manual || !ready
    // No PixelCopy of the app window, no sharing with Phone Use, disk or model.
    fun visualHints(boxes:org.json.JSONArray):org.json.JSONArray? {
        if(closed || touched || manual || !ready || !web.isShown || web.width<3 || web.height<3) return null
        val scale=320f/maxOf(web.width,web.height)
        val w=(web.width*scale).toInt().coerceIn(3,320)
        val h=(web.height*scale).toInt().coerceIn(3,320)
        val image=Bitmap.createBitmap(w,h,Bitmap.Config.ARGB_8888)
        val pixels=IntArray(w*h)
        try {
            val canvas=Canvas(image)
            canvas.scale(w.toFloat()/web.width,h.toFloat()/web.height)
            web.draw(canvas)
            image.getPixels(pixels,0,w,0,0,w,h)
            return BrowserPixels.hints(pixels,w,h,boxes)
        } finally {
            pixels.fill(0)
            image.eraseColor(Color.TRANSPARENT)
            image.recycle()
        }
    }
    // Only after explicit approval. Render the WebView into clipped 80px tiles.
    // No window capture, document-sized intermediate bitmap, file or Phone Use path.
    fun iconStrip(boxes:org.json.JSONArray,aspect:Double):ByteArray {
        require(canShareIcons && web.width>0 && web.height>0)
        require(web.scrollX==0 && web.scrollY==0 && kotlin.math.abs(web.width.toDouble()/web.height/aspect-1)<0.01)
        require(boxes.length() in 1..6)
        val image=Bitmap.createBitmap(80*boxes.length(),80,Bitmap.Config.ARGB_8888)
        try {
            image.eraseColor(Color.WHITE)
            val canvas=Canvas(image)
            for(i in 0 until boxes.length()) {
                val box=boxes.getJSONArray(i)
                val edges=List(4) { box.getDouble(it).also { v -> require(v in 0.0..1.0) }.toFloat() }
                val x=edges[0]*web.width
                val y=edges[1]*web.height
                val w=edges[2]*web.width-x
                val h=edges[3]*web.height-y
                require(w in 1f..320f && h in 1f..320f)
                val scale=72f/maxOf(w,h)
                canvas.save()
                canvas.translate(i*80f+40f-w*scale/2,40f-h*scale/2)
                canvas.scale(scale,scale)
                canvas.clipRect(0f,0f,w,h)
                canvas.translate(-x,-y)
                web.draw(canvas)
                canvas.restore()
            }
            return java.io.ByteArrayOutputStream().use { stream ->
                check(image.compress(Bitmap.CompressFormat.JPEG,85,stream))
                stream.toByteArray()
            }
        } finally {
            image.eraseColor(Color.TRANSPARENT)
            image.recycle()
        }
    }
    fun point(x:Float,y:Float) { if(isShown) pointer.move(x,y) }
    fun destroy() {
        if(closed) return
        pauseMedia()
        closed=true
        clearDeadline()
        pending.set(null)
        worker.shutdownNow()
        pointer.cancel()
        network.dispatcher.cancelAll()
        network.connectionPool.evictAll()
        (parent as? ViewGroup)?.removeView(this)
        removeView(web)
        if(!failed) web.stopLoading()
        web.destroy()
    }
}
private class BrowserPointer(context:Context):View(context) {
    private val paint=Paint(Paint.ANTI_ALIAS_FLAG)
    private val arrow=Path().apply {
        moveTo(0f,0f); lineTo(3f,20f); lineTo(8f,14f); lineTo(16f,13f); close()
    }
    private var x0=.5f
    private var y0=.3f
    private var phase=1f
    private var animator:android.animation.ValueAnimator?=null
    fun cancel() { animator?.cancel(); phase=1f; invalidate() }
    fun move(x:Float,y:Float) {
        animator?.cancel()
        val fromX=x0; val fromY=y0
        animator=android.animation.ValueAnimator.ofFloat(0f,1f).apply {
            duration=650
            addUpdateListener {
                phase=it.animatedValue as Float
                val t=(phase/.62f).coerceAtMost(1f)
                x0=fromX+(x-fromX)*t; y0=fromY+(y-fromY)*t
                invalidate()
            }
            start()
        }
    }
    override fun onDraw(c:Canvas) {
        c.translate(width*x0,height*y0)
        val scale=resources.displayMetrics.density
        c.scale(scale,scale)
        paint.color=0xff6751de.toInt()
        if (phase in .62f..1f) {
            paint.alpha=((1f-phase)*330).toInt()
            c.drawCircle(0f,0f,8+40*(phase-.62f),paint)
        }
        paint.alpha=255
        paint.style=Paint.Style.STROKE; paint.strokeWidth=3f; paint.strokeJoin=Paint.Join.ROUND
        paint.color=Color.WHITE; c.drawPath(arrow,paint)
        paint.style=Paint.Style.FILL; paint.color=0xff5642cb.toInt(); c.drawPath(arrow,paint)
    }
}

// interrupt() invalidates a queued gesture even if the same document resumes
// before the main thread dispatches it. A fresh gesture is then required.
internal class BrowserManualLink(val url:String, private val serial:Int, private val epoch:Long) {
    fun current(document:Int, generation:Long, manual:Boolean, ready:Boolean,
                paused:Boolean, failed:Boolean, closed:Boolean):Boolean =
        document==serial && generation==epoch && manual && ready && !paused && !failed && !closed
}
