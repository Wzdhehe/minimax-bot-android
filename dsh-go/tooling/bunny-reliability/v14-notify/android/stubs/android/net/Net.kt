package android.net

class Network
class NetworkCapabilities {
    var validated: Boolean = false
    var connected: Boolean = true
    fun hasCapability(capability: Int): Boolean = capability == NetworkCapabilities.NET_CAPABILITY_VALIDATED && validated
    companion object { const val NET_CAPABILITY_VALIDATED = 17 }
}

open class ConnectivityManager {
    var activeNetwork: Network? = Network()
    var capabilities: NetworkCapabilities? = NetworkCapabilities().apply { validated = true }
    private val callbacks = mutableListOf<NetworkCallback>()
    open fun getNetworkCapabilities(network: Network?): NetworkCapabilities? =
        if (network != null && network === activeNetwork) capabilities else null
    open fun registerDefaultNetworkCallback(callback: NetworkCallback) { callbacks.add(callback) }
    open fun unregisterNetworkCallback(callback: NetworkCallback) { callbacks.remove(callback) }
    fun pushCapabilities(validated: Boolean, network: Network = activeNetwork ?: Network().also { activeNetwork = it }) {
        activeNetwork = network
        capabilities = NetworkCapabilities().apply { this.validated = validated }
        callbacks.toList().forEach { it.onCapabilitiesChanged(network, capabilities!!) }
    }
    fun lose(network: Network? = activeNetwork) {
        network ?: return
        if (network === activeNetwork) { activeNetwork = null; capabilities = null }
        callbacks.toList().forEach { it.onLost(network) }
    }
    fun callbackCount() = callbacks.size
    open class NetworkCallback {
        open fun onCapabilitiesChanged(network: Network, networkCapabilities: NetworkCapabilities) {}
        open fun onLost(network: Network) {}
    }
}

class Uri private constructor(val raw: String) {
    companion object { fun parse(value: String): Uri = Uri(value) }
}

fun interface OnUrlChanged { fun onChanged(uri: Uri?) }
