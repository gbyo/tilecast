package org.tilecast.player.live

import android.graphics.Bitmap
import android.graphics.Color
import android.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

/**
 * Qualifies Watch Live H.264 on this device's own MediaCodec encoders: the
 * probe produces a real keyframe for at least one 540p profile, and a
 * running stream delivers a restartable keyframe and then deltas at about
 * the profile rate. Core's acceptance of the probe is checked by the native
 * tests; here the SPS is read directly so a failure names the encoder.
 */
class LiveH264DeviceTest {
    private val plan = """
        [{"profile":"h264-540p15","width":960,"height":540,"fps":15,"bitrate":900000,"hardwareOnly":false},
         {"profile":"h264-540p10","width":960,"height":540,"fps":10,"bitrate":700000,"hardwareOnly":false}]
    """.trimIndent()

    /** profile_idc 66 with constraint_set1, level 3.1 or lower: `avc1.42e01f`. */
    private fun constrainedBaseline(keyframe: ByteArray, parameterSets: ByteArray?): Boolean {
        val unit = (parameterSets ?: ByteArray(0)) + keyframe
        for (index in 0 until unit.size - 6) {
            if (unit[index] == 0.toByte() && unit[index + 1] == 0.toByte() && unit[index + 2] == 1.toByte() &&
                unit[index + 3].toInt() and 0x1f == 7
            ) {
                val profile = unit[index + 4].toInt() and 0xff
                val constraints = unit[index + 5].toInt() and 0xff
                val level = unit[index + 6].toInt() and 0xff
                return profile == 66 && constraints and 0x40 != 0 && level <= 31
            }
        }
        return false
    }

    @Test
    fun theProbeFindsAConstrainedBaselineEncoderAndAStreamDeliversIt() = runBlocking {
        val results = Json.parseToJsonElement(LiveEncoderProbe.run(plan)) as JsonArray
        val passing = results.map { it.jsonObject }.firstOrNull { result ->
            val keyframe = Base64.decode(result["keyframe"]!!.jsonPrimitive.content, Base64.NO_WRAP)
            val parameterSets = result["parameterSets"]?.jsonPrimitive?.contentOrNull?.let { Base64.decode(it, Base64.NO_WRAP) }
            constrainedBaseline(keyframe, parameterSets)
        }
        assumeTrue("no Constrained Baseline encoder on this device: it stays on MJPEG; probe said $results", passing != null)
        val codec = passing!!["codec"]!!.jsonPrimitive.content

        val units = CopyOnWriteArrayList<Triple<Boolean, Long, Pair<Int, Int>>>()
        val keyframes = CopyOnWriteArrayList<Boolean>()
        val failures = CopyOnWriteArrayList<String>()
        val output = object : LiveEncoderOutput {
            override fun accessUnit(
                encoderId: Long,
                data: ByteArray,
                parameterSets: ByteArray?,
                timestampMicros: Long,
                keyframe: Boolean,
                width: Int,
                height: Int,
            ): Int {
                if (keyframe) keyframes += constrainedBaseline(data, parameterSets)
                units += Triple(keyframe, timestampMicros, width to height)
                return UnitCode.ACCEPTED
            }
            override fun sample(encoderId: Long, captureMicros: Long, encodeMicros: Long, missedDeadline: Boolean) = Unit
            override fun failed(encoderId: Long, reason: String) {
                failures += reason
            }
            // Core's fit for a 1920x1080 window inside 960x540.
            override fun fit(width: Int, height: Int, maxWidth: Int, maxHeight: Int): Long =
                (960L shl 32) or 540L
        }
        val frames = AtomicInteger()
        val window = Bitmap.createBitmap(1920, 1080, Bitmap.Config.ARGB_8888)
        val manager = LiveEncoderManager(
            frames = { _, _, draw ->
                window.eraseColor(if (frames.incrementAndGet() % 2 == 0) Color.DKGRAY else Color.rgb(0, 96, 160))
                draw(window)
                true
            },
            output = output,
            blocked = { null },
        )
        manager.start(LiveEncoderRequest(1, codec, 960, 540, 15, 900_000))
        try {
            withTimeout(10_000) { while (units.size < 30) delay(50) }
        } finally {
            manager.stop(1)
            window.recycle()
        }
        assertTrue("no encoder failure: $failures", failures.isEmpty())
        assertTrue("the stream starts with a keyframe", units.first().first)
        assertTrue("every keyframe is Constrained Baseline with SPS and PPS", keyframes.isNotEmpty() && keyframes.all { it })
        assertTrue("deltas follow", units.any { !it.first })
        assertTrue("every unit is 960x540", units.all { it.third == 960 to 540 })
        val timestamps = units.map { it.second }
        assertEquals("timestamps never go back", timestamps, timestamps.sorted())
        val seconds = (timestamps.last() - timestamps.first()) / 1_000_000.0
        val rate = (units.size - 1) / seconds
        assertTrue("about 15 FPS, got $rate", rate in 9.0..17.0)
    }
}
