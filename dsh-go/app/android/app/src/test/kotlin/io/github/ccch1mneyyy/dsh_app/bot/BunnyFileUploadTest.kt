// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import io.github.ccch1mneyyy.dsh_app.isolation.ModelRequestWire
import io.github.ccch1mneyyy.dsh_app.model.ModelBrokerCode
import io.github.ccch1mneyyy.dsh_app.model.ModelBrokerFailure
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class BunnyFileUploadTest {
    private fun target(base: String) = BunnyFileUploadTarget(base, "unit-key")

    @Test fun endpointOnlyLeavesForMinimaxHosts() {
        assertEquals("https://api.minimax.cn/v1/files/upload", target("https://api.minimax.cn/v1").uploadEndpoint())
        assertEquals("https://api.minimax.io/v1/files/upload", target("https://api.minimax.io/anthropic").uploadEndpoint())
        assertEquals("https://minimax.cn/v1/files/upload", target("https://minimax.cn").uploadEndpoint())
        for (base in listOf("http://api.minimax.cn/v1", "https://user:pass@api.minimax.cn/v1",
            "https://api.minimax.cn/v1?x=1", "https://api.minimax.cn/v1#f", "https://evilminimax.cn",
            "https://api.minimax.cn.evil.com", "https://api.minimax.cn:8443/v1", "https://elsewhere.example/v1",
            "not a url")) {
            try { target(base).uploadEndpoint(); fail("accepted $base") }
            catch (failure: ModelBrokerFailure) { assertEquals(ModelBrokerCode.INVALID_ENDPOINT, failure.code) }
        }
    }

    @Test fun helpersValidateVideoNamesAndFileId() {
        assertEquals("video/mp4", bunnyVideoMime("clip.MP4"))
        assertEquals("video/quicktime", bunnyVideoMime("a.mov"))
        assertEquals("video/x-msvideo", bunnyVideoMime("a.avi"))
        assertEquals("video/x-matroska", bunnyVideoMime("a.mkv"))
        assertNull(bunnyVideoMime("a.txt"))
        assertEquals("clip.mp4", bunnyCleanUploadName(" clip.mp4 "))
        for (bad in listOf("", "a/b.mp4", "a\b.mp4", "a\"b.mp4", "a\nb.mp4", ".".repeat(201))) {
            try { bunnyCleanUploadName(bad); fail("accepted $bad") } catch (_: IllegalArgumentException) { }
        }
        assertEquals("file-123_abc.X", bunnyUploadFileId("""{"file":{"file_id":"file-123_abc.X"},"base_resp":{"status_code":0}}"""))
        for (bad in listOf("""{"base_resp":{"status_code":1004}}""", """{"file":{"file_id":"../x"}}""", "not-json")) {
            try { bunnyUploadFileId(bad); fail("accepted $bad") } catch (error: IllegalArgumentException) {
                assertEquals(if (bad.contains("1004")) "upload_rejected" else "upload_invalid_response", error.message)
            }
        }
    }

    @Test fun modelWireKeepsBoundedTwentyMiBRequest() {
        assertEquals(20 * 1024 * 1024, ModelRequestWire.MAX_BODY_BYTES)
        assertTrue(ModelRequestWire.MAX_BODY_BYTES <= 32 * 1024 * 1024)
    }
}
