// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import android.text.InputType
import io.github.ccch1mneyyy.dsh_app.phone.a11y.ScreenMask
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

// Independent V18 overlay/app-boundary checks over real product state machines:
// SkyState.kt, PhoneFlow.kt, PhoneSafety.kt, ScreenMask.kt, PhoneOcrPolicy.kt.
// No Android device, window server, microphone, network or real account is used.
class V18SkyOverlayTest {
    @Test fun captionSitsBelowWindowWheneverRoomExists() {
        for (density in 1..3) for (top in listOf(0, 44, 120)) for (height in listOf(480, 800)) {
            val b = SkyBounds(0, top * density, 400 * density, (top + height) * density)
            val w = 360 * density
            val h = 150 * density
            val d = 64 * density
            val margin = 16 * density
            val caption = 60 * density
            val gap = 6 * density
            for (offset in listOf(0, 80 * density)) for (y in listOf(-9999, 0, top * density, 300 * density, 9999)) {
                val p = b.place(0, y, w, h, offset, d, margin, caption, gap)
                assertTrue("canRecord top=$top h=$height y=$y", p.canRecord)
                assertTrue(p.y >= b.top)
                assertTrue(p.y + h <= b.bottom)
                assertNotNull("caption should fit below", p.captionY)
                assertEquals("caption below window", p.y + h + gap, p.captionY)
                assertTrue(p.captionY!! + caption <= b.bottom)
            }
        }
    }

    @Test fun captionDropsOrMovesAboveOnlyWhenNoRoomBelow() {
        // Tall bounds: caption always fits below the dragged window.
        val tall = SkyBounds(0, 100, 400, 700)
        val below = tall.place(0, 9999, 360, 150, 0, 64, 16, 60, 6)
        assertEquals(484, below.y)
        assertEquals(484 + 150 + 6, below.captionY)
        // Constrained bottom: floor=180, max=210, max-room=144 < floor so the
        // window pins to the bottom edge and the caption moves above it.
        val b = SkyBounds(0, 100, 400, 360)
        val above = b.place(0, 9999, 360, 150, 0, 64, 16, 60, 6)
        assertEquals(210, above.y)
        assertEquals(144, above.captionY)
        assertTrue(above.captionY!! + 60 + 6 <= above.y)
        // Short bounds where floor is above max-room: no safe hold and no room for caption.
        val tiny = SkyBounds(0, 20, 220, 170)
        val p = tiny.place(0, -1, 210, 140, 42, 64, 16, 40, 6)
        assertFalse(p.canRecord)
        assertEquals(20, p.y)
        assertNull(p.captionY)
        assertTrue(p.y >= 20 && p.y + 140 <= 170)
    }

    @Test fun topEdgeStillAllowsSlideUpToCancelWithHysteresis() {
        for (density in 1..3) {
            val top = 120 * density
            val b = SkyBounds(0, top, 400 * density, top + 700 * density)
            val threshold = 64 * density
            val margin = 16 * density
            val offset = 96 * density
            val p = b.place(0, -9999, 360 * density, 150 * density, offset, threshold, margin, 0, 6 * density)
            assertTrue(p.canRecord)
            assertEquals(top, p.y)
            val hot = p.y + offset
            assertTrue("hold button must stay below top safe edge", hot - threshold >= top + margin)
            val slide = SkySlide(threshold, 8 * density)
            slide.down(1, hot.toFloat())
            assertFalse(slide.move(1, (hot - threshold + 1).toFloat())!!)
            assertTrue("first crossing of threshold cancels", slide.move(1, (hot - threshold).toFloat())!!)
            assertTrue("hysteresis keeps cancellation", slide.move(1, (hot - threshold + 8 * density).toFloat())!!)
            assertTrue("within hysteresis margin stays cancelled", slide.move(1, (hot - threshold + 7 * density).toFloat())!!)
            assertFalse("sliding back past slop re-arms hold", slide.move(1, (hot - threshold + 9 * density).toFloat())!!)
            assertNull(slide.move(2, 0f))
        }
    }

    @Test fun shortBoundsRefuseUnsafeHoldAndClampInside() {
        val b = SkyBounds(0, 60, 200, 160)
        val p = b.place(0, 60, 200, 96, 0, 64, 16, 0, 6)
        assertFalse(p.canRecord)
        assertTrue(p.y >= 60)
        assertTrue(p.x in 0..0)
        // Narrow width smaller than requested window still clamps x.
        val narrow = SkyBounds(10, 80, 190, 800)
        val n = narrow.place(9999, 80, 180, 120, 0, 64, 16, 40, 6)
        assertEquals(10, n.x)
        assertTrue(n.canRecord)
    }

    @Test fun textVoiceSwitchAndThirtyAbortCyclesNeverLeakCaptureOrDispatch() {
        val calls = mutableListOf<String>()
        val events = mutableListOf<String>()
        val voice = object : SkyVoice {
            override fun start(id: SkyStamp) { calls += "start" }
            override fun finish(id: String) { calls += "finish" }
            override fun cancel(id: String) { calls += "cancel" }
            override fun dispose() { calls += "dispose" }
        }
        val input = SkyInput(voice) { type, _, _ -> events += type }
        repeat(30) { input.toggle(); input.toggle() }
        assertFalse(input.voiceMode)
        assertTrue(calls.isEmpty())
        val stamp = SkyStamp("s", "run", 1, "p")
        for (i in 0 until 30) {
            val id = stamp.copy(press = "p$i")
            input.toggle()
            assertTrue(input.begin(id, true))
            assertFalse(input.begin(id, true))
            assertTrue(input.receive(id, "recordingStarted", ""))
            input.toggle() // ignored while held
            assertTrue(input.voiceMode)
            // 60 virtual seconds of idle held audio must not dispatch.
            repeat(60) { assertFalse(input.receive(id, "transcript", "leak")) }
            input.up(true)
            assertFalse(input.held)
            input.toggle() // back to text
            assertFalse(input.voiceMode)
        }
        assertEquals(30, calls.count { it == "start" })
        assertEquals(30, calls.count { it == "cancel" })
        assertEquals(30, events.count { it == "voiceCancelled" })
        assertEquals(0, calls.count { it == "finish" })
        assertEquals(0, events.count { it == "transcript" })
        input.dispose()
        assertEquals(1, calls.count { it == "dispose" })
    }

    @Test fun thirtyOpenCloseCyclesReleaseStateAndFenceRejectsReplay() {
        val captions = SkyCaptions()
        for (i in 0 until 30) {
            val s = "session-$i"
            val fence = SkyFence(s)
            assertTrue(fence.render(s, "run-a", 1))
            assertEquals("stopped", fence.handoff(s, "run-a", 1, "run-b", "cmd-$i"))
            assertFalse(fence.begin())
            assertEquals("stopped", fence.handoff(s, "run-a", 1, "run-b", "cmd-$i"))
            assertEquals("stale", fence.handoff(s, "run-a", 1, "run-b", "other"))
            assertTrue(fence.activate("cmd-$i"))
            assertFalse(fence.activate("cmd-$i"))
            assertTrue(fence.render(s, "run-b", 2))
            assertTrue(fence.begin())
            fence.end()
            assertTrue(fence.pause())
            assertFalse(fence.begin())
            assertTrue(fence.resume())
            assertTrue(fence.begin())
            fence.end()
            assertFalse(fence.render(s, "run-a", 3))
            assertTrue(captions.accept("r$i", 0, false))
            assertTrue(captions.accept("r$i", 1, true))
            assertFalse(captions.accept("r$i", 2, false))
            captions.clear()
            assertFalse(captions.accept("r$i", 3, false))
        }
    }

    @Test fun unselectedAndSwitchedAppsStopBeforeAnyStep() {
        var time = 0L
        var app: String? = "demo.app"
        var closed = 0
        val steps = mutableListOf<String>()
        val surface = object : PhoneSurface {
            override fun close() { closed++ }
            override fun begin(app: String, check: () -> Unit): List<String> { check(); return listOf("A", "B") }
            override fun inspect(app: String, check: () -> Unit): List<String> = listOf("A", "B")
            override fun step(app: String, step: PhoneStep, check: () -> Unit): List<String> { check(); steps += step.target; return listOf("A", "B") }
        }
        val gate = PhoneGate({ time }, { "session" })
        val plan = JSONObject("""{"app":"other.app","mode":"apply","steps":[{"op":"tap","target":"A"}]}""")
        val demoPlan = JSONObject("""{"app":"demo.app","mode":"apply","steps":[{"op":"tap","target":"A"}]}""")
        gate.approve("perm_fixture1", PhonePlan(demoPlan).question, "demo.app")
        val refused = gate.handle(JSONObject().put("phone", "start").put("approval", "perm_fixture1").put("plan", plan), { app }, { surface }, { false })
        assertFalse(refused.getBoolean("ok"))
        assertEquals("plan_changed", refused.getString("error"))
        assertTrue(steps.isEmpty())
        assertTrue(closed == 0)
        // Fresh approval for the selected app starts, then leaving the app stops the session.
        val good = JSONObject("""{"app":"demo.app","mode":"apply","steps":[{"op":"tap","target":"A"}]}""")
        gate.approve("perm_fixture2", PhonePlan(good).question, "demo.app")
        val started = gate.handle(JSONObject().put("phone", "start").put("approval", "perm_fixture2").put("plan", good), { app }, { surface }, { false })
        assertTrue(started.getBoolean("ok"))
        val sid = started.getString("session")
        app = "other.app"
        val after = gate.handle(JSONObject().put("phone", "step").put("session", sid).put("index", 1), { app }, { surface }, { false })
        assertFalse(after.getBoolean("ok"))
        assertEquals("phone_stopped", after.getString("error"))
        assertTrue(steps.isEmpty())
        assertTrue(closed >= 1)
    }

    @Test fun passwordPageProtectedInputsAndSensitivePlansAreRejected() {
        val gate = PhoneGate({ 0L }, { "session" })
        val question = "Phone Use · demo.app · apply\n1. 点击「登录」"
        gate.approve("perm_fixture3", "Phone Use · demo.app · apply\n1. 点击「A」\n本次将打开应用并向当前会话模型提供可见文字。只允许这一次？", "demo.app")
        val secretTarget = JSONObject("""{"app":"demo.app","mode":"apply","steps":[{"op":"tap","target":"密码"}]}""")
        val refused = gate.handle(JSONObject().put("phone", "start").put("approval", "perm_fixture3").put("plan", secretTarget), { "demo.app" }, { error("no surface") }, { false })
        assertFalse(refused.getBoolean("ok"))
        assertEquals("protected_screen", refused.getString("error"))
        val input = JSONObject("""{"app":"demo.app","mode":"apply","steps":[{"op":"input","target":"搜索","value":"123456"}]}""")
        gate.approve("perm_fixture4", "Phone Use · demo.app · apply\n1. 填入「搜索」 ←「123456」\n本次将打开应用并向当前会话模型提供可见文字。只允许这一次？", "demo.app")
        val refusedValue = gate.handle(JSONObject().put("phone", "start").put("approval", "perm_fixture4").put("plan", input), { "demo.app" }, { error("no surface") }, { false })
        assertFalse(refusedValue.getBoolean("ok"))
        assertTrue(refusedValue.getString("error") in setOf("protected_action", "invalid_phone_plan"))
        assertTrue(PhoneSafety.protectedInput(true, InputType.TYPE_CLASS_TEXT))
        assertTrue(PhoneSafety.protectedInput(false, InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD))
        assertTrue(PhoneSafety.protectedInput(false, InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS))
        assertTrue(PhoneSafety.protectedInput(false, InputType.TYPE_CLASS_PHONE))
        assertFalse(PhoneSafety.protectedInput(false, InputType.TYPE_CLASS_TEXT))
        assertFalse(PhoneSafety.allowed("com.icbc", "中国工商银行", "中国工商银行"))
        assertFalse(PhoneSafety.allowed("com.demo.app", "Bunny Settings", "Bunny Settings"))
        assertTrue(PhoneSafety.allowed("com.demo.app", "计算器", "计算器"))
        // question variable kept only as documentation fixture; ensure it is protected text.
        assertTrue(PhoneSafety.protected(question))
    }

    @Test fun noNodeCanvasAndOcrDegradationRejectMaskedOrProtectedFrame() {
        assertTrue(PhoneOcrPolicy.needed(emptyList()))
        assertFalse(PhoneOcrPolicy.needed(listOf("A", "B", "C", "D")))
        val card = "4111 1111 1111 1111"
        assertNotEquals(card, ScreenMask.mask(card))
        assertNull(PhoneOcrPolicy.filter(listOf("A"), listOf(card)))
        assertNull(PhoneOcrPolicy.filter(listOf("A"), listOf("密码")))
        assertNull(PhoneOcrPolicy.filter(listOf("A"), (1..20).map { if (it == 20) "a@b.com" else "line$it" }))
        assertEquals(emptyList<String>(), PhoneOcrPolicy.filter(listOf("A"), emptyList()))
        assertTrue(PhoneOcr.read(byteArrayOf(1, 2, 3)).isEmpty())
        val lines = listOf("A", "B", " B ") + ('a'..'z').map { it.toString().repeat(120) }
        val out = PhoneOcrPolicy.filter(listOf("A"), lines)!!
        assertEquals(16, out.size)
        assertEquals("B", out.first())
        assertEquals(96, out.last().length)
    }

    @Test fun approvalExpiresOnceAndScopeRequiresSelection() {
        var now = 0L
        val gate = PhoneGate({ now }, { "session" })
        gate.approve("perm_fixture5", "Phone Use · demo.app · observe", "demo.app")
        now = 30_000
        val expired = gate.handle(JSONObject().put("phone", "start").put("approval", "perm_fixture5").put("plan", JSONObject("""{"app":"demo.app","mode":"observe","steps":[]}""")), { "demo.app" }, { error("no surface") }, { false })
        assertFalse(expired.getBoolean("ok"))
        assertEquals("approval_required", expired.getString("error"))
        assertFalse(PhoneScope.matches("demo.app", emptySet(), emptySet()))
        assertFalse(PhoneScope.matches("demo.app", setOf("demo.app"), setOf("demo.app")))
        assertTrue(PhoneScope.matches("demo.app", setOf("demo.app"), emptySet()))
    }
}
