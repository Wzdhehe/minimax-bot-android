// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.isolation

import java.io.ByteArrayInputStream
import org.junit.Assert.*
import org.junit.Test

class BunnyTaskGrantTest {
    private val registry = BunnyLocalFileRegistry
    private fun add() = registry.add(null, null, 0, false, ByteArrayInputStream(byteArrayOf(7)),
        5368709120L, null, "archive.zip", "application/zip", "file")
    private fun refused(block: () -> Unit) {
        assertThrows(BunnyLocalFileException::class.java) { block() }
    }

    @Test fun taskActivationAndMainTurnAreIndependent() {
        val epoch = registry.beginRuntime()
        try {
            val main = add()
            val task = add()
            registry.authorize(listOf(main))
            registry.reserveTask(task, "taskA:req1")
            refused { registry.info(task, epoch) }
            refused { registry.taskGrant(task, "taskB:req1", epoch, false) }
            refused { registry.authorize(listOf(task)) }
            refused { registry.reserveTask(main, "taskB:req1") }
            registry.taskGrant(task, "taskA:req1", epoch, false)
            assertEquals(5368709120L, registry.info(task, epoch).first)
            assertEquals(5368709120L, registry.info(main, epoch).first)
            registry.endTurn()
            refused { registry.info(main, epoch) }
            refused { registry.taskGrant(task, "taskA:req2", epoch, true) }
            assertArrayEquals(byteArrayOf(7), registry.read(task, epoch, 0, 1))
            registry.taskGrant(task, "taskA:req1", epoch, true)
            refused { registry.info(task, epoch) }
            refused { registry.taskGrant(task, "taskA:req1", epoch, false) }
        } finally { registry.endRuntime(epoch) }
    }

    @Test fun queuedReservationsSurviveCapacityPressureButNotRetirement() {
        val epoch = registry.beginRuntime()
        val ids = List(8) { add().also { id -> registry.reserveTask(id, "task:q$it") } }
        refused { add() }
        registry.taskGrant(ids[0], "task:q0", epoch, true)
        val fresh = add()
        refused { registry.reserveTask(fresh, "task:") }
        registry.endRuntime(epoch)
        refused { registry.taskGrant(ids[1], "task:q1", epoch, false) }
    }
}
