package org.tilecast.player.live

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.media.MediaFormat
import android.os.Build
import android.os.Bundle
import android.util.Base64
import android.view.Surface
import java.nio.ByteBuffer
import java.util.concurrent.Executors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.tilecast.player.core.AndroidRendererLog

/**
 * Watch Live H.264 on Android: MediaCodec and the paced window capture that
 * feeds it. Core decides everything else. It plans the probe, judges each
 * probed keyframe, validates every access unit, and stops, restarts or
 * degrades the stream (`apps/player-android/native/src/live_stream.rs`).
 */

private const val MIME = MediaFormat.MIMETYPE_VIDEO_AVC

/** Where encoder output goes: the native Core host. */
interface LiveEncoderOutput {
    /** `0` accepted, `1` dropped (send a keyframe soon), `2` stop encoding. */
    fun accessUnit(
        encoderId: Long,
        data: ByteArray,
        parameterSets: ByteArray?,
        timestampMicros: Long,
        keyframe: Boolean,
        width: Int,
        height: Int,
    ): Int

    /** [encodeMicros] is `-1` when the frame produced no output yet. */
    fun sample(encoderId: Long, captureMicros: Long, encodeMicros: Long, missedDeadline: Boolean)
    fun failed(encoderId: Long, reason: String)

    /** Core's output size for a frame: `width << 32 | height`, or `0`. */
    fun fit(width: Int, height: Int, maxWidth: Int, maxHeight: Int): Long
}

object UnitCode {
    const val ACCEPTED = 0
    const val DROPPED = 1
    const val STOP = 2
}

/** Captures the shown window inside the bounds and hands it to `draw`. */
fun interface LiveFrameSource {
    suspend fun draw(maxWidth: Int, maxHeight: Int, draw: (Bitmap) -> Unit): Boolean
}

data class LiveEncoderRequest(
    val encoderId: Long,
    val codec: String,
    val maxWidth: Int,
    val maxHeight: Int,
    val fps: Int,
    val bitrate: Int,
)

/** One H.264 encoder with a surface input, configured for the Watch Live codec contract. */
internal class SurfaceH264Encoder(codecName: String, val width: Int, val height: Int, fps: Int, bitrate: Int) {
    private val codec: MediaCodec = MediaCodec.createByCodecName(codecName)
    val surface: Surface
    private val info = MediaCodec.BufferInfo()

    /** SPS and PPS from the codec config output, Annex B. */
    var parameterSets: ByteArray? = null
        private set

    init {
        try {
            codec.configure(format(codec.codecInfo, width, height, fps, bitrate), null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            surface = codec.createInputSurface()
            codec.start()
        } catch (error: Throwable) {
            runCatching { codec.release() }
            throw error
        }
    }

    fun requestKeyframe() {
        runCatching { codec.setParameters(Bundle().apply { putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0) }) }
    }

    /** Draws [bitmap] scaled to the encoder size as the next input frame. */
    fun submit(bitmap: Bitmap) {
        val canvas = surface.lockHardwareCanvas()
        try {
            canvas.drawColor(Color.BLACK)
            canvas.drawBitmap(bitmap, null, Rect(0, 0, width, height), FILTER)
        } finally {
            surface.unlockCanvasAndPost(canvas)
        }
    }

    /** One output access unit, or null when none is ready within [timeoutMicros]. */
    fun poll(timeoutMicros: Long): Output? {
        while (true) {
            val index = codec.dequeueOutputBuffer(info, timeoutMicros)
            when {
                index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                    val format = codec.outputFormat
                    val sps = format.getByteBuffer("csd-0")?.bytes()
                    val pps = format.getByteBuffer("csd-1")?.bytes()
                    if (sps != null) parameterSets = sps + (pps ?: ByteArray(0))
                }
                index < 0 -> return null
                else -> {
                    val buffer = codec.getOutputBuffer(index)
                    val bytes = buffer?.let {
                        it.position(info.offset)
                        it.limit(info.offset + info.size)
                        it.bytes()
                    } ?: ByteArray(0)
                    val flags = info.flags
                    val timestamp = info.presentationTimeUs
                    codec.releaseOutputBuffer(index, false)
                    if (flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0) {
                        if (bytes.isNotEmpty()) parameterSets = bytes
                        continue
                    }
                    if (bytes.isEmpty()) continue
                    return Output(bytes, flags and MediaCodec.BUFFER_FLAG_KEY_FRAME != 0, timestamp)
                }
            }
        }
    }

    fun release() {
        runCatching { codec.stop() }
        runCatching { codec.release() }
        runCatching { surface.release() }
    }

    class Output(val data: ByteArray, val keyframe: Boolean, val timestampMicros: Long)

    companion object {
        private val FILTER = Paint(Paint.FILTER_BITMAP_FLAG)

        private fun ByteBuffer.bytes(): ByteArray = ByteArray(remaining()).also { get(it) }

        /**
         * Constrained Baseline where the codec offers it (API 27), otherwise
         * Baseline: Core accepts the stream only if its SPS says Constrained
         * Baseline at level 3.1 or lower. Constant bitrate when supported, an
         * IDR every second, no B-frames (Baseline has none).
         */
        fun format(info: MediaCodecInfo, width: Int, height: Int, fps: Int, bitrate: Int): MediaFormat {
            val capabilities = info.getCapabilitiesForType(MIME)
            return MediaFormat.createVideoFormat(MIME, width, height).apply {
                setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
                setInteger(MediaFormat.KEY_BIT_RATE, bitrate)
                setInteger(MediaFormat.KEY_FRAME_RATE, fps)
                setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)
                if (capabilities.encoderCapabilities?.isBitrateModeSupported(
                        MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CBR,
                    ) == true
                ) {
                    setInteger(MediaFormat.KEY_BITRATE_MODE, MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CBR)
                }
                val constrained = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1 &&
                    capabilities.profileLevels.any {
                        it.profile == MediaCodecInfo.CodecProfileLevel.AVCProfileConstrainedBaseline
                    }
                setInteger(
                    MediaFormat.KEY_PROFILE,
                    if (constrained) {
                        MediaCodecInfo.CodecProfileLevel.AVCProfileConstrainedBaseline
                    } else {
                        MediaCodecInfo.CodecProfileLevel.AVCProfileBaseline
                    },
                )
                setInteger(MediaFormat.KEY_LEVEL, MediaCodecInfo.CodecProfileLevel.AVCLevel31)
            }
        }
    }
}

/**
 * Finds the H.264 encoders that can serve each planned profile. Each
 * candidate encodes real frames at the profile's exact size, rate and
 * bitrate; its first keyframe goes to Core, which decides. Runs once per
 * process, off the main thread.
 */
internal object LiveEncoderProbe {
    private const val MAX_CANDIDATES_PER_PROFILE = 3
    private const val PROBE_FRAMES = 8
    private const val PROBE_TIMEOUT_MILLIS = 3_000L

    private data class Candidate(val info: MediaCodecInfo, val hardware: Boolean)

    fun run(planJson: String): String {
        val plan = runCatching { Json.parseToJsonElement(planJson) as JsonArray }.getOrNull() ?: return "[]"
        val candidates = candidates()
        return buildJsonArray {
            for (entry in plan) {
                val profile = runCatching { entry.jsonObject }.getOrNull() ?: continue
                val id = profile["profile"]?.jsonPrimitive?.content ?: continue
                val width = profile["width"]?.jsonPrimitive?.intOrNull ?: continue
                val height = profile["height"]?.jsonPrimitive?.intOrNull ?: continue
                val fps = profile["fps"]?.jsonPrimitive?.intOrNull ?: continue
                val bitrate = profile["bitrate"]?.jsonPrimitive?.intOrNull ?: continue
                val hardwareOnly = profile["hardwareOnly"]?.jsonPrimitive?.booleanOrNull ?: true
                var tried = 0
                for (candidate in candidates) {
                    if (tried >= MAX_CANDIDATES_PER_PROFILE) break
                    if (hardwareOnly && !candidate.hardware) continue
                    val video = runCatching { candidate.info.getCapabilitiesForType(MIME).videoCapabilities }.getOrNull()
                    if (video == null || !video.areSizeAndRateSupported(width, height, fps.toDouble())) continue
                    tried++
                    val result = runCatching { keyframe(candidate.info.name, width, height, fps, bitrate) }.getOrNull()
                    AndroidRendererLog.event(
                        "live_encoder_probe",
                        mapOf(
                            "profile" to id,
                            "encoder" to candidate.info.name,
                            "hardware" to candidate.hardware,
                            "keyframe" to (result != null),
                        ),
                    )
                    if (result == null) continue
                    add(
                        buildJsonObject {
                            put("profile", id)
                            put("codec", candidate.info.name)
                            put("hardware", candidate.hardware)
                            put("keyframe", Base64.encodeToString(result.first, Base64.NO_WRAP))
                            result.second?.let { put("parameterSets", Base64.encodeToString(it, Base64.NO_WRAP)) }
                        },
                    )
                }
            }
        }.toString()
    }

    private fun candidates(): List<Candidate> =
        MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos
            .filter { info ->
                info.isEncoder &&
                    info.supportedTypes.any { it.equals(MIME, ignoreCase = true) } &&
                    !(Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && info.isAlias)
            }
            .map { Candidate(it, isHardware(it)) }
            .sortedByDescending { it.hardware }

    /** API 29 reports it; earlier releases name their software codecs. */
    private fun isHardware(info: MediaCodecInfo): Boolean =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            info.isHardwareAccelerated
        } else {
            !info.name.startsWith("OMX.google.") && !info.name.startsWith("c2.android.")
        }

    /** The first keyframe and the parameter sets, from a few real frames. */
    private fun keyframe(codec: String, width: Int, height: Int, fps: Int, bitrate: Int): Pair<ByteArray, ByteArray?>? {
        val encoder = SurfaceH264Encoder(codec, width, height, fps, bitrate)
        val frame = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        try {
            val deadline = System.currentTimeMillis() + PROBE_TIMEOUT_MILLIS
            val paint = Paint()
            var submitted = 0
            while (System.currentTimeMillis() < deadline) {
                if (submitted < PROBE_FRAMES) {
                    frame.eraseColor(Color.rgb(64, 96, 128))
                    paint.color = Color.rgb(224, 160, 32)
                    android.graphics.Canvas(frame).drawRect(
                        (submitted * width / PROBE_FRAMES).toFloat(), 0f, width.toFloat(), (height / 2).toFloat(), paint,
                    )
                    encoder.submit(frame)
                    submitted++
                }
                val output = encoder.poll(1_000_000L / fps) ?: continue
                if (output.keyframe) return output.data to encoder.parameterSets
            }
            return null
        } finally {
            frame.recycle()
            encoder.release()
        }
    }
}

/**
 * One running stream: captures the window at the profile rate and feeds
 * the encoder. A capture or encode that overruns its slot drops the next
 * frame instead of queueing. The stream ends when Core stops it, when the
 * screen becomes protected, or when Core refuses a unit.
 */
internal class LiveEncoderSession(
    private val request: LiveEncoderRequest,
    private val frames: LiveFrameSource,
    private val output: LiveEncoderOutput,
    private val blocked: () -> String?,
) {
    @Volatile private var keyframeWanted = true
    private val executor = Executors.newSingleThreadExecutor { Thread(it, "watch-live-encoder") }
    private val scope = CoroutineScope(SupervisorJob() + executor.asCoroutineDispatcher())
    private var job: Job? = null

    fun start() {
        job = scope.launch {
            try {
                run()
            } finally {
                executor.shutdown()
            }
        }
    }

    fun requestKeyframe() {
        keyframeWanted = true
    }

    fun stop() {
        job?.cancel()
    }

    private suspend fun CoroutineScope.run() {
        val id = request.encoderId
        val intervalNanos = 1_000_000_000L / request.fps.coerceAtLeast(1)
        var encoder: SurfaceH264Encoder? = null
        var firstTimestamp = -1L
        var nextSlot = System.nanoTime()
        try {
            while (isActive) {
                val now = System.nanoTime()
                if (now < nextSlot) {
                    delay(((nextSlot - now) / 1_000_000L).coerceIn(1L, 20L))
                    continue
                }
                val late = now - nextSlot > intervalNanos
                nextSlot = if (late) now + intervalNanos else nextSlot + intervalNanos
                if (late) output.sample(id, 0, -1, true)
                // Core owns any restart once the screen is protected.
                if (blocked() != null) return
                val started = System.nanoTime()
                // The draw runs on the main thread: it only copies the frame
                // into the encoder surface. A new size is noted there and the
                // codec is created here, on the encoder thread.
                var wanted: Pair<Int, Int>? = null
                val current = encoder
                val captured = frames.draw(request.maxWidth, request.maxHeight) { bitmap ->
                    val packed = output.fit(bitmap.width, bitmap.height, request.maxWidth, request.maxHeight)
                    if (packed == 0L) return@draw
                    val size = (packed ushr 32).toInt() to (packed and 0xffffffffL).toInt()
                    if (current != null && current.width == size.first && current.height == size.second) {
                        current.submit(bitmap)
                    } else {
                        wanted = size
                    }
                }
                val resize = wanted
                if (resize != null) {
                    encoder?.release()
                    encoder = null
                    encoder = runCatching {
                        SurfaceH264Encoder(request.codec, resize.first, resize.second, request.fps, request.bitrate)
                    }.getOrElse {
                        output.failed(id, "encoder_start")
                        return
                    }
                    keyframeWanted = true
                    // The next slot captures into the new encoder.
                    continue
                }
                val active = encoder
                if (!captured || active == null) {
                    output.sample(id, 0, -1, true)
                    continue
                }
                val captureMicros = (System.nanoTime() - started) / 1_000L
                if (keyframeWanted) {
                    keyframeWanted = false
                    active.requestKeyframe()
                }
                val encodeStarted = System.nanoTime()
                var produced = false
                var timeout = intervalNanos / 2_000L
                while (isActive) {
                    val unit = runCatching { active.poll(timeout) }.getOrElse {
                        output.failed(id, "encoder_failed")
                        return
                    } ?: break
                    timeout = 0
                    produced = true
                    if (firstTimestamp < 0) firstTimestamp = unit.timestampMicros
                    val code = output.accessUnit(
                        id,
                        unit.data,
                        if (unit.keyframe) active.parameterSets else null,
                        (unit.timestampMicros - firstTimestamp).coerceAtLeast(0),
                        unit.keyframe,
                        active.width,
                        active.height,
                    )
                    when (code) {
                        UnitCode.STOP -> return
                        UnitCode.DROPPED -> keyframeWanted = true
                    }
                }
                val encodeMicros = if (produced) (System.nanoTime() - encodeStarted) / 1_000L else -1L
                output.sample(id, captureMicros, encodeMicros, false)
            }
        } finally {
            encoder?.release()
        }
    }
}

/**
 * The one Watch Live encoder of this process. Core starts, keys and stops
 * it by encoder ID; a start replaces any previous stream.
 */
class LiveEncoderManager(
    private val frames: LiveFrameSource,
    private val output: LiveEncoderOutput,
    private val blocked: () -> String?,
) {
    private var current: Pair<Long, LiveEncoderSession>? = null

    @Synchronized
    fun start(request: LiveEncoderRequest) {
        current?.second?.stop()
        val session = LiveEncoderSession(request, frames, output, blocked)
        current = request.encoderId to session
        session.start()
    }

    @Synchronized
    fun requestKeyframe(encoderId: Long) {
        current?.takeIf { it.first == encoderId }?.second?.requestKeyframe()
    }

    @Synchronized
    fun stop(encoderId: Long) {
        val active = current?.takeIf { it.first == encoderId } ?: return
        active.second.stop()
        current = null
    }
}
