// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.runtime

import android.content.Context
import android.os.Handler
import com.sun.net.httpserver.HttpServer
import io.github.ccch1mneyyy.dsh_app.MainActivity
import io.github.ccch1mneyyy.dsh_app.notify.ChatNotifier
import java.lang.management.ManagementFactory
import java.net.InetSocketAddress
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.*
import org.junit.Test

class WakeChecks {
    @Volatile private var body="{}"
    private val reads=AtomicInteger()
    private val empty="""{"pending":[],"events":[],"wake":{"nextAtMs":6500}}"""
    private val ask="""{"pending":[{"sessionId":"B","kind":"permission","id":"p"}],"events":[],"wake":{}}"""
    private fun server(block:(Context)->Unit) {
        val http=HttpServer.create(InetSocketAddress("127.0.0.1",0),0)
        http.createContext("/bunny/notifications") { exchange ->
            exchange.use {
                it.requestBody.readBytes()
                reads.incrementAndGet()
                val data=body.toByteArray()
                it.responseHeaders.add("Connection","close")
                it.sendResponseHeaders(200,data.size.toLong())
                it.responseBody.write(data)
            }
        }
        http.start()
        BotRuntimeEndpoint.port=http.address.port
        BotRuntimeManager.owner="worker"
        Handler.posts=0
        Handler.accept=true
        ChatNotifier.enabled=true
        ChatNotifier.shown=0
        ChatNotifier.cancelled=0
        MainActivity.inForeground=false
        BunnyBackground.plans.clear()
        try { block(Context()) } finally { http.stop(0) }
    }

    @Test fun noUiWorkAfterConfirmedEmpty() = server { app ->
        repeat(6) { sample ->
            val reader=BunnyNotifications(app)
            val start=System.nanoTime()
            val before=Handler.posts
            val sync=BunnyBackground.plans.size
            val count=reads.get()
            try {
                repeat(48) { i ->
                    val active=i>=24
                    body=if(active) """{"pending":[],"events":[],"wake":{"active":true}}""" else empty
                    val snapshot=checkNotNull(reader.poll(i==12))
                    assertEquals(active,snapshot.plan.active)
                    assertEquals(if(active) 0L else 6500L,snapshot.plan.at)
                    assertFalse(snapshot.changed || snapshot.pending)
                    if(i==23 || i==47) println("EMPTY $sample ${i+1} posts=${Handler.posts-before} ns=${System.nanoTime()-start}")
                }
                assertEquals(48,reads.get()-count)
                assertEquals(48,BunnyBackground.plans.size-sync)
            } finally { reader.close(false) }
        }
        assertEquals(6,Handler.posts)
    }

    @Test fun transitionAndRestart() = server { app ->
        val reader=BunnyNotifications(app,"worker")
        try {
            body=empty
            checkNotNull(reader.poll(false))
            body=ask
            MainActivity.inForeground=true
            assertTrue(checkNotNull(reader.poll(false)).pending)
            assertEquals(0,ChatNotifier.shown)
            MainActivity.inForeground=false
            ChatNotifier.enabled=false
            assertTrue(checkNotNull(reader.poll(false)).plan.recheck)
            ChatNotifier.enabled=true
            repeat(2) { checkNotNull(reader.poll(false)) }
            assertEquals(1,ChatNotifier.shown)
            BotRuntimeManager.owner="service"
            assertNull(reader.poll(false))
        } finally { reader.close(false) }
        val service=BunnyNotifications(app)
        try {
            checkNotNull(service.poll(true))
            assertEquals(1,ChatNotifier.shown)
            service.close(false)
            // A fresh service must reconcile persisted postings even on empty.
            body=empty
            val fresh=BunnyNotifications(app)
            try {
                Handler.accept=false
                assertNull(fresh.poll(false))
                Handler.accept=true
                assertTrue(checkNotNull(fresh.poll(false)).changed)
                assertEquals(1,ChatNotifier.cancelled)
                Handler.accept=false
                assertNotNull(fresh.poll(false))
            } finally { fresh.close(false) }
        } finally { Handler.accept=true }
    }

    @Test fun settledHistoryHasNoConsumerButUnacknowledgedSchedulesStillRetry() = server { _ ->
        val history="""{"events":[{"sessionId":"B","kind":"completed","id":"report"}],"pending":[],"wake":{}}"""
        val reminder=history.replace("completed","reminder")
        repeat(6) { sample ->
            val reader=BunnyNotifications(Context())
            val start=Handler.posts
            val before=reads.get()
            val sync=BunnyBackground.plans.size
            val posted=ChatNotifier.shown
            try {
                body=history
                MainActivity.inForeground=true
                repeat(48) { i ->
                    if(i==24) MainActivity.inForeground=false
                    checkNotNull(reader.poll(i==30))
                }
                assertEquals(posted,ChatNotifier.shown)
                assertEquals(48,reads.get()-before)
                assertEquals(48,BunnyBackground.plans.size-sync)
                println("HISTORY $sample posts=${Handler.posts-start}")
                body=reminder
                MainActivity.inForeground=true
                val edge=Handler.posts
                repeat(2) { checkNotNull(reader.poll(false)) } // no foreground receiver
                MainActivity.inForeground=false
                repeat(2) { checkNotNull(reader.poll(false)) }
                assertEquals(edge+4,Handler.posts)
                assertEquals(posted+1,ChatNotifier.shown)
                body=ask
                assertTrue(checkNotNull(reader.poll(false)).pending)
                assertEquals(posted+2,ChatNotifier.shown)
                body=empty
                checkNotNull(reader.poll(false))
            } finally { reader.close(false) }
        }
        assertEquals(6*(1+4+2),Handler.posts)
    }

    @Test fun sameWorstPhaseAndKnownDeadlines() {
        // No signal and no I/O cost. An unannounced request arrives 1 ms
        // after a settled read. A known deadline is a separate case.
        for(active in listOf(false,true)) {
            val cadence=BunnyPollCadence()
            val plan=BunnyWakePlan(0,0,active)
            var now=1000L
            repeat(8) { now+=cadence.next(now,plan,false,false,false) }
            val wait=cadence.next(now,plan,false,false,false)
            val deadline=now+137
            val expiry=cadence.next(now,plan.withExpiry(deadline),false,false,true)
            assertEquals(if(active) 4999L else 29999L,wait-1)
            assertEquals(137L,expiry)
            assertEquals(37L,cadence.next(now+100,null,false,false,false))
            assertEquals(2000L,cadence.next(deadline,plan,true,false,false))
            println("DELAY active=$active unsignalled=${wait-1} known=${now+expiry-deadline} confirmation=2000")
        }
    }

    @Test fun retryAllocationScalesLinearly() {
        val bean=ManagementFactory.getThreadMXBean() as com.sun.management.ThreadMXBean
        val id=Thread.currentThread().id
        fun allocated(n:Int,foreground:Boolean):Long {
            val events=List(n) { BunnyNotice("worker","permission","p$it") }
            val ledger=BunnyNoticeLedger()
            val start=bean.getThreadAllocatedBytes(id)
            ledger.update(emptyList(),events,foreground,ledger::retry,{fail()})
            val bytes=bean.getThreadAllocatedBytes(id)-start
            assertTrue(ledger.delivered().isEmpty())
            assertEquals(0,ledger.postedCount)
            var shown=0
            repeat(2) { ledger.update(emptyList(),events,false,{shown++},{fail()}) }
            assertEquals(n,shown)
            val old=ledger.delivered()
            ledger.retry(events.first())
            assertEquals(n,old.size)
            assertEquals(n-1,ledger.delivered().size)
            return bytes
        }
        var linear=true
        for(foreground in listOf(true,false)) repeat(6) { sample ->
            val small=allocated(128,foreground)
            val large=allocated(512,foreground)
            println("ALLOC $foreground $sample $small $large")
            if(sample>0 && large>small*7) linear=false
        }
        assertTrue("4x inputs must cost under 7x bytes after warmup",linear)
    }
}
