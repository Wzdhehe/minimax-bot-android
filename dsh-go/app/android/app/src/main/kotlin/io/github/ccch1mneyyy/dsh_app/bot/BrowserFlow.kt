// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import org.json.JSONObject

/** Only operations already permitted by the current public-page read grant.
 * Each seek branches only on visible text. No page-supplied steps or writes. */
internal class BrowserFlow(input:JSONObject) {
    data class Step(val op:String,val target:String)
    val steps:List<Step>
    init {
        require(input.length()==1)
        val raw=input.getJSONArray("steps")
        require(raw.length() in 1..6)
        steps=List(raw.length()) { i ->
            val row=raw.getJSONObject(i)
            val op=row.get("op") as String
            require(row.keys().asSequence().toSet()==if(op=="inspect") setOf("op") else setOf("op","target"))
            val target=if (op=="inspect") "" else row.get("target") as String
            when(op) {
                "scroll" -> require(target=="up" || target=="down")
                "expect","wait","seek","seek_up" -> require(target.length in 1..72 && target.trim()==target &&
                    !PhoneSafety.sensitiveValue(target) && !Regex("""[\p{Cc}\p{Cf}「」\p{Zl}\p{Zp}]""").containsMatchIn(target))
                else -> require(op=="inspect")
            }
            Step(op,target)
        }
    }
    // Share the recovery budget across the entire plan and stay below the host deadline.
    private var moves=0
    fun recovery():String? {
        if (moves>=4) return null
        val direction=when(next?.op) {
            "seek" -> "down"
            "seek_up" -> "up"
            else -> return null
        }
        moves++
        return direction
    }
    var completed=0
        private set
    val next get()=steps.getOrNull(completed)
    fun observe(text:String,labels:List<String>):Boolean {
        val step=requireNotNull(next)
        if(step.op in setOf("expect","wait","seek","seek_up") && !text.contains(step.target) && step.target !in labels) return false
        if(step.op=="scroll") moves++
        completed++
        return true
    }
}
