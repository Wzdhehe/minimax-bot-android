// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import io.github.ccch1mneyyy.dsh_app.model.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class BrowserPayloadTest {
    @Test fun imageWorksForAllFormatsAndNeverUsesPhoneCapture() {
        for(format in listOf("openai-completions","openai-responses","anthropic-messages","google-generative-ai")) {
            val provider=NativeProvider(format,"https://fixture.example","fixture",true)
            val key=when(format) {
                "google-generative-ai" -> "contents"
                "openai-responses" -> "input"
                else -> "messages"
            }
            val parts=if(key=="contents") "parts" else "content"
            val payload=JSONObject("""{"$key":[{"role":"user","$parts":[{"text":"original"}]}]}""")
            if(format=="anthropic-messages") payload.put("max_tokens",64)
            val ref=java.util.UUID.randomUUID().toString()
            payload.put("mbot_browser_frame",ref)
            val bytes=byteArrayOf(1,2,3)
            val request=provider.preparePayload("m",payload,browserCapture={ assertEquals(ref,it); bytes }) {
                error("unexpected phone callback")
            }
            assertTrue(bytes.all { it.toInt()==0 })
            assertFalse(request.body.contains(ref))
            assertFalse(request.body.contains("mbot_browser_frame"))
            assertTrue(request.body.contains("AQID"))
            assertTrue(request.body.contains("original"))
            assertThrows(ModelBrokerFailure::class.java) { provider.preparePayload("m",payload,browserCapture={null}) }
            payload.put("mbot_phone_frame",ref)
            var calls=0
            assertThrows(ModelBrokerFailure::class.java) {
                provider.preparePayload("m",payload,browserCapture={calls++; bytes}) { calls++; bytes }
            }
            assertEquals(0,calls)
        }
    }
}
