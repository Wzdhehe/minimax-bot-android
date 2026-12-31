// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot.duplex.engine
import android.app.Activity
internal interface WindowGrant {fun valid():Boolean; fun capture(profile:Profile):Frame?}
internal class DuplexService {
 class Ticket {var keepAlive=false; fun ready()=true;fun cancel(){};fun microphone(enabled:Boolean){};fun begin(grant: WindowGrant, setup: Setup, key:String, events:Events):Duplex=error("no engine")}
 companion object {fun userStart(a:Activity,ready:(Ticket)->Unit,lost:()->Unit)=Ticket()}
}
