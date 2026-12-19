// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import org.json.JSONArray
import kotlin.math.abs

/** Local contrast probes, never a recognition or authority signal. The DOM must
 * still verify the actual target at the proposed point, twice before a write. */
internal object BrowserPixels {
    fun hints(pixels:IntArray,w:Int,h:Int,boxes:JSONArray):JSONArray {
        require(w in 3..320 && h in 3..320 && pixels.size==w*h && boxes.length()<=8)
        val out=JSONArray()
        fun light(i:Int):Int {
            val p=pixels[i]
            return ((p shr 16 and 255)*3+(p shr 8 and 255)*6+(p and 255))/10
        }
        for(n in 0 until boxes.length()) {
            val box=boxes.getJSONArray(n)
            fun coordinate(i:Int,size:Int)=(box.getDouble(i)*size).toInt().coerceIn(1,size-2)
            val x1=coordinate(0,w)
            val y1=coordinate(1,h)
            val x2=coordinate(2,w)
            val y2=coordinate(3,h)
            val scores=IntArray(16) { 18 }
            val best=IntArray(16) { -1 }
            for(y in y1..y2) for(x in x1..x2) {
                val i=y*w+x
                val score=abs(light(i-1)-light(i+1))+abs(light(i-w)-light(i+w))
                val cell=(y-y1)*4/(y2-y1+1)*4+(x-x1)*4/(x2-x1+1)
                if(score>scores[cell]) { scores[cell]=score; best[cell]=i }
            }
            for(i in best) if(i>=0) out.put(JSONArray().put((i%w+.5)/w).put((i/w+.5)/h))
        }
        return out
    }
}
