// SPDX-License-Identifier: AGPL-3.0-only
package android.os
class Handler(looper:Looper){
 fun postDelayed(r:Runnable,ms:Long)=true
 fun post(r:Runnable):Boolean{r.run();return true}
}
class Looper {companion object { @JvmStatic fun getMainLooper()=Looper()}}
object SystemClock { @JvmStatic fun elapsedRealtime()=1000L }
