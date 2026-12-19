// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import org.json.JSONObject

/** Only operations already permitted by the current public-page read grant.
 * A failure is terminal. There is no navigation, write, branch or page-supplied plan. */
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
                "expect","wait" -> require(target.length in 1..72 && target.trim()==target &&
                    !PhoneSafety.sensitiveValue(target) && !Regex("""[\p{Cc}\p{Cf}「」\p{Zl}\p{Zp}]""").containsMatchIn(target))
                else -> require(op=="inspect")
            }
            Step(op,target)
        }
    }
    var completed=0
        private set
    val next get()=steps.getOrNull(completed)
    fun observe(text:String,labels:List<String>):Boolean {
        val step=requireNotNull(next)
        if(step.op in setOf("expect","wait") && !text.contains(step.target) && step.target !in labels) return false
        completed++
        return true
    }
}
