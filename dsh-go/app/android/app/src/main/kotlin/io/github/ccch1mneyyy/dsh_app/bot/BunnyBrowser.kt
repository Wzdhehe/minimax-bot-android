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
    private val queue=BrowserQueue(SystemClock::elapsedRealtime)
    private var realm=java.util.UUID.randomUUID().toString()
    private val expireQueue=Runnable { prune(); publish() }
    private fun prune() {
        queue.expire().forEach(lease::revoke)
        main.removeCallbacks(expireQueue)
        queue.nextExpiry?.let { main.postDelayed(expireQueue,maxOf(1L,it-SystemClock.elapsedRealtime())) }
    }
    private fun reset() {
        queue.clear()
        realm=java.util.UUID.randomUUID().toString()
        close()
    }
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
            val bytes=if(retirement.accepts(stamp) && enabled && vision && !cancelled() && !result.isDone && unlockedHost()!=null &&
                view!=null && view.ready && view.isShown && !lease.manual)
                frame.consume(id,model,lease.generation,view.document) else null
            if(!result.complete(bytes)) bytes?.fill(0)
        }
        return try { result.get(2,TimeUnit.SECONDS) }
        catch(_:Exception) { result.complete(null); null }
    }
    private var activity = WeakReference<Activity>(null)
    private fun unlockedHost()=activity.get()?.takeUnless {
        it.getSystemService(android.app.KeyguardManager::class.java)?.isKeyguardLocked==true
    }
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

    private var application:Context?=null
    @Suppress("DEPRECATION")
    private val memory=object:android.content.ComponentCallbacks2 {
        override fun onConfigurationChanged(config:android.content.res.Configuration) = Unit
        override fun onLowMemory() = reset()
        override fun onTrimMemory(level:Int) {
            if(level==android.content.ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL ||
                level>=android.content.ComponentCallbacks2.TRIM_MEMORY_MODERATE) reset()
        }
    }

    fun register(binding:FlutterPlugin.FlutterPluginBinding) {
        io.github.ccch1mneyyy.dsh_app.accounts.Profiles.onProfileInvalidated=::retire
        application?.unregisterComponentCallbacks(memory)
        application=binding.applicationContext.also { it.registerComponentCallbacks(memory) }
        settings=binding.applicationContext.getSharedPreferences("bunny_browser",Context.MODE_PRIVATE)
        events = MethodChannel(binding.binaryMessenger,"minimax/browser-events")
        binding.platformViewRegistry.registerViewFactory("minimax/browser",object:PlatformViewFactory(StandardMessageCodec.INSTANCE) {
            override fun create(context:Context,id:Int,args:Any?):PlatformView = Slot(context,args as String)
        })
    }
    fun unregister() {
        application?.unregisterComponentCallbacks(memory)
        application=null
        events=null
        reset()
        slots.clear()
    }
    private class Slot(context:Context,val task:String):PlatformView {
        val account=realm
        private var disposed=false
        val box=FrameLayout(context)
        init {
            box.addOnAttachStateChangeListener(object:View.OnAttachStateChangeListener {
                override fun onViewAttachedToWindow(v:View) { if(disposed)return; slots.remove(this@Slot); slots.add(this@Slot); mount() }
                override fun onViewDetachedFromWindow(v:View) { slots.remove(this@Slot); mount() }
            })
        }
        override fun getView():View = box
        override fun dispose() { disposed=true; slots.remove(this); mount() }
    }

    private fun mount() {
        val view=page ?: return
        val target=slots.lastOrNull { it.account==realm && it.task==lease.owner }?.box
        if(target==null && view.parent!=null) {
            view.hidePreview()
            frame.clear()
            approvedPage=null
        }
        if (view.parent === target) return
        (view.parent as? ViewGroup)?.removeView(view)
        target?.addView(view,FrameLayout.LayoutParams(-1,-1))
        publish()
    }
    private val expireBackground=Runnable { if(activity.get()==null && page!=null) close() }
    fun attach(host:Activity) {
        main.removeCallbacks(expireBackground)
        activity=WeakReference(host)
        prune()
        page?.resume()
        publish()
    }
    fun detach(host:Activity) {
        if (activity.get() !== host) return
        activity.clear()
        if (host.isFinishing || host.isChangingConfigurations) reset()
        else {
            lease.invalidate()
            interrupt("browser_paused")
            page?.pause()
            if(page!=null) main.postDelayed(expireBackground,120_000)
            publish()
        }
    }
    fun retire() = retirement.invalidate({ work -> main.post { work() } }, ::reset)
    private var instance=0L
    private fun displayUrl(url:String?)=url?.substringBefore('?')?.substringBefore('#')?.take(320)
    private fun state() = mapOf("task" to lease.owner, "host" to page?.origin,
        "accountEpoch" to realm, "ownerRequest" to lease.scopeId, "ownerTurn" to lease.scopeTurn,
        "waiting" to queue.events(), "nextRequest" to queue.head(lease.owner)?.id,
        "canCollapse" to (page!=null && !lease.manual),
        "mounted" to (page?.parent!=null), "suspended" to (activity.get()==null ||
            page?.let { it.parent==null && (it.web.width<=0 || it.web.height<=0) }==true),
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
        lease.owner?.let { task -> queue.head(task)?.let { queue.remove(it.id) } }
        lease.clear()
        prune()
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
                    if (status=="gone") reset() else {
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
                if (!value) reset()
                return preferences()
            }
            "browserClear" -> {
                requireNotNull(activity.get())
                reset()
                return preferences()
            }
            "browserState" -> { require(retirement.active); return state() }
            "browserCancelWait" -> {
                require(args["accountEpoch"]==realm)
                val entry=queue.get(args["id"] as String) ?: return false
                require(entry.task==task && entry.turn==args["turn"])
                queue.remove(entry.id)
                lease.revoke(entry.id)
                prune()
                publish()
            }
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
                require(unlockedHost()!=null)
                prune()
                val id=args["id"] as String
                val question=args["question"] as String
                val entry=queue.get(id)
                if(entry!=null) require(entry.task==task && entry.question==question)
                else require(!question.endsWith(BrowserCommand.SITE_NOTICE))
                if(lease.occupied(requireNotNull(task)) ||
                    (lease.owner==null && queue.head(null)?.let { it.id!=id }==true)) {
                    if(args["automatic"]==true) return "occupied"
                    require(entry!=null)
                    return "queued"
                }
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
                lease.approve(task,id,question,entry)
                prune()
                approvedPage=if(question.startsWith("Browser · 图标定位"))
                    lease.generation to requireNotNull(page).document else null
            }
            "browserRevoke" -> {
                val id=args["id"] as String
                queue.remove(id)
                lease.revoke(id)
                if(lease.scopeId==id) close() else { prune(); publish() }
            }
            else -> {
                require(task != null && task==lease.owner && unlockedHost()!=null)
                require(args["instance"]==null || (args["instance"] as Number).toLong()==instance)
                val view=requireNotNull(page)
                when (method) {
                    "browserTake","browserReturn" -> {
                        val manual=method=="browserTake"
                        require(enabled)
                        if(!manual) {
                            require(args["instance"]!=null && args["host"]==view.origin)
                            require(view.ready && !view.failed && view.manual && lease.readable(view.origin))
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
                if(web.optString("browser")=="status") {
                    val status=JSONObject(preferences()).put("browser",true).put("accountEpoch",realm)
                    if(web.length()!=1) {
                        require(web.length()==5)
                        val task=web.getString("session")
                        val token=web.getString("lease")
                        if(web.getString("accountEpoch")==realm && enabled)
                            status.put("activeLease",lease.matches(task,token) || queue.pending(task,token))
                        if(web.getString("accountEpoch")==realm && enabled && lease.matches(task,token)) {
                            status.put("owned",true).put("manual",lease.manual)
                            val site=page?.origin
                            if(site!=null && lease.canReuse(task,token,web.getString("mode"),site))
                                status.put("scope",lease.scopeId).put("site",site)
                        }
                    }
                    result.complete(status)
                    return@post
                }
                if(web.optString("browser")=="reserve" || web.optString("browser")=="withdraw") {
                    require(web.getString("accountEpoch")==realm && !cancelled() && !result.isDone)
                    val task=web.getString("session")
                    val token=web.getString("lease")
                    val id=web.getString("request")
                    prune()
                    if(web.getString("browser")=="reserve") {
                        require(enabled && web.length()==9)
                        if(task==lease.owner) require(lease.matches(task,token) && !lease.manual)
                        val nav=BrowserCommand(task,"navigate",web.getJSONObject("input"))
                        queue.add(task,token,web.getString("turn"),id,nav.sessionQuestion,
                            web.getString("mode"),web.getLong("ttl"))
                    } else {
                        require(web.length()==5)
                        queue.get(id)?.let {
                            require(it.task==task && it.token==token)
                            queue.remove(id)
                            lease.revoke(id)
                        }
                    }
                    prune()
                    publish()
                    result.complete(JSONObject().put("browser",true).put("ok",true))
                    return@post
                }
                if (web.optString("browser")=="close") {
                    require(web.length()==4 && web.getJSONObject("input").length()==0)
                    val task=web.getString("session")
                    val token=web.getString("lease")
                    val response=when {
                        cancelled() || result.isDone -> failure("browser_stopped")
                        lease.owner==null -> {
                            queue.remove(task,token)?.let { lease.revoke(it.id); prune(); publish() }
                            JSONObject().put("ok",true).put("alreadyClosed",true)
                        }
                        !lease.matches(task,token) -> failure("not_owner")
                        lease.manual -> failure("user_control")
                        else -> { close(); JSONObject().put("ok",true) }
                    }
                    result.complete(response.put("browser",true).put("closed",response.optBoolean("ok")))
                    return@post
                }
                if (web.optString("browser")=="release") {
                    require(web.length()==3)
                    val task=web.getString("session")
                    val token=web.getString("lease")
                    queue.remove(task,token)?.let { lease.revoke(it.id) }
                    if (lease.release(task,token,terminal=true)) close() else { prune(); publish() }
                    result.complete(JSONObject().put("browser",true).put("ok",true))
                    return@post
                }
                require(enabled)
                val cmd=BrowserCommand(web.get("session") as String,web.get("browser") as String,web.getJSONObject("input"))
                val id=if (web.has("approval")) web.get("approval") as String else null
                val token=web.get("lease") as String
                require(token.matches(Regex("[0-9a-f-]{36}")))
                val reuse=if(web.has("scope")) web.getString("scope") else null
                require(web.length()==if(id==null && reuse==null) 4 else 5)
                prune()
                if(cmd.action!="navigate") require(lease.readable(requireNotNull(page).origin))
                if(reuse!=null) require(lease.readable(requireNotNull(page).origin))
                val host=unlockedHost()
                if(host==null) { result.complete(failure("browser_paused")); return@post }
                if (cancelled() || result.isDone) { result.complete(failure("browser_stopped")); return@post }
                if (lease.manual) { result.complete(failure("user_control")); return@post }
                if (running?.isDone==false) { result.complete(failure("browser_busy")); return@post }
                if(cmd.action=="locate") {
                    require(vision)
                    require(page?.canShareIcons==true && approvedPage==(lease.generation to requireNotNull(page).document))
                }
                val ticket=lease.claim(cmd,id,token,reuse)
                if(id!=null) { queue.remove(id); prune() }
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
                main.post { if(running===result && !lease.manual) close() }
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
            if(!surface() || unlockedHost()==null) { reply.complete(failure("browser_suspended")); return }
            require(view.ready &&
                view.web.url?.substringBefore('#')?.let { PublicWeb.host(it) }==view.origin)
            val committed=requireNotNull(view.committedUrl).substringBefore('#')
            require(view.web.url?.substringBefore('#')==committed)
            val doc=view.document
            val params=JSONObject().put("action",action).put("input",input).put("commit",commit).put("epoch",++epoch).put("committed",committed)
            if(!view.isShown) params.put("detached",true)
            if(handback) {
                require(action=="inspect")
                params.put("handback",true)
            }
            if(hints!=null) params.put("hints",hints)
            view.web.evaluateJavascript(view.script+"("+params+")") { raw ->
                if (live()) try {
                    require(unlockedHost()!=null && doc==view.document && view.ready && view.web.url?.substringBefore('#')==committed)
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
                        reply.complete(failure(if(code in setOf("browser_suspended","protected_page","stale_ref","invalid_option","fragment_blocked","media_unavailable")) code else "page_changed_or_protected"))
                    } else {
                        val boxes=data.optJSONArray("probe")
                        if(view.isShown && action=="inspect" && hints==null && boxes!=null && boxes.length()>0 && live()) {
                            val points=try { view.visualHints(boxes) } catch (_:Exception) { null }
                            if(points!=null && points.length()>0 && live()) {
                                eval(action,false,input,points,next)
                            } else next(data)
                        } else next(data)
                    }
                } catch (_:Exception) { reply.complete(failure("page_changed_or_protected")) }
            }
        }
        private fun surface()=BrowserSurface.usable(view.isShown,
            view.web.width>0 && view.web.height>0, cmd.action)
        private val mountDeadline=SystemClock.elapsedRealtime()+1500
        private fun whenReady(block:()->Unit) {
            if (view.failed) { reply.complete(failure("page_"+phase)); return }
            if(!surface() && SystemClock.elapsedRealtime()>=mountDeadline) {
                reply.complete(failure("browser_suspended"))
            } else if (!view.ready || !surface()) {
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
            if(!view.isShown && (cmd.action=="play" || cmd.action=="locate")) {
                view.pauseMedia()
                reply.complete(failure("browser_suspended"))
                return
            }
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
