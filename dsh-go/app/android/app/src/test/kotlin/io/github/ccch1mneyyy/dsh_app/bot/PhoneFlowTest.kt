// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import org.json.JSONObject
import io.github.ccch1mneyyy.dsh_app.model.*
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.Assert.*
import org.junit.Test

class PhoneFlowTest {
    private var time = 0L
    private var cancelled = false
    private var app: String? = "demo.app"
    private val id = "perm_12345678"
    private val gate = PhoneGate({time}) { "session1" }
    private var closed = 0
    private val calls = mutableListOf<String>()
    private val surface = object : PhoneSurface {
        override fun close() { closed++ }
        override fun begin(app: String,check: () -> Unit): List<String> {
            check()
            calls.add(app)
            return List(80) { "text" }
        }
        override fun inspect(app: String,check: () -> Unit) = listOf("new")
        override fun step(app: String,step: PhoneStep,check: () -> Unit): List<String> {
            check()
            calls.add(step.target)
            if (step.target=="blocked") throw PhoneStop("target_missing")
            return listOf("visible")
        }
    }
    private val plan = JSONObject("""{"app":"demo.app","mode":"act","steps":[
        {"op":"tap","target":"Search"},{"op":"wait","target":"Result"}]}""")
    private val start get() = JSONObject().put("phone","start").put("approval",id).put("plan",plan)
    private fun approve() = gate.approve(id,PhonePlan(plan).question,app!!)
    private fun send(data:JSONObject) = gate.handle(data,{app},{surface},{cancelled})
    private fun step(i:Int,key:String="session1") = send(JSONObject().put("phone","step").put("session",key).put("index",i))
    @Test fun skydiveNeverFallsBackToLaunchingTheSelectedApp() {
        val command = "perm_sky-12345678"
        gate.approve(command, PhonePlan(plan).question, app!!)
        val result = send(start.put("approval", command))
        assertFalse(result.getBoolean("ok"))
        assertEquals("app_not_visible", result.getString("error"))
        assertTrue(calls.isEmpty())
        assertFalse(gate.busy())
    }
    @Test fun seekStopsAtFirstMatchAndNeverRetriesAnUnchangedPage() {
        val moves = mutableListOf<String>()
        var pages = listOf("A","B","C","D","E")
        val reader = object : PhoneSurface by surface {
            override fun inspect(app: String, check: () -> Unit) = listOf(pages.first())
            override fun step(app: String, step: PhoneStep, check: () -> Unit): List<String> {
                assertEquals("scroll",step.op)
                moves.add(step.target)
                return listOf(pages[moves.size])
            }
        }
        fun seek(target: String) = reader.seek("demo.app",PhoneStep("seek_up",target)) {}
        assertEquals(listOf("A"),seek("A"))
        assertTrue(moves.isEmpty())
        assertEquals(listOf("C"),seek("C"))
        assertEquals(listOf("up","up"),moves)
        moves.clear()
        assertEquals("target_missing",assertThrows(PhoneStop::class.java) { seek("E") }.reason)
        assertEquals(3,moves.size)
        moves.clear()
        pages = listOf("A","B","A")
        assertEquals("seek_stalled",assertThrows(PhoneStop::class.java) { seek("E") }.reason)
        assertEquals(2,moves.size)
        moves.clear()
        assertThrows(PhoneStop::class.java) {
            reader.seek("demo.app",PhoneStep("seek","C")) { ensurePhone(moves.isEmpty(),"phone_stopped") }
        }
        assertEquals(listOf("down"),moves)
    }

    @Test fun seekChecksExactApprovedPlanAndDoesNotProceedOnFailure() {
        val steps = plan.getJSONArray("steps")
        val first = steps.getJSONObject(0).put("op","seek").put("target","new")
        assertTrue(PhonePlan(plan).question.contains("向下查找（最多滚动3次）「new」"))
        approve()
        assertTrue(send(start).getBoolean("ok"))
        assertTrue(step(1).getBoolean("ok"))
        assertEquals(listOf("demo.app"),calls)
        assertFalse(step(1).getBoolean("ok"))
        steps.put(first)
        assertThrows(PhoneStop::class.java) { PhonePlan(plan) }
    }

    @Test fun horizontalScrollAndLongPressBindExactActions() {
        val steps = plan.getJSONArray("steps")
        steps.getJSONObject(0).put("op","long_press")
        steps.getJSONObject(1).put("op","scroll").put("target","left")
        assertTrue(PhonePlan(plan).question.contains("1. 长按「Search」\n2. 滚动「left」"))
        approve()
        steps.getJSONObject(0).put("op","tap")
        assertFalse(send(start).getBoolean("ok"))
        assertTrue(calls.isEmpty())
        steps.getJSONObject(1).put("target","diagonal")
        assertThrows(PhoneStop::class.java) { PhonePlan(plan) }
    }

    @Test fun revokeOnlyPendingMatchingGrantAndRetry() {
        val question = PhonePlan(plan).question
        approve()
        assertFalse(gate.revoke("perm_other123", question))
        assertFalse(gate.revoke(id, question+"!"))
        assertTrue(gate.busy())
        assertTrue(gate.revoke(id,question))
        assertFalse(gate.busy())
        assertEquals("approval_required",send(start).getString("error"))
        approve()
        assertTrue(send(start).getBoolean("ok"))
        assertFalse(gate.revoke(id,question))
        assertTrue(step(1).getBoolean("ok"))
        gate.stop()
        assertThrows(PhoneStop::class.java) { approve() }
    }

    @Test fun sensitiveValuesFailBeforeQuestionCreation() {
        val input = JSONObject().put("op","input").put("target","Search")
        val batch = JSONObject().put("app",app).put("mode","act").put("steps",org.json.JSONArray().put(input))
        for (value in listOf("mypassword","交易密码","验证码","银行","123","１２３","pin","foo@example.org","token")) {
            input.put("value",value)
            assertThrows(PhoneStop::class.java) { PhonePlan(batch) }
        }
        input.put("value","Bunny maps")
        assertTrue(PhonePlan(batch).question.contains("Bunny maps"))
    }

    @Test fun scanStormKeepsOneTrailingCheck() {
        val queue = ArrayDeque<Runnable>()
        val executor = java.util.concurrent.Executor { queue.add(it) }
        val scans = PhoneScans()
        var runs = 0
        fun submit() {
            scans.submit(executor) {
                if (++runs == 1) {
                    repeat(1000) { submit() }
                    assertTrue(queue.isEmpty())
                }
            }
        }
        repeat(100) { submit() }
        assertEquals(1,queue.size)
        queue.removeFirst().run()
        assertEquals(1,queue.size)
        queue.removeFirst().run()
        assertTrue(queue.isEmpty())
        assertEquals(2,runs)
    }

    @Test fun brokerRoutesOnlyApprovedLocalCommands() {
        val provider = NativeProvider("anthropic-messages","https://api.minimax.cn/anthropic/v1","fixture")
        val client = OkHttpClient()
        NativeModelBroker({_,_->provider},web=BunnyWeb(),phone={body,_,abort->
            gate.handle(body,{app},{surface},abort)
        }).use { broker ->
            fun call(body: JSONObject): JSONObject {
                val payload = JSONObject().put("providerId","p").put("modelId","m").put("web",body)
                val request = Request.Builder().url(broker.session.baseUrl+"/v1/model/stream")
                    .header("Authorization","Bearer ${broker.session.token}")
                    .post(payload.toString().toRequestBody("application/json".toMediaType())).build()
                client.newCall(request).execute().use {
                    assertEquals(200,it.code)
                    return JSONObject(it.body!!.string().lineSequence().first().removePrefix("data: ")).getJSONObject("web")
                }
            }
            assertEquals("demo.app",call(JSONObject().put("phone","status")).getString("app"))
            assertEquals("approval_required",call(start).getString("error"))
            approve()
            val key = call(start).getString("session")
            assertTrue(call(JSONObject().put("phone","step").put("session",key).put("index",1)).getBoolean("ok"))
            assertTrue(call(JSONObject().put("phone","end").put("session",key)).getBoolean("ok"))
            assertEquals(listOf("demo.app","Search"),calls)
        }
    }
    @Test fun cardIsExactAndOneUse() {
        assertEquals("Phone Use · demo.app · act\n1. 点击「Search」\n2. 等待「Result」\n本次将打开应用并向当前会话模型提供可见文字。只允许这一次？",
            PhonePlan(plan).question)
        assertFalse(send(start).getBoolean("ok"))
        approve()
        assertEquals(48,send(start).getJSONArray("screen").length())
        assertFalse(send(start).getBoolean("ok"))
        assertFalse(step(1,"unrelated").getBoolean("ok"))
        assertTrue(step(1).getBoolean("ok"))
        assertTrue(step(2).getBoolean("ok"))
        assertTrue(send(JSONObject("""{"phone":"end","session":"session1"}""")).getBoolean("ok"))
        assertEquals(1,closed)
        assertThrows(PhoneStop::class.java) { approve() }
        assertEquals(listOf("demo.app","Search","Result"),calls)
    }
    @Test fun changedPlanConsumesGrantWithoutStarting() {
        approve()
        plan.getJSONArray("steps").getJSONObject(0).put("target","changed")
        assertEquals("plan_changed",send(start).getString("error"))
        assertTrue(calls.isEmpty())
        assertFalse(gate.busy())
    }
    @Test fun evenObserveRequiresFreshApprovalEveryTime() {
        plan.put("mode","observe").put("steps",org.json.JSONArray())
        assertEquals("approval_required",send(start).getString("error"))
        assertTrue(calls.isEmpty())
        approve()
        assertTrue(send(start).getBoolean("ok"))
        assertTrue(send(JSONObject().put("phone","end").put("session","session1")).getBoolean("ok"))
        assertEquals("approval_required",send(start).getString("error"))
        assertThrows(PhoneStop::class.java) { approve() }
        assertEquals(1,calls.size)
    }
    @Test fun blockingWhileGrantPendingStopsBeforeAppLaunch() {
        approve()
        app = null
        assertFalse(send(start).getBoolean("ok"))
        assertTrue(calls.isEmpty())
        assertFalse(gate.busy())
    }
    @Test fun staleGrant() {
        approve()
        time=31_000
        assertFalse(send(start).getBoolean("ok"))
        assertTrue(calls.isEmpty())
    }
    @Test fun competingApprovalsHaveOneWinnerAndNoWaitingQueue() {
        val ready = java.util.concurrent.CyclicBarrier(8)
        val workers = java.util.concurrent.Executors.newFixedThreadPool(8)
        val question = PhonePlan(plan).question
        try {
            val results = (1..8).map { index ->
                workers.submit<String> {
                    ready.await(5, java.util.concurrent.TimeUnit.SECONDS)
                    val key = "perm_session0$index"
                    try {
                        gate.approve(key,question,app!!)
                        key
                    } catch (error: PhoneStop) { error.reason }
                }
            }.map { it.get(6,java.util.concurrent.TimeUnit.SECONDS) }
            assertEquals(7,results.count { it=="phone_busy" })
            val status = JSONObject().put("phone","status")
            assertTrue(send(status).getBoolean("busy"))
            assertFalse(send(status).has("app"))
            val winner = results.single { it!="phone_busy" }
            assertTrue(send(start.put("approval",winner)).getBoolean("ok"))
            assertEquals("phone_busy",send(start).getString("error"))
            assertFalse(send(JSONObject().put("phone","end").put("session","other")).getBoolean("ok"))
            assertFalse(step(1,"other").getBoolean("ok"))
            assertTrue(step(1).getBoolean("ok"))
            assertTrue(send(JSONObject().put("phone","end").put("session","session1")).getBoolean("ok"))
            assertEquals("demo.app",send(status).getString("app"))
            assertEquals("approval_required",send(start).getString("error"))
            approve()
            assertTrue(send(start).getBoolean("ok"))
        } finally { workers.shutdownNow() }
    }
    @Test fun lateStopFromAnOldOverlayCannotCancelAnotherOwner() {
        approve()
        send(start)
        gate.stop(surface)
        gate.approve("perm_newtask01",PhonePlan(plan).question,app!!)
        val next = object : PhoneSurface by surface {}
        assertTrue(gate.handle(start.put("approval","perm_newtask01"),{app},{next},{false}).getBoolean("ok"))
        gate.stop(surface)
        assertTrue(step(1).getBoolean("ok"))
        gate.stop(next)
        assertFalse(step(2).getBoolean("ok"))
    }
    @Test fun busyDeviceRejectsASecondTask() {
        approve()
        send(start)
        assertThrows(PhoneStop::class.java) { gate.approve("perm_abcdefgh",PhonePlan(plan).question,app!!) }
        assertTrue(step(1).getBoolean("ok"))
    }
    @Test fun taskMaySkipButCannotRepeatOrGoBack() {
        plan.put("mode","task").put("goal","Inspect")
        approve()
        send(start)
        assertTrue(step(2).getBoolean("ok"))
        assertFalse(step(1).getBoolean("ok"))
        assertEquals(listOf("demo.app","Result"),calls)
        assertEquals(1,closed)
    }
    @Test fun reobserveIsBoundedAndOwned() {
        plan.put("mode","task").put("goal","Inspect")
        approve()
        send(start)
        step(1)
        val inspect = JSONObject("""{"phone":"inspect","session":"session1"}""")
        repeat(2) { assertEquals("new",send(inspect).getJSONArray("screen").getString(0)) }
        assertFalse(send(inspect).getBoolean("ok"))
        assertEquals(1,closed)
    }
    @Test fun ordinaryPlanCannotSkip() {
        approve()
        send(start)
        assertFalse(step(2).getBoolean("ok"))
        assertFalse(step(1).getBoolean("ok"))
        assertEquals(1,calls.size)
    }
    @Test fun stopInvalidatesSession() {
        approve()
        send(start)
        gate.stop()
        assertFalse(step(1).getBoolean("ok"))
        assertEquals(1,closed)
    }
    @Test fun changedAppInvalidatesSession() {
        approve()
        send(start)
        app="other.app"
        assertFalse(step(1).getBoolean("ok"))
        assertEquals(1,closed)
    }
    @Test fun deadlineClosesOverlay() {
        approve()
        send(start)
        time=60_000
        gate.expire()
        assertFalse(step(1).getBoolean("ok"))
        assertEquals(1,closed)
    }
    @Test fun failedActionStopsRemainder() {
        plan.getJSONArray("steps").getJSONObject(0).put("target","blocked")
        approve()
        send(start)
        assertEquals("target_missing",step(1).getString("error"))
        assertFalse(step(2).getBoolean("ok"))
        assertEquals(1,closed)
    }
    @Test fun cancellationBeforeDispatch() {
        approve()
        send(start)
        cancelled=true
        assertFalse(step(1).getBoolean("ok"))
        assertEquals(1,calls.size)
    }
    @Test fun rejectsExtraFieldsAndAmbiguousText() {
        val action=plan.getJSONArray("steps").getJSONObject(0)
        action.put("value","unexpected")
        assertThrows(PhoneStop::class.java) { PhonePlan(plan) }
        action.remove("value")
        for (target in listOf("x\ny","x」","x\u202ey"," x","", "x".repeat(73))) {
            action.put("target",target)
            assertThrows(PhoneStop::class.java) { PhonePlan(plan) }
        }
    }
}

class PhoneSafetyTest {
    @Test fun blockingCurrentTargetRevokesItsSelectionAndRequiresReselection() {
        val first = PhoneRestrictions(emptySet(),"org.app.reader")
        val other = first.change("org.app.maps",true)
        assertEquals(first.selected,other.selected)
        val stopped = other.change("org.app.reader",true)
        assertNull(stopped.selected)
        assertEquals(setOf("org.app.reader","org.app.maps"),stopped.blocked)
        val restored = stopped.change("org.app.reader",false)
        assertNull(restored.selected)
        assertEquals(setOf("org.app.maps"),restored.blocked)
        assertTrue(first.blocked.isEmpty())
    }

    @Test fun userCannotUnblockMandatoryRestrictions() {
        for (app in listOf("com.android.settings","com.android.systemui","com.icbc","com.chinamworld.main",
            "com.unionpay","com.google.android.apps.authenticator2","com.chase.sig.android","com.bitwarden.android")) {
            val state = PhoneRestrictions(setOf(app),null).change(app,false)
            assertTrue(state.blocked.isEmpty())
            assertFalse(app,PhoneSafety.allowed(app,"Demo","Demo"))
        }
    }
    @Test fun ordinaryAppsCanBeSelectedButSensitiveLabelsStayLocked() {
        assertTrue(PhoneSafety.allowed("com.tencent.mm","微信","微信"))
        assertTrue(PhoneSafety.allowed("org.sample.maps","地图","Maps"))
        assertFalse(PhoneSafety.allowed("org.sample.maps","地图","手机银行"))
        assertFalse(PhoneSafety.allowed("not a package","Demo","Demo"))
        val clock = "com.android.deskclock"
        assertTrue(PhoneSafety.allowed(clock,"时钟","Clock"))
        for (app in listOf("com.icbc","com.chinamworld.main","com.eg.android.AlipayGphone",
            "com.brokerage.app","unknown.wallet","com.android.deskclock.wallet")) {
            assertFalse(PhoneSafety.allowed(app,"Clock","Clock"))
        }
        for (label in listOf("手机銀行","支 付宝","证券交易","信用卡","投資銀行","钱包","理财",
            "BＡＮＫ", "Wallet", "Investment", "Broker", "PaY\u200Bment", "Financial")) {
            assertFalse(label,PhoneSafety.allowed(clock,label,"Clock"))
            assertFalse(label,PhoneSafety.allowed(clock,"Clock",label))
        }
    }
    @Test fun sensitiveControlsAndDisguisedIdsFailClosed() {
        for (name in listOf("用户 登 录","賬戶","驗證碼","一次性密码","用戶名","手机号","sign_in",
            "Sign-up","otp_input","userName","passWordField","PIN","user_id","p a s s c o d e","2FA","信用卡")) {
            assertTrue(name,PhoneSafety.protected(name))
            val plan = JSONObject("""{"app":"demo.app","mode":"act","steps":[{"op":"tap","target":"$name"}]}""")
            assertEquals("protected_screen",assertThrows(PhoneStop::class.java) { PhonePlan(plan) }.reason)
        }
        assertFalse(PhoneSafety.protected("Shopping list"))
        assertFalse(PhoneSafety.protected("Start timer"))
    }
    @Test fun protectedInputsEvenWithoutPasswordFlag() {
        for (type in listOf(0x81,0x91,0xe1,0x12,0x21,0xd1,3,0x80081)) {
            assertTrue(PhoneSafety.protectedInput(false,type))
        }
        assertTrue(PhoneSafety.protectedInput(true,1))
        assertFalse(PhoneSafety.protectedInput(false,1))
        assertFalse(PhoneSafety.protectedInput(false,2))
    }
    @Test fun markerStaysInTargetAndIndicatesFingerMotion() {
        fun travel(op: String, target: String, height: Float) = PhoneTrace.travel(PhoneStep(op,target),height,2f)
        assertEquals(-56f,travel("scroll","right",100f),.01f)
        assertEquals(56f,travel("scroll","left",100f),.01f)
        assertEquals(0f,travel("tap","ok",48f),0f)
        assertEquals(-56f,travel("scroll","down",100f),.01f)
        assertEquals(56f,travel("scroll","up",100f),.01f)
        assertEquals(-360f,travel("scroll","down",3000f),.01f)
    }
}
