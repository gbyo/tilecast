package org.tilecast.player.core

import android.content.Context
import android.util.Base64
import android.util.Log
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebResourceResponse
import androidx.webkit.JavaScriptReplyProxy
import android.webkit.WebStorage
import android.webkit.WebView
import java.io.File
import java.util.concurrent.Executors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import org.tilecast.player.runtime.FrameAuthorization
import org.tilecast.player.runtime.HostChannel
import org.tilecast.player.runtime.MediaAuthorization
import org.tilecast.player.runtime.RuntimeBridgeProtocol
import org.tilecast.player.runtime.RuntimeComponentProbe
import org.tilecast.player.runtime.RuntimeDocumentEvent
import org.tilecast.player.runtime.RuntimeCrashPolicy
import org.tilecast.player.runtime.RemoteWebHostManager
import org.tilecast.player.runtime.RuntimeHostSession
import org.tilecast.player.runtime.RuntimePresentationBuilder
import org.tilecast.player.runtime.RuntimeScreenState
import org.tilecast.player.runtime.RuntimeSupportAssessment
import org.tilecast.player.runtime.TcMediaBridge
import org.tilecast.player.runtime.TcWidgetBridge
import org.tilecast.player.runtime.TrustedRuntimeEndpoint
import org.tilecast.player.runtime.TrustedRuntimeWebView
import org.tilecast.player.runtime.WidgetComponentCapabilities

/**
 * The production Core renderer: Core activations drive the trusted WebView
 * Player Runtime, and page reports return to Core as renderer reports.
 *
 * Threading: [handle] runs on Rust worker threads and answers fast under a
 * short monitor; WebView work posts to the main thread and reports flow
 * through one ordered background lane. The view is created with the
 * application context; the UI host attaches [view] to its hierarchy.
 */
class WebViewCoreRenderer(
    appContext: Context,
    private val hostVersion: String,
    private val engineVersion: String,
    private val report: suspend (String) -> Int,
    private val captureFrame: (suspend (maxWidth: Int, maxHeight: Int, maxBytes: Int) -> CapturedImage?)? = null,
    /**
     * Names why the current screen must never be captured
     * (admin, maintenance, commissioning, update), or null when
     * capture is allowed. Checked before every capture request.
     */
    private val captureBlockReason: (() -> String?)? = null,
    /**
     * Runs after the probe passes and the upgraded ready report is
     * sent. Production re-syncs the manifest so newly proven
     * capabilities can unlock staged content, as the legacy player
     * reconciled on the probe result.
     */
    private val onCapabilitiesChanged: () -> Unit = {},
    /**
     * Suspends until Core can answer renderer reports. Production waits for
     * the process-level host to open; the handshake sends `connected` only
     * after this returns, and retries a refusal. The default never waits.
     */
    awaitCoreReady: suspend () -> Unit = {},
    private val log: RendererLog = AndroidRendererLog,
    /** The Watch Live H.264 encoder, or null where this Player has none. */
    private val liveEncoders: org.tilecast.player.live.LiveEncoderManager? = null,
) : CoreRendererAdapter {
    data class CapturedImage(val bytes: ByteArray, val width: Int, val height: Int)

    private data class Grants(
        val authorized: Set<MediaAuthorization.AuthorizedMedia>,
        val localFiles: Map<String, String>,
        val mimeByVariant: Map<String, String>,
        val frames: Set<FrameAuthorization.AuthorizedFrame> = emptySet(),
        val frameFiles: Map<String, String> = emptyMap(),
    )

    private val context = appContext.applicationContext
    private val worker = Executors.newSingleThreadExecutor { task ->
        Thread(task, "core-renderer").apply { isDaemon = true }
    }
    private val scope = CoroutineScope(SupervisorJob() + worker.asCoroutineDispatcher())
    private val lock = Any()
    private val crashPolicy = RuntimeCrashPolicy(RendererGenerations::allocate)
    private val handshake = RendererHandshake(
        scope = scope,
        report = report,
        awaitCoreReady = awaitCoreReady,
        readyReport = ::readyReport,
        log = log,
    )

    /** The handshake's view of the runtime: the UI keeps a status surface until [RendererPhase.READY]. */
    val lifecycle: StateFlow<RendererLifecycle> = handshake.lifecycle

    private val mutableView = MutableStateFlow<WebView?>(null)

    /** The live WebView as a flow, so every host that shows it follows recreation. */
    val viewFlow: StateFlow<WebView?> = mutableView.asStateFlow()

    private val mutableSurfaces = MutableStateFlow<List<RemoteWebHostManager.Surface>>(emptyList())

    /**
     * The remote-web surfaces the runtime asked the host to show. The UI
     * host draws them above [view] (see `RemoteWebLayer`).
     */
    val remoteSurfaces: StateFlow<List<RemoteWebHostManager.Surface>> = mutableSurfaces.asStateFlow()

    private var owner: TrustedRuntimeWebView? = null
    private var webView: WebView? = null
    private var session: RuntimeHostSession? = null
    private var started = false

    @Volatile
    private var liveGeneration: Long = 0L

    @Volatile
    private var grants: Grants? = null

    private var evidenceLogged: Pair<String, Long>? = null

    /**
     * The support the Runtime page of one generation reported with `ready`.
     * A report from another generation never builds this generation's
     * `ready`, and a new WebView starts with none.
     */
    @Volatile
    private var runtimeSupport: Pair<Long, RuntimeBridgeProtocol.ReportedSupport?>? = null

    /** The live WebView for the UI host to attach, if the renderer started. */
    val view: WebView?
        get() = synchronized(lock) { webView }

    /**
     * Fires on the main thread whenever a restart or renderer death
     * swaps in a fresh WebView. The UI host must attach the new view
     * (replacing the old one): view-posted work only runs attached.
     * The callback must return fast and never block.
     */
    @Volatile
    var onViewRecreated: ((WebView) -> Unit)? = null

    /**
     * Runs when the installed WebView cannot host the secure runtime
     * bridge, at startup or after a recreate. The renderer also reports
     * `unsupported` to Core so capability advertisement stays empty;
     * production shows a native screen instead of the renderer view.
     */
    var onRuntimeUnsupported: (() -> Unit)? = null

    /**
     * Creates the trusted WebView and announces it to Core. Must be called
     * before any request can queue; false means this WebView cannot host
     * the secure runtime bridge.
     */
    suspend fun start(): Boolean {
        var unsupported = false
        withContext(Dispatchers.Main.immediate) {
            synchronized(lock) {
                if (started) return@withContext
                val candidate = TrustedRuntimeWebView(
                    context,
                    crashPolicy,
                    onRuntimeMessage = { payload, generation, reply ->
                        handlePageMessage(payload, generation, reply)
                    },
                    documentStartScript = HostChannel.installScript(hostVersion, engineVersion),
                    mediaInterceptor = { url, range -> serveMedia(url, range) },
                    onRendererGone = { dead, didCrash -> scope.launch { onRendererGone(dead, didCrash) } },
                    onComponentProbeDone = { passed ->
                        if (passed) scope.launch { rereportReady() }
                    },
                    onDocumentEvent = ::onDocumentEvent,
                )
                log.event("webview_creating", mapOf("generation" to crashPolicy.currentGeneration()))
                when (val endpoint = candidate.create()) {
                    is TrustedRuntimeEndpoint.Ready -> {
                        owner = candidate
                        webView = endpoint.webView
                        mutableView.value = endpoint.webView
                        liveGeneration = endpoint.generation
                        session = newSession(endpoint.generation)
                        mutableSurfaces.value = emptyList()
                        started = true
                    }
                    is TrustedRuntimeEndpoint.Unsupported -> {
                        unsupported = true
                        return@withContext
                    }
                }
            }
            if (!unsupported) {
                log.event("webview_created", mapOf("generation" to liveGeneration))
                handshake.begin(liveGeneration)
            }
        }
        if (unsupported) notifyRuntimeUnsupported()
        return synchronized(lock) { started }
    }

    /**
     * Replaces the WebView with a fresh one under a new generation: the
     * operator's recovery for a runtime that never got ready, and the same
     * path Core's restart request and a renderer-process death take.
     */
    suspend fun restart() {
        log.event("restart_requested", mapOf("generation" to liveGeneration))
        if (synchronized(lock) { started }) recreate() else start()
    }

    /** Reports the unsupported runtime to Core and notifies the host. */
    private fun notifyRuntimeUnsupported() {
        handshake.unsupported()
        runCatching { onRuntimeUnsupported?.invoke() }
    }

    /** Tears the renderer down and reports its disconnection. Best effort. */
    suspend fun close() {
        val dead = liveGeneration
        liveGeneration = 0L
        if (dead != 0L) runCatching { handshake.end(dead) }
        withContext(Dispatchers.Main.immediate) {
            synchronized(lock) {
                webView?.let { view ->
                    (view.parent as? ViewGroup)?.removeView(view)
                    owner?.destroy(view)
                }
                owner = null
                webView = null
                mutableView.value = null
                mutableSurfaces.value = emptyList()
                session = null
                grants = null
                started = false
            }
        }
        scope.cancel()
        runCatching { worker.shutdownNow() }
    }

    private fun newSession(rendererGeneration: Long): RuntimeHostSession =
        RuntimeHostSession(
            hostVersion, engineVersion,
            rendererGeneration,
            items = emptyList(),
            activationId = "",
            onBoundary = { _, _ -> },
            onError = {},
            onProgress = {},
            crashPolicy = crashPolicy,
        )

    override fun handle(envelope: String): Int {
        if (envelope.isBlank() || envelope.length > MAX_ENVELOPE_CHARS) {
            return CoreRendererRequestCode.INVALID_ACTIVATION
        }
        val root = runCatching {
            kotlinx.serialization.json.Json.parseToJsonElement(envelope).jsonObject
        }.getOrNull() ?: return CoreRendererRequestCode.INVALID_ACTIVATION
        return when (root.stringOrNull("op")) {
            "activate" -> handleActivate(root)
            "plugins" -> handlePlugins(root)
            "clear" -> handleClear()
            "command" -> handleCommand(root)
            "capture" -> handleCapture(root)
            "live_encoder" -> handleLiveEncoder(root)
            "restart" -> handleRestart()
            "show_safe_mode" -> handleShowSafeMode(root)
            "show_unavailable" -> handleShowUnavailable()
            else -> CoreRendererRequestCode.INVALID_ACTIVATION
        }
    }

    private fun handleActivate(root: JsonObject): Int {
        val pair = synchronized(lock) { session to webView }
        pair.first ?: return CoreRendererRequestCode.NOT_READY
        pair.second ?: return CoreRendererRequestCode.NOT_READY
        val activationId = root.stringOrNull("activationId")?.take(64)
        val generation = root["generation"]?.jsonPrimitive?.longOrNull
        val presentation = runCatching { root["presentation"]?.jsonObject }.getOrNull()
        if (activationId.isNullOrEmpty() || generation == null || presentation == null) {
            return CoreRendererRequestCode.INVALID_ACTIVATION
        }
        val authorized = mutableSetOf<MediaAuthorization.AuthorizedMedia>()
        val localFiles = mutableMapOf<String, String>()
        val mimeByVariant = mutableMapOf<String, String>()
        val content = runCatching {
            root["content"] as? JsonArray
        }.getOrNull() ?: return CoreRendererRequestCode.INVALID_ACTIVATION
        for (entry in content) {
            val grant = runCatching { entry.jsonObject }.getOrNull()
                ?: return CoreRendererRequestCode.INVALID_ACTIVATION
            val assetId = grant.stringOrNull("assetId")?.take(128)
            val variantId = grant.stringOrNull("variantId")?.take(128)
            val path = grant.stringOrNull("path")
            val mime = grant.stringOrNull("mimeType")?.take(128)
            if (assetId.isNullOrEmpty() || variantId.isNullOrEmpty() || path.isNullOrEmpty() || mime.isNullOrEmpty()) {
                return CoreRendererRequestCode.INVALID_ACTIVATION
            }
            if (!File(path).isFile) return CoreRendererRequestCode.RESOURCE_UNAVAILABLE
            authorized += MediaAuthorization.AuthorizedMedia(assetId, variantId)
            localFiles[variantId] = path
            mimeByVariant[variantId] = mime
        }
        // Frame grants ride beside the media grants; an absent list is an
        // activation without external Widgets. A frame entry whose file is
        // missing fails the activation rather than executing unconfined.
        val widgetFrames = parseFrames(root, "frames", FrameAuthorization.Kind.WIDGET)
            ?: return CoreRendererRequestCode.INVALID_ACTIVATION
        val pluginFrames = parseFrames(root, "pluginFrames", FrameAuthorization.Kind.EXTERNAL_PLUGIN)
            ?: return CoreRendererRequestCode.INVALID_ACTIVATION
        val message = buildJsonObject {
            put("type", "presentation")
            put("presentation", presentation)
            put("activation", buildJsonObject {
                put("activationId", activationId)
                put("generation", generation)
            })
            root["timing"]?.let { put("timing", it) }
            root["projection"]?.let { put("projection", it) }
        }
        val parsed = RuntimeBridgeProtocol.parseHostMessage(message.toString()).getOrNull()
            ?: return CoreRendererRequestCode.INVALID_ACTIVATION
        // Plugin surfaces travel beside the presentation and reach the
        // runtime as its own host message, as on the reference players.
        val pluginsMessage = (root["plugins"] as? JsonArray)?.let { plugins ->
            val offset = root["clockOffsetMs"]?.jsonPrimitive?.longOrNull ?: 0L
            val pluginsJson = buildJsonObject {
                put("type", "plugins")
                put("plugins", plugins)
                put("pluginFrames", pluginFrames.bindings)
                put("clockOffsetMs", offset)
            }
            RuntimeBridgeProtocol.parseHostMessage(pluginsJson.toString()).getOrNull()
                ?: return CoreRendererRequestCode.INVALID_ACTIVATION
        }
        // Recreation can swap the session and WebView while the activation
        // is parsed, so the nudge goes to the view paired with the session
        // that receives it.
        val (view, stateGeneration) = synchronized(lock) {
            val live = session ?: return CoreRendererRequestCode.NOT_READY
            val liveView = webView ?: return CoreRendererRequestCode.NOT_READY
            grants = Grants(authorized, localFiles, mimeByVariant,
                widgetFrames.authorized + pluginFrames.authorized, widgetFrames.files + pluginFrames.files)
            live.offer(parsed)
            pluginsMessage?.let { live.offer(it) }
            publishSurfaces(live)
            liveView to live.currentStateGeneration()
        }
        owner?.nudge(view, stateGeneration)
        log.event(
            "activation_queued",
            mapOf("generation" to liveGeneration, "activation" to activationId, "activationGeneration" to generation),
        )
        return CoreRendererRequestCode.QUEUED
    }

    private fun handlePlugins(root: JsonObject): Int {
        val plugins = root["plugins"] as? JsonArray ?: return CoreRendererRequestCode.INVALID_ACTIVATION
        val activationId = root.stringOrNull("activationId") ?: return CoreRendererRequestCode.INVALID_ACTIVATION
        val generation = root["generation"]?.jsonPrimitive?.longOrNull ?: return CoreRendererRequestCode.INVALID_ACTIVATION
        val pluginFrames = parseFrames(root, "pluginFrames", FrameAuthorization.Kind.EXTERNAL_PLUGIN)
            ?: return CoreRendererRequestCode.INVALID_ACTIVATION
        val message = buildJsonObject {
            put("type", "plugins")
            put("plugins", plugins)
            put("pluginFrames", pluginFrames.bindings)
            put("clockOffsetMs", root["clockOffsetMs"]?.jsonPrimitive?.longOrNull ?: 0L)
        }
        val parsed = RuntimeBridgeProtocol.parseHostMessage(message.toString()).getOrNull()
            ?: return CoreRendererRequestCode.INVALID_ACTIVATION
        val (view, stateGeneration) = synchronized(lock) {
            val current = session ?: return CoreRendererRequestCode.NOT_READY
            val view = webView ?: return CoreRendererRequestCode.NOT_READY
            if (!current.matchesActivation(activationId, generation)) return CoreRendererRequestCode.INVALID_ACTIVATION
            val previous = grants ?: return CoreRendererRequestCode.NOT_READY
            val retained = previous.frames.filter { it.kind == FrameAuthorization.Kind.WIDGET }.toSet()
            val retainedFiles = previous.frameFiles.filterKeys { token -> retained.any { it.frameToken == token } }
            grants = previous.copy(frames = retained + pluginFrames.authorized, frameFiles = retainedFiles + pluginFrames.files)
            current.offer(parsed)
            publishSurfaces(current)
            view to current.currentStateGeneration()
        }
        owner?.nudge(view, stateGeneration)
        return CoreRendererRequestCode.QUEUED
    }

    private data class ParsedFrames(
        val authorized: Set<FrameAuthorization.AuthorizedFrame>,
        val files: Map<String, String>,
        val bindings: JsonArray,
    )

    private fun parseFrames(root: JsonObject, key: String, kind: FrameAuthorization.Kind): ParsedFrames? {
        val entries = root[key]?.let { it as? JsonArray ?: return null } ?: JsonArray(emptyList())
        if (entries.size > if (kind == FrameAuthorization.Kind.EXTERNAL_PLUGIN) 32 else 1024) return null
        val authorized = mutableSetOf<FrameAuthorization.AuthorizedFrame>()
        val files = mutableMapOf<String, String>()
        val bindings = mutableListOf<JsonObject>()
        for (entry in entries) {
            val grant = entry as? JsonObject ?: return null
            val wireKind = grant.stringOrNull("kind") ?: "widget"
            if (wireKind != if (kind == FrameAuthorization.Kind.EXTERNAL_PLUGIN) "external_plugin" else "widget") return null
            val token = FrameAuthorization.tokenOf(grant.stringOrNull("uri")) ?: return null
            val path = grant.stringOrNull("path") ?: return null
            val size = grant["sizeBytes"]?.jsonPrimitive?.longOrNull ?: return null
            if (size !in 1..1114112 || !File(path).isFile || File(path).length() != size) return null
            if (files[token]?.let { it != path } == true) return null
            authorized += FrameAuthorization.AuthorizedFrame(token, kind, size)
            files[token] = path
            bindings += buildJsonObject {
                for (field in listOf("packageId", "packageDigest", "frameDigest", "uri")) {
                    put(field, grant[field] ?: return null)
                }
            }
        }
        return ParsedFrames(authorized, files, JsonArray(bindings))
    }

    private fun handleClear(): Int {
        val pair = synchronized(lock) { session to webView }
        val current = pair.first ?: return CoreRendererRequestCode.NOT_READY
        val view = pair.second ?: return CoreRendererRequestCode.NOT_READY
        val unavailable = buildJsonObject {
            put("type", "presentation")
            put("presentation", RuntimePresentationBuilder.build(RuntimeScreenState.Unavailable))
        }
        synchronized(lock) { grants = null }
        return offerPageMessage(current, view, unavailable.toString())
    }

    private fun handleCommand(root: JsonObject): Int {
        val pair = synchronized(lock) { session to webView }
        val current = pair.first ?: return CoreRendererRequestCode.NOT_READY
        val view = pair.second ?: return CoreRendererRequestCode.NOT_READY
        return when (root.stringOrNull("command")) {
            "retry_item", "skip_item" -> {
                val verb = if (root.stringOrNull("command") == "retry_item") "retry-item" else "skip-item"
                val message = buildJsonObject {
                    put("type", "command")
                    put("command", verb)
                }
                offerPageMessage(current, view, message.toString())
            }
            "reload" -> {
                view.post { view.reload() }
                CoreRendererRequestCode.QUEUED
            }
            "clear_website_data" -> {
                scope.launch(Dispatchers.Main.immediate) {
                    runCatching {
                        WebStorage.getInstance().deleteAllData()
                        CookieManager.getInstance().removeAllCookies(null)
                        view.clearCache(true)
                        view.clearFormData()
                    }
                }
                CoreRendererRequestCode.QUEUED
            }
            "identify" -> {
                val message = buildJsonObject {
                    put("type", "identify")
                    put("name", root.stringOrNull("name")?.take(128) ?: "player")
                    put("durationSeconds", root["durationSeconds"]?.jsonPrimitive?.intOrNull ?: 10)
                }
                offerPageMessage(current, view, message.toString())
            }
            else -> CoreRendererRequestCode.INVALID_ACTIVATION
        }
    }

    private fun offerPageMessage(session: RuntimeHostSession, view: WebView, json: String): Int {
        val parsed = RuntimeBridgeProtocol.parseHostMessage(json).getOrNull()
            ?: return CoreRendererRequestCode.INVALID_ACTIVATION
        val stateGeneration = synchronized(lock) {
            session.offer(parsed)
            publishSurfaces(session)
            session.currentStateGeneration()
        }
        owner?.nudge(view, stateGeneration)
        return CoreRendererRequestCode.QUEUED
    }

    private fun handleCapture(root: JsonObject): Int {
        synchronized(lock) {
            session ?: return CoreRendererRequestCode.NOT_READY
        }
        val requestId = root.stringOrNull("requestId")?.take(128)
        val maxWidth = root["maxWidth"]?.jsonPrimitive?.intOrNull
        val maxHeight = root["maxHeight"]?.jsonPrimitive?.intOrNull
        val maxBytes = root["maxBytes"]?.jsonPrimitive?.intOrNull
        if (requestId.isNullOrEmpty() || maxWidth == null || maxHeight == null || maxBytes == null ||
            maxWidth <= 0 || maxHeight <= 0 || maxBytes <= 0
        ) {
            return CoreRendererRequestCode.INVALID_ACTIVATION
        }
        val capture = captureFrame
        scope.launch {
            val blockReason = runCatching { captureBlockReason?.invoke() }
                .getOrElse { "capture_policy_unavailable" }
            if (blockReason != null) {
                report(unavailableCapture(requestId, blockReason.take(64)))
                return@launch
            }
            if (capture == null) {
                report(unavailableCapture(requestId, "capture_unavailable"))
                return@launch
            }
            val image = runCatching { capture(maxWidth, maxHeight, maxBytes) }.getOrNull()
            if (image == null) {
                report(unavailableCapture(requestId, "capture_failed"))
            } else if (image.bytes.size > maxBytes) {
                report(unavailableCapture(requestId, "image_too_large"))
            } else {
                report(
                    buildJsonObject {
                        put("type", "capture")
                        put("requestId", requestId)
                        put("jpegBase64", Base64.encodeToString(image.bytes, Base64.NO_WRAP))
                        put("width", image.width)
                        put("height", image.height)
                    }.toString(),
                )
            }
        }
        return CoreRendererRequestCode.QUEUED
    }

    /**
     * Watch Live encoder controls from Core. Only sizes, rates and a codec
     * name cross; the frames never leave this process except as access
     * units that Core validates.
     */
    private fun handleLiveEncoder(root: JsonObject): Int {
        val encoders = liveEncoders ?: return CoreRendererRequestCode.RESOURCE_UNAVAILABLE
        val encoderId = root["encoderId"]?.jsonPrimitive?.longOrNull
            ?.takeIf { it > 0 } ?: return CoreRendererRequestCode.INVALID_ACTIVATION
        return when (root.stringOrNull("action")) {
            "start" -> {
                synchronized(lock) {
                    session ?: return CoreRendererRequestCode.NOT_READY
                }
                val codec = root.stringOrNull("codec")?.takeIf { LIVE_CODEC_NAME.matches(it) }
                val maxWidth = root["maxWidth"]?.jsonPrimitive?.intOrNull?.takeIf { it in 16..1920 }
                val maxHeight = root["maxHeight"]?.jsonPrimitive?.intOrNull?.takeIf { it in 16..1920 }
                val fps = root["fps"]?.jsonPrimitive?.intOrNull?.takeIf { it in 1..60 }
                val bitrate = root["bitrate"]?.jsonPrimitive?.intOrNull?.takeIf { it in 10_000..20_000_000 }
                if (codec == null || maxWidth == null || maxHeight == null || fps == null || bitrate == null) {
                    return CoreRendererRequestCode.INVALID_ACTIVATION
                }
                encoders.start(
                    org.tilecast.player.live.LiveEncoderRequest(encoderId, codec, maxWidth, maxHeight, fps, bitrate),
                )
                CoreRendererRequestCode.QUEUED
            }
            "keyframe" -> {
                encoders.requestKeyframe(encoderId)
                CoreRendererRequestCode.QUEUED
            }
            "stop" -> {
                encoders.stop(encoderId)
                CoreRendererRequestCode.QUEUED
            }
            else -> CoreRendererRequestCode.INVALID_ACTIVATION
        }
    }

    private fun unavailableCapture(requestId: String, code: String): String =
        buildJsonObject {
            put("type", "capture")
            put("requestId", requestId)
            put("unavailable", true)
            put("code", code)
        }.toString()

    private fun handleRestart(): Int {
        synchronized(lock) {
            session ?: return CoreRendererRequestCode.NOT_READY
        }
        scope.launch { recreate() }
        return CoreRendererRequestCode.QUEUED
    }

    private suspend fun recreate(processFailureCode: String? = null) {
        val dead = liveGeneration
        if (dead == 0L) return
        liveGeneration = 0L
        // Record the OS callback for the old generation before disconnecting
        // it. Reporting is best effort and must never block recovery on error.
        if (processFailureCode != null) {
            runCatching {
                report(
                    buildJsonObject {
                        put("type", "process-failed")
                        put("generation", dead)
                        put("code", processFailureCode)
                    }.toString(),
                )
            }
        }
        runCatching { handshake.end(dead) }
        withContext(Dispatchers.Main.immediate) {
            var swapped: WebView? = null
            val fresh = synchronized(lock) {
                val candidate = owner ?: return@withContext
                val old = webView ?: return@withContext
                (old.parent as? ViewGroup)?.removeView(old)
                candidate.destroy(old)
                crashPolicy.onRecreated()
                val created = candidate.create()
                val endpoint = created as? TrustedRuntimeEndpoint.Ready ?: run {
                    started = false
                    webView = null
                    mutableView.value = null
                    mutableSurfaces.value = emptyList()
                    session = null
                    grants = null
                    notifyRuntimeUnsupported()
                    return@withContext
                }
                webView = endpoint.webView
                mutableView.value = endpoint.webView
                liveGeneration = endpoint.generation
                session = newSession(endpoint.generation)
                mutableSurfaces.value = emptyList()
                swapped = endpoint.webView
                endpoint.generation
            }
            swapped?.let { onViewRecreated?.invoke(it) }
            if (fresh != 0L) {
                log.event("renderer_replaced", mapOf("previous" to dead, "generation" to fresh))
                handshake.begin(fresh)
            }
        }
    }

    private fun handleShowSafeMode(root: JsonObject): Int {
        val pair = synchronized(lock) { session to webView }
        val current = pair.first ?: return CoreRendererRequestCode.NOT_READY
        val view = pair.second ?: return CoreRendererRequestCode.NOT_READY
        val reason = root.stringOrNull("reason")?.take(128) ?: "recovery"
        val surface = buildJsonObject {
            put("type", "presentation")
            put("presentation", RuntimePresentationBuilder.build(RuntimeScreenState.SafeMode(reason)))
        }
        // Surface only: Core keeps its current activation and its own
        // safe-mode flag, so clearing safe mode re-pushes content.
        return offerPageMessage(current, view, surface.toString())
    }

    private fun handleShowUnavailable(): Int {
        val pair = synchronized(lock) { session to webView }
        val current = pair.first ?: return CoreRendererRequestCode.NOT_READY
        val view = pair.second ?: return CoreRendererRequestCode.NOT_READY
        val unavailable = buildJsonObject {
            put("type", "presentation")
            put("presentation", RuntimePresentationBuilder.build(RuntimeScreenState.Unavailable))
        }
        return offerPageMessage(current, view, unavailable.toString())
    }

    /** Callers hold [lock]: the tracker is only touched under it. */
    private fun publishSurfaces(live: RuntimeHostSession) {
        mutableSurfaces.value = live.remoteWeb.snapshot()
    }

    /**
     * Reports a remote-web event from a host-view WebView to the runtime.
     * Events from a replaced renderer generation are dropped.
     */
    fun postRemoteEvent(generation: Long, surfaceId: String?, kind: String, code: String?) {
        val live = synchronized(lock) {
            if (generation != liveGeneration) return
            session ?: return
        }
        live.postRemoteEvent(surfaceId, kind, code)
    }

    private fun serveMedia(url: String, range: String?): WebResourceResponse? {
        val current = grants ?: return null
        if (url.substringBefore('#').startsWith("tcwidget:")) {
            val resolved = TcWidgetBridge.resolve(url, current.frames, current.frameFiles, range)
                ?: return null
            return TcWidgetBridge.toResponse(resolved)
        }
        val resolved = TcMediaBridge.resolve(url, current.authorized, current.localFiles, current.mimeByVariant, range)
            ?: return null
        return TcMediaBridge.toResponse(resolved)
    }

    private fun handlePageMessage(payload: String, generation: Long, reply: JavaScriptReplyProxy?) {
        // Snapshot and response stay atomic with activation: offer() runs
        // under the same lock, so the state generation and replay bundle
        // cannot tear, and concurrent page messages cannot clobber the
        // pending delivery each responseDelivered consumes below.
        val (current, response) = synchronized(lock) {
            val live = session ?: return
            val handled = live.handlePageMessage(payload, generation, reply)
            publishSurfaces(live)
            live to handled
        }
        if (response != null && reply != null) {
            // The delivery ack pairs with an accepted post, as before;
            // only the lock placement changed.
            val posted = runCatching { reply.postMessage(response) }.isSuccess
            if (posted) synchronized(lock) { current.responseDelivered(response) }
        }
        scope.launch { forwardToCore(payload, generation) }
    }

    private suspend fun forwardToCore(payload: String, generation: Long) {
        if (generation != liveGeneration) return
        when (val parsed = RuntimeBridgeProtocol.parseRuntimeReport(payload)) {
            is RuntimeBridgeProtocol.RuntimeReport.Ready -> {
                runtimeSupport = generation to parsed.support
                handshake.runtimeReady(generation)
            }
            is RuntimeBridgeProtocol.RuntimeReport.PresentationResult -> {
                val ref = activationRefOf(payload) ?: return
                log.event(
                    if (parsed.outcome == "accepted") "activation_accepted" else "activation_rejected",
                    mapOf("generation" to generation, "activation" to ref.first, "activationGeneration" to ref.second),
                )
                if (parsed.outcome == "accepted") {
                    report(
                        buildJsonObject {
                            put("type", "accepted")
                            put("generation", generation)
                            put("activationId", ref.first)
                            put("activationGeneration", ref.second)
                        }.toString(),
                    )
                } else {
                    report(
                        buildJsonObject {
                            put("type", "rejected")
                            put("generation", generation)
                            put("activationId", ref.first)
                            put("activationGeneration", ref.second)
                            put("code", "rejected")
                        }.toString(),
                    )
                }
            }
            is RuntimeBridgeProtocol.RuntimeReport.Evidence -> {
                val ref = activationRefOf(payload) ?: return
                if (evidenceLogged != ref) {
                    evidenceLogged = ref
                    log.event(
                        "first_playback_evidence",
                        mapOf("generation" to generation, "activation" to ref.first, "kind" to parsed.kind),
                    )
                }
                report(
                    buildJsonObject {
                        put("type", "progress")
                        put("generation", generation)
                        put("activationId", ref.first)
                        put("activationGeneration", ref.second)
                        put("kind", parsed.kind)
                        parsed.itemId?.let { put("itemId", it) }
                        parsed.zoneId?.let { put("zoneId", it) }
                    }.toString(),
                )
            }
            is RuntimeBridgeProtocol.RuntimeReport.InteractionSession -> {
                val ref = activationRefOf(payload) ?: return
                report(
                    buildJsonObject {
                        put("type", "interaction")
                        put("generation", generation)
                        put("activationId", ref.first)
                        put("activationGeneration", ref.second)
                        put("sessionId", parsed.sessionId)
                        // Without a limit the session ended.
                        parsed.maxSessionSeconds?.let { put("maxSessionSeconds", it) }
                    }.toString(),
                )
            }
            is RuntimeBridgeProtocol.RuntimeReport.PlaybackError -> {
                val ref = activationRefOf(payload) ?: return
                report(
                    buildJsonObject {
                        put("type", "error")
                        put("generation", generation)
                        put("activationId", ref.first)
                        put("activationGeneration", ref.second)
                        put("code", "playback_error")
                        parsed.itemId?.let { put("itemId", it) }
                        put("message", parsed.message)
                    }.toString(),
                )
            }
            null -> return
        }
    }

    /**
     * The activation reference the page echoes in its reports: the
     * nested `activation` object per the host contract, or a bare
     * `activationId` string with no generation. Generation zero never
     * matches a live Core activation, so the fallback cannot apply a
     * stale report.
     */
    private fun activationRefOf(raw: String): Pair<String, Long>? {
        val root = runCatching {
            kotlinx.serialization.json.Json.parseToJsonElement(raw).jsonObject
        }.getOrNull() ?: return null
        val nested = runCatching { root["activation"]?.jsonObject }.getOrNull()
        if (nested != null) {
            val id = nested.stringOrNull("activationId")?.take(64) ?: return null
            val generation = nested["generation"]?.jsonPrimitive?.longOrNull ?: 0L
            return id to generation
        }
        val direct = root.stringOrNull("activationId")?.take(64) ?: return null
        return direct to 0L
    }

    private fun readyReport(generation: Long): String =
        RendererReadyReport.build(
            generation,
            RuntimeSupportAssessment.assess(componentProbePassed = RuntimeComponentProbe.passed),
            runtimeSupport?.takeIf { it.first == generation }?.second,
        )

    private fun rereportReady() {
        val generation = liveGeneration
        if (generation == 0L) return
        handshake.supportChanged(generation)
        runCatching { onCapabilitiesChanged() }
    }

    private fun onDocumentEvent(generation: Long, event: String, code: String?) {
        log.event(event, mapOf("generation" to generation, "code" to code))
        if (event == RuntimeDocumentEvent.DOCUMENT_FAILED) {
            handshake.fail(generation, "runtime_load_failed:${code ?: "unknown"}".take(64))
        }
    }

    private suspend fun onRendererGone(dead: Long, didCrash: Boolean) {
        log.event("render_process_gone", mapOf("generation" to dead, "current" to liveGeneration))
        if (dead == 0L || dead != liveGeneration) return
        recreate(if (didCrash) "renderer_process_crashed" else "renderer_process_terminated")
    }

    companion object {
        private val LIVE_CODEC_NAME = Regex("^[A-Za-z0-9._-]{1,128}$")
        const val MAX_ENVELOPE_CHARS = 8 * 1024 * 1024
    }
}

private fun JsonObject.stringOrNull(key: String): String? =
    this[key]?.jsonPrimitive?.contentOrNull

/** Writes renderer lifecycle events to logcat under one filterable tag. */
object AndroidRendererLog : RendererLog {
    const val TAG = "TilecastRenderer"

    override fun event(name: String, fields: Map<String, Any?>) {
        val line = RendererLog.render(name, fields)
        val failure = name.endsWith("_failed") || name == "render_process_gone" || name == "connected_retry_scheduled"
        runCatching { if (failure) Log.w(TAG, line) else Log.i(TAG, line) }
    }
}
