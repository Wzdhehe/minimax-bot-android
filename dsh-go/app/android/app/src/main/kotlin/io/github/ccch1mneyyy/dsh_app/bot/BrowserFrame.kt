// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import java.util.UUID

/** Main-thread, one-shot delivery. Only the opaque reference crosses the local broker. */
internal class BrowserFrame(private val clock:()->Long) {
    private class Pending(val id:String,val model:String,val ticket:Long,val doc:Int,val until:Long,val bytes:ByteArray)
    private var pending:Pending?=null
    fun issue(model:String,ticket:Long,doc:Int,bytes:ByteArray):String {
        clear()
        val id=UUID.randomUUID().toString()
        pending=Pending(id,model,ticket,doc,clock()+15000,bytes)
        return id
    }
    fun consume(id:String,model:String,ticket:Long,doc:Int):ByteArray? {
        val p=pending ?: return null
        pending=null
        if(id==p.id && model==p.model && ticket==p.ticket && doc==p.doc && clock()<p.until) return p.bytes
        p.bytes.fill(0)
        return null
    }
    fun clear() {
        pending?.bytes?.fill(0)
        pending=null
    }
}
