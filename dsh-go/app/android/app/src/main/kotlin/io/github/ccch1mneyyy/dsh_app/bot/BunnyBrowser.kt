// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import android.app.Activity
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import io.flutter.embedding.engine.plugins.FlutterPlugin
import io.flutter.plugin.common.MethodChannel
import io.flutter.plugin.common.StandardMessageCodec
import io.flutter.plugin.platform.PlatformView
import io.flutter.plugin.platform.PlatformViewFactory
import io.github.ccch1mneyyy.dsh_app.model.PublicWeb
import org.json.JSONObject
import java.lang.ref.WeakReference
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

/** One foreground, task-owned page. The full view and chat cards share its actual WebView. */
internal object BunnyBrowser {
    private val main by lazy { Handler(Looper.getMainLooper()) }
    private val lease = BrowserLease(SystemClock::elapsedRealtime)
    private var activity = WeakReference<Activity>(null)
    private var page:BrowserPage? = null
    private var events:MethodChannel? = null
    private var phase = "loading"
    private var epoch = 0L
    private var revision = 0L
    private val slots = mutableListOf<Slot>()
    private val seenRefs = mutableMapOf<String,String>()

    fun register(binding:FlutterPlugin.FlutterPluginBinding) {
        events = MethodChannel(binding.binaryMessenger,"minimax/browser-events")
        binding.platformViewRegistry.registerViewFactory("minimax/browser",object:PlatformViewFactory(StandardMessageCodec.INSTANCE) {
            override fun create(context:Context,id:Int,args:Any?):PlatformView = Slot(context,args as String)
        })
    }
    fun unregister() {
        events=null
        close()
        slots.clear()
    }
    private class Slot(context:Context,val task:String):PlatformView {
        val box=FrameLayout(context)
        init {
            box.addOnAttachStateChangeListener(object:View.OnAttachStateChangeListener {
                override fun onViewAttachedToWindow(v:View) { slots.remove(this@Slot); slots.add(this@Slot); mount() }
                override fun onViewDetachedFromWindow(v:View) { slots.remove(this@Slot); mount() }
            })
        }
        override fun getView():View = box
        override fun dispose() { slots.remove(this); mount() }
    }

    private fun mount() {
        val view=page ?: return
        val target=slots.lastOrNull { it.task == lease.owner }?.box
        if (view.parent === target) return
        (view.parent as? ViewGroup)?.removeView(view)
        target?.addView(view,FrameLayout.LayoutParams(-1,-1))
    }
    fun attach(host:Activity) { activity=WeakReference(host); page?.web?.onResume() }
    fun detach(host:Activity) {
        if (activity.get() !== host) return
        activity.clear()
        if (host.isFinishing || host.isChangingConfigurations) close()
        else {
            lease.invalidate()
            page?.web?.onPause()
            publish()
        }
    }
    fun retire() { main.post { close() } }
    private fun state() = mapOf("task" to lease.owner, "host" to page?.origin,
        "manual" to lease.manual,"phase" to phase,"revision" to revision)
    private fun publish() { revision++; events?.invokeMethod("state",state()) }
    private fun close() {
        lease.clear()
        seenRefs.clear()
        val old=page
        page=null
        old?.destroy()
        publish()
    }

    fun ui(method:String,args:Map<*,*>):Any {
        val task=args["task"] as? String
        when (method) {
            "browserState" -> return state()
            "browserTarget" -> {
                require(lease.owner==task && !lease.manual)
                return requireNotNull(seenRefs[args["ref"] as String])
            }
            "browserApprove" -> {
                require(activity.get()!=null)
                val question=args["question"] as String
                if (!question.contains('\n')) {
                    val ref=question.substringBefore('「').substringAfterLast(' ')
                    require(lease.owner==task && seenRefs.containsKey(ref))
                }
                lease.approve(requireNotNull(task),args["id"] as String,question)
            }
            "browserRevoke" -> lease.revoke(args["id"] as String)
            else -> {
                require(task != null && task==lease.owner && activity.get()!=null)
                val view=requireNotNull(page)
                when (method) {
                    "browserClose" -> close()
                    "browserTake","browserReturn" -> {
                        val manual=method=="browserTake"
                        lease.handoff(manual)
                        seenRefs.clear()
                        view.manual=manual
                        view.web.clearFocus()
                        publish()
                    }
                    "browserBack" -> { require(lease.manual && view.web.canGoBack()); view.web.goBack() }
                    "browserReload" -> { require(lease.manual); view.web.reload() }
                    else -> error("unknown_method")
                }
            }
        }
        return true
    }

    private fun failure(code:String) = JSONObject().put("browser",true).put("ok",false).put("error",code)

    // Called on a native broker worker. No WebView calls or blocking waits on that thread's caller (UI).
    fun command(web:JSONObject,cancelled:()->Boolean):JSONObject {
        val result=CompletableFuture<JSONObject>()
        main.post {
            try {
                val cmd=BrowserCommand(web.get("session") as String,web.get("browser") as String,web.getJSONObject("input"))
                val id=if (web.has("approval")) web.get("approval") as String else null
                require(web.length()==if(id==null) 3 else 4)
                val host=requireNotNull(activity.get())
                if (cancelled() || result.isDone) return@post
                if (lease.manual) { result.complete(failure("user_control")); return@post }
                val ticket=lease.claim(cmd,id)
                if (cmd.action=="navigate") {
                    val url=cmd.input.getString("url")
                    val origin=PublicWeb.host(url)
                    val view=BrowserPage(host,origin) { status ->
                        if (status=="gone") close() else {
                            phase=status
                            if (status=="loading") seenRefs.clear()
                            publish()
                        }
                    }
                    val previous=page
                    page=view
                    previous?.destroy()
                    phase="loading"
                    seenRefs.clear()
                    mount()
                    publish()
                    view.web.loadUrl(url)
                }
                Operation(cmd,ticket,requireNotNull(page),result,cancelled).start()
            } catch (_:Exception) {
                if (page==null && lease.owner!=null) close()
                result.complete(failure("browser_unavailable"))
            }
        }
        return try { result.get(12,TimeUnit.SECONDS) }
        catch (_:Exception) { failure("browser_timeout").also { result.complete(it) } }
    }

    private class Operation(val cmd:BrowserCommand,val ticket:Long,val view:BrowserPage,
        val reply:CompletableFuture<JSONObject>,val cancelled:()->Boolean) {
        private fun live():Boolean {
            if (reply.isDone) return false
            if (!lease.controls(ticket) || cancelled() || page!==view || activity.get()==null) {
                reply.complete(failure(if(lease.manual) "user_control" else "browser_stopped"))
                return false
            }
            return true
        }
        private fun later(ms:Long,block:()->Unit) {
            main.postDelayed({
                if (live()) try { block() } catch (_:Exception) { reply.complete(failure("browser_unavailable")) }
            },ms)
        }
        private fun eval(action:String,commit:Boolean=false,next:(JSONObject)->Unit) {
            if (!live()) return
            require(view.isAttachedToWindow && view.isShown && view.ready)
            val doc=view.document
            val params=JSONObject().put("action",action).put("input",cmd.input).put("commit",commit).put("epoch",++epoch)
            view.web.evaluateJavascript(view.script+"("+params+")") { raw ->
                if (live()) try {
                    require(doc==view.document && view.ready)
                    val data=JSONObject(raw)
                    if (data.has("error")) reply.complete(failure("page_changed_or_protected")) else next(data)
                } catch (_:Exception) { reply.complete(failure("page_changed_or_protected")) }
            }
        }
        private fun whenReady(block:()->Unit) {
            if (view.failed) { reply.complete(failure("page_unavailable")); return }
            if (!view.ready || !view.isAttachedToWindow || view.width<=0 || view.height<=0) {
                later(100) { whenReady(block) }
            } else block()
        }
        private fun inspect() {
            whenReady {
                eval("inspect") { data ->
                    val elements=data.getJSONArray("elements")
                    seenRefs.clear()
                    for(i in 0 until elements.length()) {
                        val el=elements.getJSONObject(i)
                        seenRefs[el.getString("ref")]=el.getString("label")
                    }
                    reply.complete(data.put("browser",true).put("ok",true).put("host",view.origin))
                }
            }
        }
        fun start() {
            whenReady {
                when(cmd.action) {
                    "click","fill" -> {
                        require(seenRefs.containsKey(cmd.ref))
                        val doc=view.document
                        eval(cmd.action) { point ->
                            view.point(point.getDouble("x").toFloat(),point.getDouble("y").toFloat())
                            later(430) {
                                require(view.document==doc && view.ready)
                                eval(cmd.action,true) { later(450) { inspect() } }
                            }
                        }
                    }
                    "scroll" -> {
                        view.point(.74f,if(cmd.input.getString("direction")=="up") .26f else .74f)
                        later(420) { eval("scroll") { later(650) { inspect() } } }
                    }
                    "wait" -> later(800) { inspect() }
                    else -> inspect()
                }
            }
        }
    }
}
