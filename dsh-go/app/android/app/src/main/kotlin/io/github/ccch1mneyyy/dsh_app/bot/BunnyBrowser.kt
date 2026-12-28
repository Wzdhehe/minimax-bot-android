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
    private val frame=BrowserFrame(SystemClock::elapsedRealtime)
    private val forgetFrame=Runnable { frame.clear() }
    private var handback=false
    private var approvedPage:Pair<Long,Int>?=null

    // Native broker worker only. Do not block the UI waiting for the provider.
    fun capture(id:String,model:String,cancelled:()->Boolean):ByteArray? {
        val stamp=retirement.ticket()
        val result=CompletableFuture<ByteArray?>()
        main.post {
            val view=page
            val bytes=if(retirement.accepts(stamp) && enabled && vision && !cancelled() && !result.isDone && activity.get()!=null &&
                view!=null && view.ready && view.isShown && !lease.manual)
                frame.consume(id,model,lease.generation,view.document) else null
            if(!result.complete(bytes)) bytes?.fill(0)
        }
        return try { result.get(2,TimeUnit.SECONDS) }
        catch(_:Exception) { result.complete(null); null }
    }
    private var activity = WeakReference<Activity>(null)
    private var page:BrowserPage? = null
    private var events:MethodChannel? = null
    private var running:CompletableFuture<JSONObject>? = null
    private var step:String? = null
    private var action:String? = null
    private fun interrupt(code:String) {
        frame.clear()
        approvedPage=null
        running?.let { main.removeCallbacksAndMessages(it) }
        running?.complete(failure(code))
        running=null
        step=null
        action=null
        seenRefs.clear()
        page?.interrupt()
    }
    private var phase = "loading"
    private var epoch = 0L
    private var revision = 0L
    private val slots = mutableListOf<Slot>()
    private val seenRefs = mutableMapOf<String,String>()

    private var settings:android.content.SharedPreferences? = null
    private val retirement=BrowserRetirement()
    private val enabled get() = retirement.active && settings?.getBoolean("enabled",true)==true
    private val vision get() = settings?.getBoolean("vision",true)==true
    private fun preferences() = mapOf("enabled" to enabled,"vision" to vision,"publicAuto" to (enabled && settings?.contains("enabled")==true))

    fun register(binding:FlutterPlugin.FlutterPluginBinding) {
        io.github.ccch1mneyyy.dsh_app.accounts.Profiles.onProfileInvalidated=::retire
        settings=binding.applicationContext.getSharedPreferences("bunny_browser",Context.MODE_PRIVATE)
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
        if (target==null && view.parent!=null) view.pauseMedia()
        if (view.parent === target) return
        (view.parent as? ViewGroup)?.removeView(view)
        target?.addView(view,FrameLayout.LayoutParams(-1,-1))
    }
    private val expireBackground=Runnable { if(activity.get()==null && page!=null) close() }
    fun attach(host:Activity) {
        main.removeCallbacks(expireBackground)
        activity=WeakReference(host)
        page?.resume()
        publish()
    }
    fun detach(host:Activity) {
        if (activity.get() !== host) return
        activity.clear()
        if (host.isFinishing || host.isChangingConfigurations) close()
        else {
            lease.invalidate()
            interrupt("browser_paused")
            page?.pause()
            if(page!=null) main.postDelayed(expireBackground,120_000)
            publish()
        }
    }
    fun retire() = retirement.invalidate({ work -> main.post { work() } }, ::close)
    private var instance=0L
    private fun displayUrl(url:String?)=url?.substringBefore('?')?.substringBefore('#')?.take(320)
    private fun state() = mapOf("task" to lease.owner, "host" to page?.origin,
        "instance" to instance,"pendingUrl" to displayUrl(page?.pendingUrl),
        "committedUrl" to displayUrl(page?.committedUrl),
        "manual" to lease.manual,"handback" to handback,"phase" to if(activity.get()==null) "paused" else phase,"revision" to revision,
        "step" to step,"progress" to page?.progress,"action" to action,"failed" to page?.failed,
        "back" to page?.can("back"),"forward" to page?.can("forward"),"interactive" to true)
    private fun publish() { revision++; events?.invokeMethod("state",state()) }
    private fun close() {
        main.removeCallbacks(expireBackground)
        main.removeCallbacks(forgetFrame)
        interrupt("browser_stopped")
        handback=false
        lease.clear()
        seenRefs.clear()
        val old=page
        page=null
        old?.destroy()
        publish()
    }

    private fun navigate(host:Activity,url:String) {
        val origin=PublicWeb.host(url)
        BrowserUrls.check(url,origin)
        val previous=page
        val view=previous?.takeIf { it.origin==origin } ?: run {
            // A renderer or worker from a retired origin must not affect its replacement.
            var source:BrowserPage?=null
            var lastDocument=-1
            BrowserPage(host,origin) { status ->
                if (source!=null && page===source) {
                    if (status=="gone") close() else {
                        if (status!="progress") phase=status
                        if (status=="loading") {
                            // Includes manual taps, retry and history. Redirect updates
                            // for the same document retain their instance.
                            val serial=requireNotNull(source).document
                            if (lastDocument!=serial) {
                                lastDocument=serial
                                instance++
                                seenRefs.clear()
                            }
                        }
                        publish()
                    }
                }
            }.also { source=it }
        }
        if(view!==previous) {
            page=view
            previous?.destroy()
            mount()
        }
        view.manual=lease.manual
        view.open(url)
    }

    fun ui(method:String,args:Map<*,*>):Any {
        val task=args["task"] as? String
        when (method) {
            "browserSettings" -> return preferences()
            "browserConfigure" -> {
                requireNotNull(activity.get())
                val key=args["key"] as String
                require(key=="enabled" || key=="vision")
                val value=args["value"] as Boolean
                requireNotNull(settings).edit().putBoolean(key,value).apply()
                if (!value) close()
                return preferences()
            }
            "browserClear" -> {
                requireNotNull(activity.get())
                close()
                return preferences()
            }
            "browserState" -> return state()
            "browserClose" -> {
                if(lease.owner==null)return true
                require(task==lease.owner && (args["instance"]==null || (args["instance"] as Number).toLong()==instance))
                close()
            }
            "browserTarget" -> {
                require(enabled && lease.owner==task && !lease.manual)
                return requireNotNull(seenRefs[args["ref"] as String])
            }
            "browserApprove" -> {
                require(enabled)
                require(activity.get()!=null)
                if (args["automatic"] == true && lease.occupied(requireNotNull(task))) return "occupied"
                val question=args["question"] as String
                if (question.startsWith("Browser · 图标定位")) {
                    require(vision && task==lease.owner && page?.canShareIcons==true && running?.isDone!=false)
                }
                if (!question.contains('\n')) {
                    val ref=question.substringBefore('「').substringAfterLast(' ')
                    require(lease.owner==task && seenRefs.containsKey(ref))
                }
                if (question.endsWith("\n仅限当前网站的公开页面")) {
                    require(lease.owner==task && page?.ready==true)
                }
                lease.approve(requireNotNull(task),args["id"] as String,question)
                approvedPage=if(question.startsWith("Browser · 图标定位"))
                    lease.generation to requireNotNull(page).document else null
            }
            "browserRevoke" -> lease.revoke(args["id"] as String)
            else -> {
                require(task != null && task==lease.owner && activity.get()!=null)
                require(args["instance"]==null || (args["instance"] as Number).toLong()==instance)
                val view=requireNotNull(page)
                when (method) {
                    "browserTake","browserReturn" -> {
                        val manual=method=="browserTake"
                        require(enabled)
                        if(!manual) {
                            require(args["instance"]!=null && args["host"]==view.origin)
                            require(view.ready && !view.failed && view.manual)
                            val committed=requireNotNull(view.committedUrl).substringBefore('#')
                            require(view.web.url?.substringBefore('#')==committed && PublicWeb.host(committed)==view.origin)
                            if(phase=="user_gesture_required" || phase=="protected_page") phase="ready"
                        } else view.pauseMedia()
                        lease.handoff(manual)
                        interrupt(if(manual) "user_control" else "browser_stopped")
                        handback=!manual
                        view.manual=manual
                        view.web.clearFocus()
                        publish()
                    }
                    "browserNavigate","browserStopLoading" -> {
                        require(enabled && lease.manual && args["instance"]!=null)
                        if (method=="browserNavigate") {
                            val url=args["url"] as String
                            BrowserUrls.check(url,PublicWeb.host(url))
                            lease.invalidate()
                            interrupt("user_control")
                            navigate(requireNotNull(activity.get()),url)
                        } else {
                            require(!view.ready && !view.failed)
                            lease.invalidate()
                            interrupt("user_control")
                        }
                    }
                    "browserBack","browserForward","browserReload" -> {
                        require(lease.manual)
                        view.history(method.removePrefix("browser").lowercase())
                    }
                    "browserRetry" -> {
                        require(view.failed)
                        lease.invalidate()
                        interrupt("browser_stopped")
                        view.retry()
                    }
                    else -> error("unknown_method")
                }
            }
        }
        return true
    }

    private fun failure(code:String) = JSONObject().put("browser",true).put("ok",false).put("error",code)

    // Called on a native broker worker. No WebView calls or blocking waits on that thread's caller (UI).
    fun command(web:JSONObject,cancelled:()->Boolean):JSONObject {
        val stamp=retirement.ticket()
        val result=CompletableFuture<JSONObject>()
        main.post {
            try {
                if(!retirement.accepts(stamp)) {
                    result.complete(failure("browser_stopped"))
                    return@post
                }
                if(web.length()==1 && web.optString("browser")=="status") {
                    result.complete(JSONObject(preferences()).put("browser",true))
                    return@post
                }
                if (web.optString("browser")=="close") {
                    require(web.length()==4 && web.getJSONObject("input").length()==0)
                    val task=web.getString("session")
                    val token=web.getString("lease")
                    val response=when {
                        cancelled() || result.isDone -> failure("browser_stopped")
                        lease.owner==null -> JSONObject().put("ok",true).put("alreadyClosed",true)
                        !lease.matches(task,token) -> failure("not_owner")
                        lease.manual -> failure("user_control")
                        else -> { close(); JSONObject().put("ok",true) }
                    }
                    result.complete(response.put("browser",true).put("closed",response.optBoolean("ok")))
                    return@post
                }
                if (web.optString("browser")=="release") {
                    require(web.length()==3)
                    if (lease.release(web.getString("session"),web.getString("lease"),terminal=true)) close()
                    result.complete(JSONObject().put("browser",true).put("ok",true))
                    return@post
                }
                require(enabled)
                val cmd=BrowserCommand(web.get("session") as String,web.get("browser") as String,web.getJSONObject("input"))
                val id=if (web.has("approval")) web.get("approval") as String else null
                val token=web.get("lease") as String
                require(token.matches(Regex("[0-9a-f-]{36}")))
                require(web.length()==if(id==null) 4 else 5)
                val host=requireNotNull(activity.get())
                if (cancelled() || result.isDone) { result.complete(failure("browser_stopped")); return@post }
                if (lease.manual) { result.complete(failure("user_control")); return@post }
                if (running?.isDone==false) { result.complete(failure("browser_busy")); return@post }
                if(cmd.action=="locate") {
                    require(vision)
                    require(page?.canShareIcons==true && approvedPage==(lease.generation to requireNotNull(page).document))
                }
                val ticket=lease.claim(cmd,id,token)
                approvedPage=null
                frame.clear()
                running=result
                action=cmd.action
                result.whenComplete { _,_ -> main.post {
                    if(running===result) {
                        running=null
                        step=null
                        action=null
                        publish()
                    }
                } }
                if (cmd.action=="navigate") {
                    navigate(host,cmd.input.getString("url"))
                }
                publish()
                Operation(cmd,ticket,requireNotNull(page),result,cancelled).start()
            } catch (_:Exception) {
                if (page==null && lease.owner!=null) close()
                result.complete(failure("browser_unavailable"))
            }
        }
        return try { result.get(12,TimeUnit.SECONDS) }
        catch (_:Exception) {
            return failure("browser_timeout").also {
                main.post { if(running===result) interrupt("browser_timeout") }
                result.complete(it)
            }
        }
    }

    private class Operation(val cmd:BrowserCommand,val ticket:Long,val view:BrowserPage,
        val reply:CompletableFuture<JSONObject>,val cancelled:()->Boolean) {
        private fun live():Boolean {
            if (reply.isDone) return false
            if (!enabled || !lease.controls(ticket) || cancelled() || page!==view || activity.get()==null) {
                if (running===reply) interrupt(if(lease.manual) "user_control" else "browser_stopped")
                reply.complete(failure(if(lease.manual) "user_control" else "browser_stopped"))
                return false
            }
            return true
        }
        private fun later(ms:Long,block:()->Unit) {
            main.postAtTime({
                if (live()) try { block() } catch (_:Exception) { reply.complete(failure("browser_unavailable")) }
            },reply,SystemClock.uptimeMillis()+ms)
        }
        private fun eval(action:String,commit:Boolean=false,input:JSONObject=cmd.input,hints:org.json.JSONArray?=null,next:(JSONObject)->Unit) {
            if (!live()) return
            require(view.isAttachedToWindow && view.isShown && view.ready &&
                view.web.url?.substringBefore('#')?.let { PublicWeb.host(it) }==view.origin)
            val committed=requireNotNull(view.committedUrl).substringBefore('#')
            require(view.web.url?.substringBefore('#')==committed)
            val doc=view.document
            val params=JSONObject().put("action",action).put("input",input).put("commit",commit).put("epoch",++epoch).put("committed",committed)
            if(handback) {
                require(action=="inspect")
                params.put("handback",true)
            }
            if(hints!=null) params.put("hints",hints)
            view.web.evaluateJavascript(view.script+"("+params+")") { raw ->
                if (live()) try {
                    require(doc==view.document && view.ready && view.web.url?.substringBefore('#')==committed)
                    val data=JSONObject(raw)
                    if (data.has("error")) {
                        seenRefs.clear()
                        val code=data.optString("error")
                        if(code=="protected_page") {
                            phase=code
                            view.pauseMedia()
                            frame.clear()
                            approvedPage=null
                            lease.handoff(true)
                            handback=false
                            view.manual=true
                            view.web.clearFocus()
                            publish()
                        }
                        reply.complete(failure(if(code in setOf("protected_page","stale_ref","invalid_option","fragment_blocked","media_unavailable")) code else "page_changed_or_protected"))
                    } else {
                        val boxes=data.optJSONArray("probe")
                        if(action=="inspect" && hints==null && boxes!=null && boxes.length()>0 && live()) {
                            val points=try { view.visualHints(boxes) } catch (_:Exception) { null }
                            if(points!=null && points.length()>0 && live()) {
                                eval(action,false,input,points,next)
                            } else next(data)
                        } else next(data)
                    }
                } catch (_:Exception) { reply.complete(failure("page_changed_or_protected")) }
            }
        }
        private fun whenReady(block:()->Unit) {
            if (view.failed) { reply.complete(failure("page_"+phase)); return }
            if (!view.ready || !view.isAttachedToWindow || view.width<=0 || view.height<=0) {
                later(100) { whenReady(block) }
            } else block()
        }
        private fun inspect() {
            whenReady {
                eval("inspect") { data ->
                    finish(data)
                }
            }
        }
        private fun finish(data:JSONObject) {
            val elements=data.getJSONArray("elements")
            seenRefs.clear()
            for(i in 0 until elements.length()) {
                val el=elements.getJSONObject(i)
                if(cmd.action=="play" && el.optJSONObject("media")?.optString("error")=="user_gesture_required") {
                    phase="user_gesture_required"
                    seenRefs.clear()
                    lease.handoff(true)
                    handback=false
                    view.manual=true
                    publish()
                    reply.complete(failure(phase))
                    return
                }
                seenRefs[el.getString("ref")]=el.getString("label")
            }
            if(cmd.action=="inspect") {
                lease.inspected(ticket)
                handback=false
            }
            val output=JSONObject().put("browser",true).put("ok",true).put("host",view.origin)
                .put("text",data.getString("text")).put("title",data.getString("title"))
                .put("canGoBack",view.can("back")).put("canGoForward",view.can("forward"))
            if(cmd.action=="locate") {
                if(elements.length()==0) {
                    reply.complete(failure("no_public_icons"))
                    return
                }
                val bytes=view.iconStrip(data.getJSONArray("icons"),data.getDouble("aspect"))
                if(!live()) { bytes.fill(0); return }
                output.put("browserFrame",frame.issue(cmd.input.getString("vision"),ticket,view.document,bytes))
                main.removeCallbacks(forgetFrame)
                main.postDelayed(forgetFrame,15000)
            }
            if(cmd.action!="query" || cmd.input.optString("kind")=="semantic") output.put("elements",elements)
            else seenRefs.clear()
            if(cmd.action=="query" && cmd.input.optString("kind")=="rows")
                output.put("rows",data.getJSONArray("rows")).put("text","")
            cmd.flow?.let { output.put("completed",it.completed).put("excerpts",excerpts) }
            reply.complete(output)
        }
        private fun waitText(doc:Int,until:Long) {
            require(view.document==doc)
            eval("inspect") { data ->
                seenRefs.clear()
                val target=cmd.input.getString("text")
                val elements=data.getJSONArray("elements")
                val found=data.getString("text").contains(target) ||
                    (0 until elements.length()).any { elements.getJSONObject(it).getString("label").contains(target) }
                val left=until-SystemClock.elapsedRealtime()
                if(found) finish(data)
                else if(left<=0) reply.complete(failure("wait_timeout"))
                else later(minOf(250L,left)) { waitText(doc,until) }
            }
        }
        private val excerpts=org.json.JSONArray()
        private val planDeadline=SystemClock.elapsedRealtime()+9600
        private fun stopFlow(plan:BrowserFlow,reason:String,text:String) {
            reply.complete(failure(reason).put("completed",plan.completed).put("stoppedAt",plan.completed+1)
                .put("excerpts",excerpts).put("lastVisible",text.take(400)))
        }
        private fun flow(plan:BrowserFlow) {
            if(!live()) return
            val item=plan.next ?: return inspect()
            step="${plan.completed+1}/${plan.steps.size}"
            action=item.op
            publish()
            val doc=view.document
            fun observe(remaining:Int) {
                require(view.document==doc)
                eval("inspect") { snapshot ->
                    seenRefs.clear()
                    val list=snapshot.getJSONArray("elements")
                    val text=snapshot.getString("text")
                    val labels=List(list.length()) { list.getJSONObject(it).getString("label") }
                    if(plan.observe(text,labels)) {
                        if(item.op=="inspect") excerpts.put(text.take(600))
                        if(plan.next==null) finish(snapshot) else later(20) { require(view.document==doc); flow(plan) }
                    } else if(SystemClock.elapsedRealtime()>=planDeadline) stopFlow(plan,"flow_timeout",text)
                    else if(remaining>0) later(250) { observe(remaining-1) }
                    else {
                        val direction=plan.recovery()
                        if(direction!=null) scroll(JSONObject().put("direction",direction),
                            edge={ stopFlow(plan,"end_of_scroll",text) }) { observe(1) }
                        else stopFlow(plan,if(item.op=="wait") "wait_timeout" else "expect_failed",text)
                    }
                }
            }
            if(item.op=="scroll") scroll(JSONObject().put("direction",item.target)) { observe(0) }
            else observe(when(item.op) { "wait" -> 6; "seek","seek_up" -> 1; else -> 0 })
        }
        private fun scroll(input:JSONObject, edge:(()->Unit)?=null, next:()->Unit) {
            val doc=view.document
            eval("scroll",false,input) { point ->
                if(edge!=null && point.optBoolean("edge")) {
                    edge()
                    return@eval
                }
                view.point(point.getDouble("x").toFloat(),point.getDouble("y").toFloat())
                later(420) {
                    require(view.document==doc)
                    eval("scroll",true,input) { later(650) { require(view.document==doc); next() } }
                }
            }
        }
        fun start() {
            whenReady {
                when(cmd.action) {
                    "back","forward","reload" -> {
                        if(!view.can(cmd.action)) reply.complete(failure("history_unavailable"))
                        else { view.history(cmd.action); inspect() }
                    }
                    "play","pause","click","fill","select","select_option" -> {
                        if(!seenRefs.containsKey(cmd.ref)) {
                            reply.complete(failure("stale_ref"))
                            return@whenReady
                        }
                        val doc=view.document
                        eval(cmd.action) { point ->
                            view.point(point.getDouble("x").toFloat(),point.getDouble("y").toFloat())
                            later(430) {
                                require(view.document==doc && view.ready)
                                eval(cmd.action,true) applyAction@{ applied ->
                                    seenRefs.clear()
                                    if (applied.has("fragment")) {
                                        require(cmd.action=="click")
                                        view.fragment(applied.getString("fragment"),applied.optString("frame","")) { html ->
                                            if(live()) later(0) {
                                                require(view.document==doc)
                                                if(html==null) reply.complete(failure("fragment_unavailable"))
                                                else eval("fragment",true,JSONObject().put("ref",cmd.ref).put("html",html)) {
                                                    later(100) { inspect() }
                                                }
                                            }
                                        }
                                        return@applyAction
                                    }
                                    if (applied.has("destination")) {
                                        require(cmd.action=="click")
                                        view.open(applied.getString("destination"))
                                    }
                                    later(450) { inspect() }
                                }
                            }
                        }
                    }
                    "locate" -> eval("locate") { finish(it) }
                    "flow" -> flow(requireNotNull(cmd.flow))
                    "scroll" -> scroll(cmd.input) { inspect() }
                    "wait" -> if(cmd.input.optString("kind")=="text")
                        waitText(view.document,SystemClock.elapsedRealtime()+cmd.input.optLong("timeout",2000L))
                    else later(cmd.input.optLong("timeout",800L)) { inspect() }
                    else -> inspect()
                }
            }
        }
    }
}
