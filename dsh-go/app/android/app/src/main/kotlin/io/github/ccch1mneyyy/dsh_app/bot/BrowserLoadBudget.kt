// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

/** Count individual subresource hops and decoded transfer bytes across one document.
 * This bounds native fetches, not renderer memory or third-party script traffic. */
internal class BrowserLoadBudget {
    private var generation=-1
    private var requests=0
    private var bytes=0L
    @Synchronized fun begin(serial:Int) {
        generation=serial
        requests=0
        bytes=0
    }
    @Synchronized fun admit(serial:Int) {
        require(serial==generation && requests<128)
        requests++
    }
    @Synchronized fun accept(serial:Int,size:Int) {
        require(serial==generation && size>=0 && bytes+size<=16L*1024*1024)
        bytes+=size
    }
}
