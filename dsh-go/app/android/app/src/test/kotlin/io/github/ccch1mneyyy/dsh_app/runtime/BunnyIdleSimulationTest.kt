// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.runtime

import org.junit.Assert.*
import org.junit.Test

/** Zero HTTP time. A running service is supplied, not an Android measurement. */
class BunnyIdleSimulationTest {
    private val idle=BunnyWakePlan(0,0,false)
    private val question=BunnyNotice("session","permission","decision")
    private val result=BunnyNotice("session","completed","result")

    @Test fun oneHour(){
        for(case in listOf("idle","tomorrow","active","approval","denied","background","restart","due")){
            for(v9 in listOf(false,true)){
                var reader=BunnyNoticeLedger()
                var policy=BunnyPollCadence()
                var starts=1
                var reads=0
                var writes=0
                var now=1000L
                val posts=mutableListOf<Long>()
                val cancellations=mutableListOf<Long>()
                val expiry=607500L
                val edge=when(case){
                    "background","denied" -> 72500L
                    "restart" -> 120000L
                    else -> Long.MAX_VALUE
                }
                var transition=false
                while(now<3600000L){
                    if(!transition && now>=edge){
                        transition=true
                        if(case=="restart"){
                            starts++
                            reader=BunnyNoticeLedger().also { it.restore(reader.delivered(),reader.displayed()) }
                            policy=BunnyPollCadence()
                            now=edge+1000
                        }
                    }
                    val pending=(case=="approval" && now<expiry) || case=="background"
                    val events=case=="denied" || case=="restart" || (case=="due" && now>=expiry)
                    val plan=when(case){
                        "tomorrow" -> idle.copy(at=86400000)
                        "active" -> idle.copy(active=true)
                        "approval" -> if(v9 && pending)idle.withExpiry(expiry) else idle
                        "due" -> if(now<expiry)idle.copy(at=expiry) else idle
                        else -> idle
                    }
                    reads++
                    val before=reader.delivered()
                    val shown=reader.displayed()
                    reader.update(if(events)listOf(result) else emptyList(),
                        if(pending)listOf(question) else emptyList(),case=="background" && !transition,
                        { if(case=="denied" && !transition) reader.retry(it) else posts.add(now) },
                        { cancellations.add(now) })
                    val changed=before!=reader.delivered() || shown!=reader.displayed()
                    if(changed)writes++
                    // 19b0732b: scheduleWithFixedDelay(..., 1, 5, SECONDS).
                    now+=if(v9)policy.next(now,plan,false,changed,pending) else 5000L
                    if(!transition && (v9 || case=="restart"))now=minOf(now,edge)
                }
                assertEquals(if(case=="restart")2 else 1,starts)
                if(case in listOf("idle","tomorrow","active")){
                    assertEquals(if(!v9 || case=="active")720 else 122,reads)
                    assertTrue(posts.isEmpty())
                }else assertEquals(1,posts.size)
                when(case){
                    "approval" -> assertEquals(listOf(if(v9)expiry else 611000L),cancellations)
                    "background","denied" -> assertEquals(if(v9)edge else 76000L,posts.single())
                    "due" -> assertEquals(if(v9)expiry else 611000L,posts.single())
                }
                println("$case v9=$v9 starts=$starts reads=$reads ledger=$writes posts=$posts cancelled=$cancellations")
            }
        }
    }

    @Test fun recoveryRequiresSuccessfulReads(){
        assertFalse(bunnyFresh(0,1))
        assertTrue(bunnyFresh(1,10000))
        assertFalse(bunnyFresh(1,10001))
        val progress=BunnyWakeProgress()
        val future=BunnySnapshot(idle.copy(at=60000),false,false)
        assertTrue(progress.clock(1000))
        repeat(3){assertFalse(progress.settled(future,true,false))}
        assertFalse(progress.clock(59999))
        assertTrue(progress.clock(60000))
        assertFalse(progress.settled(null,true,false))
        repeat(3){assertFalse(progress.settled(future,true,false))}
        assertFalse(progress.settled(future,true,true))
        repeat(3){assertFalse(progress.settled(future,true,false))}
        assertTrue(progress.settled(future,true,false))
    }

    @Test fun mirrorChangesAndRecovery(){
        val at=idle.copy(at=50000,network=64000)
        assertFalse(BunnyMirrorChange(at,at,false,false).any)
        val permission=BunnyMirrorChange(at,at,true,false)
        assertTrue(permission.alarm && !permission.local && !permission.network)
        val online=BunnyMirrorChange(at,at.copy(network=0),false,false)
        assertTrue(online.network && !online.alarm && !online.local)
        val alarm=BunnyMirrorChange(at,at.withExpiry(10000),false,false)
        assertTrue(alarm.local && alarm.alarm && !alarm.network)
        val restore=BunnyMirrorChange(at,at,false,true)
        assertTrue(restore.local && restore.network && restore.alarm && !restore.persist)
        val blocked=BunnyMirrorChange(idle,idle.copy(recheck=true),false,false)
        assertTrue(blocked.persist && !blocked.local && !blocked.network && !blocked.alarm)
        assertEquals(at,at.withExpiry(60000))
        assertEquals(at,at.withExpiry(null))
        assertEquals(121000L,idle.copy(active=true).updated(1000,900000,true))
        assertEquals(1020000L,idle.copy(active=true).updated(900000,1000,true))
        val network=idle.copy(network=60000)
        assertFalse(network.due(70000,false))
        assertTrue(network.due(70000,true))
        assertEquals(2000L,BunnyPollCadence().next(70000,network,true,false,false))
    }
}
