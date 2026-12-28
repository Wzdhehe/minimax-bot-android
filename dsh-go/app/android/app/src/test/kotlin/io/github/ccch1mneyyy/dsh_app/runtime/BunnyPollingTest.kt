// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.runtime

import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class BunnyPollingTest {
    private val idle=BunnyWakePlan(0,0,false)

    @Test fun noDriftAcrossDeadlineAndResetOnActivity(){
        val policy=BunnyPollCadence()
        fun next(plan:BunnyWakePlan?=idle,wake:Boolean=false,pending:Boolean=false)=
            policy.next(1000,plan,wake,false,pending)
        assertEquals(listOf(5000L,10000L,20000L,30000L,30000L),List(5){next()})
        assertEquals(21L,next(idle.copy(at=1021)))
        assertEquals(2000L,next(wake=true))
        repeat(10){ assertEquals(5000L,next(idle.copy(active=true))) }
        repeat(10){ assertEquals(5000L,next(pending=true)) }
        assertEquals(5000L,next(null))
    }

    @Test fun collapseSignalsButDoNotAcknowledgeUsingStaleRead(){
        val entered=CountDownLatch(1)
        val release=CountDownLatch(1)
        val calls=mutableListOf<Boolean>()
        val loop=BunnyPollLoop(read={clock->
            calls.add(clock)
            entered.countDown()
            release.await()
            BunnySnapshot(idle,false,false)
        })
        try {
            loop.start()
            loop.start()
            val first=loop.signal()
            assertTrue(entered.await(3,TimeUnit.SECONDS))
            val next=loop.signal()
            repeat(100){assertSame(next,loop.signal(true))}
            assertNotSame(first,next)
            release.countDown()
            assertTrue(next.get(3,TimeUnit.SECONDS))
            assertEquals(listOf(false,true),calls)
        } finally {release.countDown();loop.close()}
        assertTrue(loop.awaitStopped(3000))
    }

    @Test fun wakeAcknowledgedOnlyByPublicationRead(){
        val reads=java.util.concurrent.atomic.AtomicInteger()
        val loop=BunnyPollLoop(read={clock->
            val index=reads.incrementAndGet()
            check(clock==(index==1))
            BunnySnapshot(idle,false,false)
        })
        try {
            loop.start()
            assertTrue(loop.wakeAndConfirm().get(5,TimeUnit.SECONDS))
            assertEquals(2,reads.get())
        } finally { loop.close() }
        assertTrue(loop.awaitStopped(3000))
    }

    @Test fun cancelDuringReadLeavesNoTimerOrThread(){
        val entered=CountDownLatch(1)
        val loop=BunnyPollLoop(read={entered.countDown();CountDownLatch(1).await();null})
        loop.start()
        val running=loop.signal()
        try {
            assertTrue(entered.await(3,TimeUnit.SECONDS))
            val queued=loop.signal(true)
            loop.close()
            assertFalse(queued.get(1,TimeUnit.SECONDS))
            assertFalse(running.get(1,TimeUnit.SECONDS))
            loop.start()
            assertFalse(loop.signal().get())
        } finally {loop.close()}
        assertTrue(loop.awaitStopped(3000))
    }
}
