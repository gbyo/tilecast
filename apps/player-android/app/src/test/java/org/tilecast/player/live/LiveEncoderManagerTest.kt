package org.tilecast.player.live

import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LiveEncoderManagerTest {
    private class Output : LiveEncoderOutput {
        val samples = CopyOnWriteArrayList<Boolean>()
        val failures = CopyOnWriteArrayList<String>()
        override fun accessUnit(
            encoderId: Long,
            data: ByteArray,
            parameterSets: ByteArray?,
            timestampMicros: Long,
            keyframe: Boolean,
            width: Int,
            height: Int,
        ): Int = UnitCode.ACCEPTED
        override fun sample(encoderId: Long, captureMicros: Long, encodeMicros: Long, missedDeadline: Boolean) {
            samples += missedDeadline
        }
        override fun failed(encoderId: Long, reason: String) {
            failures += reason
        }
        override fun fit(width: Int, height: Int, maxWidth: Int, maxHeight: Int): Long = 0L
    }

    private val request = LiveEncoderRequest(7, "c2.android.avc.encoder", 960, 540, 15, 900_000)

    @Test
    fun aFailedCaptureIsReportedAsAMissedFrameAndTheStreamContinues() = runBlocking {
        val output = Output()
        val attempts = AtomicInteger()
        val manager = LiveEncoderManager(
            frames = { _, _, _ -> attempts.incrementAndGet(); false },
            output = output,
            blocked = { null },
        )
        manager.start(request)
        withTimeout(5_000) { while (attempts.get() < 3) delay(10) }
        manager.stop(7)
        assertTrue(output.samples.isNotEmpty())
        assertTrue("a missed capture counts against the profile", output.samples.all { it })
        assertTrue(output.failures.isEmpty())
    }

    @Test
    fun aProtectedScreenIsNeverCaptured() = runBlocking {
        val output = Output()
        val attempts = AtomicInteger()
        val manager = LiveEncoderManager(
            frames = { _, _, _ -> attempts.incrementAndGet(); false },
            output = output,
            blocked = { "sensitive_admin" },
        )
        manager.start(request)
        delay(300)
        assertEquals(0, attempts.get())
        manager.stop(7)
    }

    @Test
    fun controlsForAnotherEncoderAreIgnored() = runBlocking {
        val output = Output()
        val attempts = AtomicInteger()
        val manager = LiveEncoderManager(
            frames = { _, _, _ -> attempts.incrementAndGet(); false },
            output = output,
            blocked = { null },
        )
        manager.start(request)
        manager.stop(8)
        withTimeout(5_000) { while (attempts.get() < 2) delay(10) }
        manager.stop(7)
        val stopped = attempts.get()
        delay(300)
        assertTrue("a stopped stream captures at most one more frame", attempts.get() <= stopped + 1)
    }
}
