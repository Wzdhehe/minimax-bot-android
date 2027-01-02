// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import io.github.ccch1mneyyy.dsh_app.model.AddressBlocked
import io.github.ccch1mneyyy.dsh_app.model.BrowserDns
import java.net.InetAddress
import java.net.UnknownHostException
import okhttp3.Dns
import org.junit.Assert.*
import org.junit.Test

class SkyDeviceTest {
    @Test fun subscriptionFlashExposesAllFourEfforts() {
        val row = subscriptionRow()
        val settings = row.modelSettings.single { it.modelId == "DeepSeek-Flash" }.toJson()
        val options = settings.getJSONArray("effortOptions")
        assertEquals(listOf("none", "low", "high", "max"), (0 until options.length()).map(options::getString))
    }
    @Test fun latestAuthorizationIsRequiredEvenForStartupRows() {
        val id="bunny-subscription"
        val initial=setOf(id to "DeepSeek-Flash", "custom" to "model")
        assertFalse(permitsModel(id,"DeepSeek-Flash",initial) { false })
        assertTrue(permitsModel(id,"DeepSeek-Flash",emptySet()) { true })
        assertFalse(permitsModel(id,"unlisted",initial) { true })
        assertTrue(permitsModel("custom","model",initial) { error("unrelated provider") })
        assertFalse(permitsModel("custom","new",initial) { true })
    }

    @Test fun profileIsEvaluatedPerTarget() {
        assertTrue(SkyProfile.unique(0, listOf(0)) { error("no scan") })
        assertFalse(SkyProfile.unique(0, emptyList()) { false })
        assertTrue(SkyProfile.unique(0, listOf(0,999)) { false })
        assertFalse(SkyProfile.unique(0, listOf(0,999)) { true })
        assertFalse(SkyProfile.unique(0, listOf(0,999)) { null })
        assertFalse(SkyProfile.unique(0, listOf(999)) { false })
    }
    private fun dns(block: () -> List<InetAddress>) = object: Dns {
        override fun lookup(hostname:String) = block()
    }
    @Test fun noRetryOfPolicyDenial() {
        val public = InetAddress.getByName("8.8.8.8")
        for (ip in listOf("198.18.1.1","127.0.0.1","192.168.1.3","::1","10.1.1.2")) {
            val bad = InetAddress.getByName(ip)
            for (set in listOf(listOf(bad),listOf(public,bad))) {
                assertThrows(AddressBlocked::class.java) {
                    BrowserDns(dns { set }) { error("denied answer retried") }.lookup("synthetic.example")
                }
                assertThrows(AddressBlocked::class.java) {
                    BrowserDns(dns { throw UnknownHostException() }) { set }.lookup("synthetic.example")
                }
            }
        }
    }
    @Test fun onlyOneSystemRetry() {
        var count=0
        val valid=listOf(InetAddress.getByName("8.8.8.8"))
        val lookup=BrowserDns(dns { throw UnknownHostException() }) { count++;valid }
        assertEquals(valid,lookup.lookup("synthetic.example"))
        assertEquals(1,count)
        assertThrows(UnknownHostException::class.java) {
            BrowserDns(dns { throw UnknownHostException() }) { emptyList() }.lookup("synthetic.example")
        }
    }
}
