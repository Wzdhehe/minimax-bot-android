// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.model

import android.net.DnsResolver
import android.os.Build
import android.os.CancellationSignal
import java.io.IOException
import java.net.InetAddress
import java.net.UnknownHostException
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import okhttp3.Dns

internal class AddressBlocked : IOException("address_blocked")

internal class BrowserDns(
    private val system: Dns = Dns.SYSTEM,
    private val fresh: (String) -> List<InetAddress> = ::uncached,
) : Dns {
    override fun lookup(hostname: String): List<InetAddress> {
        val addresses = try {
            system.lookup(hostname)
        } catch (_: UnknownHostException) {
            // Only retry a failed lookup. Stay on the system default network,
            // with the same private DNS/VPN policy. Never retry a policy denial.
            fresh(hostname)
        }
        if (addresses.isEmpty()) throw UnknownHostException()
        if (!addresses.all(PublicWeb::allowed)) throw AddressBlocked()
        return addresses
    }
}

private fun uncached(host: String): List<InetAddress> {
    if (Build.VERSION.SDK_INT < 29) throw UnknownHostException()
    val response = CompletableFuture<List<InetAddress>>()
    val cancel = CancellationSignal()
    try {
        DnsResolver.getInstance().query(null, host, DnsResolver.FLAG_NO_CACHE_LOOKUP,
            { it.run() }, cancel, object : DnsResolver.Callback<List<InetAddress>> {
                override fun onAnswer(answer: List<InetAddress>, rcode: Int) {
                    response.complete(if (rcode == 0) answer else emptyList())
                }
                override fun onError(error: DnsResolver.DnsException) {
                    response.complete(emptyList())
                }
            })
        return response.get(1500, TimeUnit.MILLISECONDS)
    } catch (e: InterruptedException) {
        Thread.currentThread().interrupt()
        throw java.io.InterruptedIOException()
    } catch (_: Exception) {
        throw UnknownHostException()
    } finally {
        cancel.cancel()
    }
}
