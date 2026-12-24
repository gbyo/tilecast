package org.tilecast.player.core

import android.content.Context

/**
 * Narrow JNI entry points into the Android Player Core host. This object must
 * keep its package, class, and method names: the Rust side exports them as
 * static `Java_org_tilecast_player_core_PlayerCoreNative_*` symbols, and the
 * ProGuard rules keep them through minification.
 *
 * Primitives and short strings only. [nativeStatus] and [nativeBeginPairing]
 * always return a JSON envelope so callers parse one shape; [nativeOpen]
 * returns `0` on failure and the remaining calls return small integer codes
 * documented in `apps/player-android/native/src/ffi.rs`.
 */
internal object PlayerCoreNative {
    init {
        System.loadLibrary("tilecast_player_core")
    }

    external fun nativeVersion(): String?
    external fun nativeOpen(filesDir: String, mediaRoot: String, userAgent: String, setupRelay: String, handler: CoreBridgeHandler): Long
    external fun nativeStatus(handle: Long): String?
    external fun nativeStartCore(handle: Long): Int
    external fun nativeBeginPairing(handle: Long, url: String): String?
    external fun nativeResetPairing(handle: Long): Int
    external fun nativeResetServer(handle: Long): Int
    external fun nativeResumePhoneSetup(handle: Long): Int
    external fun nativeRespondPhoneSetup(handle: Long, code: String, decision: String): Int
    external fun nativeClose(handle: Long): Int
    external fun nativeInitTls(context: Context): Int
    /**
     * Runs the CAS storage checklist against a scratch directory below
     * [filesDir] and returns its JSON report. Instrumented qualification
     * tests only; production never calls this.
     */
    external fun nativeQualifyCas(filesDir: String): String?
    external fun nativeSyncConfig(handle: Long): String?
    external fun nativeSyncManifest(handle: Long): String?
    external fun nativeImportLegacy(handle: Long): String?
    external fun nativeActivatePresentation(handle: Long, json: String): String?
    external fun nativeRendererReport(handle: Long, json: String): Int
    external fun nativeRendererRecovery(handle: Long, json: String): String?
    external fun nativeReportObservations(handle: Long, json: String): Int
    external fun nativeConfigJson(handle: Long): String?
    external fun nativeFetchIdentity(handle: Long, url: String): String?
    external fun nativeBackgroundLiveness(handle: Long): String?
    external fun nativeLiveEncoderPlan(handle: Long): String?
    external fun nativeLiveEncoderProbed(handle: Long, json: String): Int
    external fun nativeLiveAccessUnit(
        handle: Long,
        encoderId: Long,
        data: ByteArray,
        parameterSets: ByteArray?,
        timestampMicros: Long,
        keyframe: Boolean,
        width: Int,
        height: Int,
    ): Int
    external fun nativeLiveEncoderSample(
        handle: Long,
        encoderId: Long,
        captureMicros: Long,
        encodeMicros: Long,
        missedDeadline: Boolean,
        backlog: Int,
    )
    external fun nativeLiveEncoderFailed(handle: Long, encoderId: Long, reason: String)
    external fun nativeFitEncoderDimensions(width: Int, height: Int, maxWidth: Int, maxHeight: Int): Long
}
