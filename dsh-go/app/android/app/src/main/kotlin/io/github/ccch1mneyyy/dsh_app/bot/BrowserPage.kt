// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import android.content.Context
import android.graphics.*
import android.view.*
import android.webkit.*
import android.widget.FrameLayout
import io.github.ccch1mneyyy.dsh_app.model.PublicWeb
import io.github.ccch1mneyyy.dsh_app.model.publicWebClient
import okhttp3.Request
import java.io.ByteArrayInputStream

/** No WebView network fallback, cookies, POST, redirects or cross-origin resources.
 * The document cannot run scripts. Only fixed inspect/action code runs via evaluateJavascript. */
internal class BrowserPage(context:Context, val origin:String, private val onStatus: (String)->Unit) : FrameLayout(context) {
    val web = WebView(context)
    private val network = publicWebClient()
    private val pointer = BrowserPointer(context)
    var manual = false
        set(value) { field=value; pointer.visibility=if (value) GONE else VISIBLE }
    @Volatile private var closed = false
    private fun changed(status:String) { if (!closed) onStatus(status) }
    var ready = false
    var failed = false
    var document = 0
    val script = context.assets.open("bunny-browser.js").bufferedReader().use { it.readText() }

    private fun allowed(url:String) = runCatching {
        PublicWeb.host(url.substringBefore('#')) == origin
    }.getOrDefault(false)

    private fun resource(request:WebResourceRequest): WebResourceResponse {
        val url=request.url.toString().substringBefore('#')
        require(!closed && request.method == "GET" && allowed(url))
        val get = Request.Builder().url(url).build()
        require(get.url.host == origin)
        return network.newCall(get).execute().use { response ->
            require(response.isSuccessful && !closed)
            val body=requireNotNull(response.body)
            val type=body.contentType()
            val mime=type?.let { it.type+"/"+it.subtype } ?: "text/plain"
            require(if (request.isForMainFrame) mime in setOf("text/html","text/plain") else
                mime in setOf("text/css","image/png","image/jpeg","image/webp","image/gif","image/avif","font/woff2"))
            val limit=2L*1024*1024
            require(!body.source().request(limit+1))
            val bytes=body.bytes()
            val headers=mapOf("Cache-Control" to "no-store","X-Content-Type-Options" to "nosniff",
                "Content-Security-Policy" to "default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; form-action 'none'; frame-src 'none'; base-uri 'none'; script-src 'none'")
            WebResourceResponse(mime,type?.charset()?.name() ?: "UTF-8",200,"OK",headers,ByteArrayInputStream(bytes))
        }
    }

    init {
        addView(web,LayoutParams(-1,-1))
        addView(pointer,LayoutParams(-1,-1))
        web.settings.apply {
            allowContentAccess=false
            allowFileAccess=false
            javaScriptEnabled=true
            javaScriptCanOpenWindowsAutomatically=false
            domStorageEnabled=false
            cacheMode=WebSettings.LOAD_NO_CACHE
            mixedContentMode=WebSettings.MIXED_CONTENT_NEVER_ALLOW
            setSupportMultipleWindows(false)
            // Intercept every request below. Blocking loads here can reject them before interception.
            setGeolocationEnabled(false)
        }
        web.importantForAutofill=View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        web.setDownloadListener { _,_,_,_,_-> }
        web.webViewClient=object:WebViewClient() {
            override fun shouldOverrideUrlLoading(view:WebView,r:WebResourceRequest) =
                !r.isForMainFrame || r.method!="GET" || !allowed(r.url.toString())
            override fun shouldInterceptRequest(view:WebView,r:WebResourceRequest):WebResourceResponse =
                try { resource(r) } catch (_:Exception) {
                    WebResourceResponse("text/plain","UTF-8",403,"Blocked",mapOf("Cache-Control" to "no-store"),
                        ByteArrayInputStream("Page unavailable".toByteArray()))
                }
            override fun onPageStarted(view:WebView,url:String,icon:Bitmap?) {
                document++; ready=false; failed=false
                changed("loading")
            }
            override fun onReceivedHttpError(view:WebView,r:WebResourceRequest,response:WebResourceResponse) {
                if (r.isForMainFrame) { failed=true; changed("failed") }
            }
            override fun onReceivedError(view:WebView,r:WebResourceRequest,error:WebResourceError) {
                if (r.isForMainFrame) { failed=true; changed("failed") }
            }
            override fun onPageFinished(view:WebView,url:String) {
                ready=!failed && allowed(url)
                changed(if (ready) "ready" else "failed")
            }
            override fun onRenderProcessGone(view:WebView,detail:RenderProcessGoneDetail):Boolean {
                changed("gone")
                return true
            }
        }
    }
    override fun onInterceptTouchEvent(ev:MotionEvent) = !manual
    fun point(x:Float,y:Float) = pointer.move(x,y)
    fun destroy() {
        closed=true
        network.dispatcher.cancelAll()
        network.connectionPool.evictAll()
        (parent as? ViewGroup)?.removeView(this)
        removeView(web)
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
