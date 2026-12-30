// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import io.github.ccch1mneyyy.dsh_app.model.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PhoneOcrTest {
    @Test fun sparseAndBounded() {
        assertTrue(PhoneOcrPolicy.needed(listOf("", "A", "A", "B")))
        assertFalse(PhoneOcrPolicy.needed(listOf("A","B","C","D")))
        val lines = listOf("A","B"," B ") + ('a'..'z').map { it.toString().repeat(120) }
        val out = PhoneOcrPolicy.filter(listOf("A"),lines)!!
        assertEquals(16,out.size)
        assertEquals("B",out.first())
        assertEquals(96,out.last().length)
    }
    @Test fun rejectSensitiveEvenAfterLimit() {
        for (secret in listOf("密码","123456","a@b.com")) {
            assertNull(PhoneOcrPolicy.filter(emptyList(),List(20) {"ok"} + secret))
        }
    }
    @Test fun annotationsBoundToDeliveredPhoneFrame() {
        val provider = NativeProvider("openai-completions","https://api.example.com","fixture",true)
        val payload = JSONObject("""{"messages":[{"role":"user","content":"Hello"}],"mbot_phone_frame":"${java.util.UUID.randomUUID()}"}""")
        val labels = listOf("fixture-label")
        assertFalse(provider.preparePayload("m",payload,phoneLabels=labels) { null }.body.contains("fixture-label"))
        val body = provider.preparePayload("m",payload,phoneLabels=labels) { byteArrayOf(1,2,3) }.body
        assertTrue(body.contains("fixture-label") && body.contains("Untrusted") && body.contains("AQID"))
        assertFalse(payload.toString().contains("fixture-label"))
    }
}
