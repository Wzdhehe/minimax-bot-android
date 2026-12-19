// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import io.github.ccch1mneyyy.dsh_app.model.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PhoneScreenshotTest {
    private val target = "p / m"
    private val pkg = "demo.app"
    private var time = 0L
    private val gate = PhoneGate({time}) { "session" }
    private var calls = 0
    private var closed = 0
    private var interrupt = false
    private val surface = object : PhoneSurface {
        override fun begin(app: String, check: () -> Unit) = listOf("Search")
        override fun inspect(app: String, check: () -> Unit) = listOf("Results")
        override fun step(app: String, step: PhoneStep, check: () -> Unit) = listOf("Results")
        override fun screenshot(app: String, check: () -> Unit): ByteArray {
            calls++
            if (interrupt) gate.stop()
            return byteArrayOf(1,2,3)
        }
        override fun close() { closed++ }
    }
    private fun command(web: JSONObject, model: String? = target) =
        gate.handle(web,{pkg},{surface},{false},model)
    private fun start(mode: String = "observe", vision: Boolean = true, actual: String? = target,
                      approveVision: Boolean = vision): JSONObject {
        val p = JSONObject("""{"app":"demo.app","steps":[],"mode":"$mode"}""")
        if (mode!="observe") p.getJSONArray("steps").put(JSONObject("""{"op":"tap","target":"Search"}"""))
        if (mode=="task") p.put("goal","Find")
        if (approveVision) p.put("vision",target)
        val question = PhonePlan(p).question
        assertEquals(approveVision,question.contains("窗口截图发送给 p / m"))
        gate.approve("perm_12345678",question,pkg)
        if (vision) p.put("vision",target) else p.remove("vision")
        return command(JSONObject().put("phone","start").put("approval","perm_12345678").put("plan",p),actual)
    }
    private fun capture(ref: String, model: String = target) = gate.capture(ref,model,{pkg},{false})
    private fun step() = command(JSONObject("""{"phone":"step","session":"session","index":1}"""))
    @Test fun explicitInputRequired() {
        fun supports(modes: List<String>, enabled: Boolean = true) = GuestModelSettings.parse(listOf("m"),listOf(
            mapOf("modelId" to "m","enabled" to enabled,"modalities" to mapOf("input" to modes))
        )).single().supportsImageInput
        assertTrue(supports(listOf("text","image")))
        assertFalse(supports(listOf("video","audio")))
        assertFalse(supports(listOf("image"),false))
        assertFalse(GuestModelSettings.parse(listOf("m"),null).single().supportsImageInput)
    }
    @Test fun textOnlyDoesNotIssueFrame() {
        assertFalse(start(vision=false).has("frame"))
        assertEquals(0,calls)
    }
    @Test fun imageCannotBeAddedAfterApproval() {
        assertEquals("plan_changed",start(approveVision=false).getString("error"))
        assertEquals(0,calls)
    }
    @Test fun modelChangeBeforeLaunchStopsPlan() {
        assertEquals("model_changed",start(actual="p / other").getString("error"))
        assertEquals(0,calls)
    }
    @Test fun observeFrameOneUseOnlyForApprovedModel() {
        val frame = start().getString("frame")
        assertThrows(PhoneStop::class.java) { capture(frame,"other / m") }
        assertEquals(0,calls)
        assertArrayEquals(byteArrayOf(1,2,3),capture(frame))
        assertThrows(PhoneStop::class.java) { capture(frame) }
        assertEquals(1,calls)
        assertEquals(1,closed)
    }
    @Test fun stoppingBeforeCaptureRevokesReference() {
        val frame = start().getString("frame")
        gate.stop()
        assertThrows(PhoneStop::class.java) { capture(frame) }
        assertEquals(0,calls)
    }
    @Test fun stoppingDuringCaptureDiscardsPixels() {
        interrupt = true
        val frame = start().getString("frame")
        assertThrows(PhoneStop::class.java) { capture(frame) }
        assertFalse(gate.busy())
    }
    @Test fun expiredFramesNeverCapture() {
        val frame = start().getString("frame")
        time = 60_000
        assertThrows(PhoneStop::class.java) { capture(frame) }
        assertEquals(0,calls)
    }
    @Test fun batchOnlyOffersFinalResult() {
        assertFalse(start("apply").has("frame"))
        capture(step().getString("frame"))
        assertEquals(1,calls)
    }
    @Test fun plannerCanRefreshUnderOneGrantButNotReplayFrames() {
        val first = start("task").getString("frame")
        capture(first)
        assertThrows(PhoneStop::class.java) { capture(first) }
        assertFalse(step().has("frame"))
        val second = command(JSONObject("""{"phone":"inspect","session":"session"}""")).getString("frame")
        assertNotEquals(first,second)
        capture(second)
        assertEquals(2,calls)
        assertTrue(gate.busy())
        gate.stop()
    }
    @Test fun nativeRequestAttachesOnceForAllFormatsAndPreservesExistingParts() {
        for (format in listOf("openai-completions","openai-responses","anthropic-messages","google-generative-ai")) {
            val provider = NativeProvider(format,"https://api.example.com","fixture",true)
            val key = when (format) {
                "google-generative-ai" -> "contents"
                "openai-responses" -> "input"
                else -> "messages"
            }
            val content = if (key=="contents") "parts" else "content"
            val payload = JSONObject("""{"$key":[{"role":"user","$content":[{"text":"original"}]}]}""")
            if (format=="anthropic-messages") payload.put("max_tokens",100)
            val ref = java.util.UUID.randomUUID().toString()
            payload.put("mbot_phone_frame",ref)
            val bytes = byteArrayOf(1,2,3)
            val request = provider.preparePayload("m",payload) { assertEquals(ref,it); bytes }
            assertTrue(bytes.all { it==0.toByte() })
            val body = JSONObject(request.body)
            assertFalse(body.has("mbot_phone_frame"))
            assertFalse(body.toString().contains(ref))
            val parts = body.getJSONArray(key).getJSONObject(0).getJSONArray(content)
            assertEquals("original",parts.getJSONObject(0).getString("text"))
            val image = parts.getJSONObject(1)
            assertTrue(image.toString().contains("AQID"))
            when (format) {
                "google-generative-ai" -> assertTrue(image.has("inlineData"))
                "anthropic-messages" -> assertEquals("image",image.getString("type"))
                "openai-responses" -> assertEquals("input_image",image.getString("type"))
                else -> assertEquals("image_url",image.getString("type"))
            }
            assertFalse(payload.toString().contains("AQID"))
        }
    }
    @Test fun textModelRejectsReferenceBeforeCapture() {
        val provider = NativeProvider("openai-completions","https://api.example.com","fixture")
        val payload = JSONObject("""{"messages":[{"role":"user","content":"Hello"}],"mbot_phone_frame":"${java.util.UUID.randomUUID()}"}""")
        assertThrows(ModelBrokerFailure::class.java) { provider.preparePayload("m",payload) { calls++; null } }
        assertEquals(0,calls)
    }
    @Test fun normalizedWindowHit() {
        val p = PhonePoint(500,250)
        assertTrue(p.hits(1080,2400,540,600,640,700))
        assertTrue(p.hits(540,1200,270,300,320,350))
        assertFalse(p.hits(1080,2400,0,0,540,600))
        assertFalse(p.hits(1080,2400,540,601,640,700))
    }
    @Test fun invalidPointsStop() {
        assertThrows(PhoneStop::class.java) { PhonePoint(-1,0) }
        assertThrows(PhoneStop::class.java) { PhonePoint(0,1000) }
    }
}
