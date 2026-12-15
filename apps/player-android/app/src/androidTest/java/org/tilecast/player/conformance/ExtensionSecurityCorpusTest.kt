package org.tilecast.player.conformance

import android.webkit.WebResourceResponse
import android.webkit.WebView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.webkit.WebViewCompat
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Test
import org.junit.runner.RunWith
import org.tilecast.player.runtime.FrameAuthorization
import org.tilecast.player.runtime.MediaAuthorization
import org.tilecast.player.runtime.RuntimeBridgeProtocol
import org.tilecast.player.runtime.TcMediaBridge
import org.tilecast.player.runtime.TcWidgetBridge
import org.tilecast.player.runtime.TrustedRuntimeEndpoint
import org.tilecast.player.runtime.TrustedRuntimeOrigin
import org.tilecast.player.runtime.TrustedRuntimeWebView

/**
 * Android adapter for the shared external extension security corpus
 * (packages/player-contracts/fixtures/extension-security).
 *
 * Driven by apps/player-android/conformance/run-security.sh, which
 * packages/player-runtime/conformance/security.mjs --engine android calls.
 * The driver pushes the corpus fixture, the built security-host.js and the
 * fixture store; it runs the canary on the host and reverses its port to
 * the device.
 *
 * Delivery path under test: the production [TrustedRuntimeWebView] (its
 * WebView settings, request interception, top-level and subframe
 * navigation guard, and origin-scoped document-start injection), the
 * packaged Runtime document at the app-owned origin, and the production
 * [TcWidgetBridge] and [TcMediaBridge] responses with their sandbox
 * policies. The script mounts the Widget through the production sandbox
 * executor and the Plugin through the production surface host.
 *
 * Two parts are the test's own. The frame and media tokens are minted
 * here in the production URI forms, because the native grant table is
 * not reachable without a full Player Core activation; the native renderer
 * tests cover that table. The two control frames get the weakened test
 * policy from vectors.json in place of the production header, and only
 * those two tokens do.
 *
 * The conformance runner object replaces the product bridge bootstrap, as
 * on Windows, and reports through the production web message listener.
 */
@RunWith(AndroidJUnit4::class)
class ExtensionSecurityCorpusTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val random = SecureRandom()

    private class Grants(
        val frames: Set<FrameAuthorization.AuthorizedFrame>,
        val frameFiles: Map<String, String>,
        val controlPolicies: Map<String, String>,
        val media: Set<MediaAuthorization.AuthorizedMedia>,
        val mediaFiles: Map<String, String>,
        val mimeByVariant: Map<String, String>,
        val fixtureJson: String,
    )

    @Test
    fun runSecurityCorpus() {
        val args = InstrumentationRegistry.getArguments()
        val root = File(
            args.getString("conformanceRoot")
                ?: error("security: -e conformanceRoot <device dir> is required"),
        )
        val context = instrumentation.targetContext
        val outDir = File(context.filesDir, "conformance/out/security").apply {
            deleteRecursively()
            mkdirs()
        }
        val resultFile = File(outDir, "result.json")
        val failure = AtomicReference<String?>(null)
        val result = AtomicReference<String?>(null)
        val notes = JSONArray()
        try {
            val fixtureText = File(root, "in/security.fixture.json").readText()
            val fixture = JSONObject(fixtureText)
            val hostSource = File(root, "in/security-host.js").readText()
            require(hostSource.length <= 1024 * 1024) { "the host script is too large" }
            val security = fixture.getJSONObject("security")
            // The canary must be reachable from this device, not only from
            // the host, or a run with no hits proves nothing.
            security.optString("deviceHarness").takeIf { it.isNotEmpty() }?.let { harness ->
                val reached = runCatching {
                    val connection = URL(harness).openConnection() as HttpURLConnection
                    connection.connectTimeout = 5000
                    connection.readTimeout = 5000
                    try {
                        connection.responseCode
                    } finally {
                        connection.disconnect()
                    }
                }
                val outcome = reached.getOrNull()?.toString()
                    ?: reached.exceptionOrNull()?.let { "${it.javaClass.simpleName}: ${it.message.orEmpty().take(160)}" }
                notes.put("device canary request: $outcome")
            }
            val grants = mintGrants(fixture, fixtureText, File(root, "cas"), File(context.filesDir, "conformance/grants"))
            val observationMs = security.optLong("observationMs", 3000)
            val done = CountDownLatch(1)
            val scenario = ActivityScenario.launch(ConformanceActivity::class.java)
            var webView: WebView? = null
            var owner: TrustedRuntimeWebView? = null
            scenario.onActivity { activity ->
                val runtime = TrustedRuntimeWebView(
                    activity,
                    onRuntimeMessage = { payload, _, _ ->
                        val message = runCatching { JSONObject(payload) }.getOrNull()
                        if (message?.optString("tcConformance") == "finish") {
                            result.compareAndSet(null, message.optJSONObject("result")?.toString() ?: "null")
                            done.countDown()
                        }
                    },
                    documentStartScript = bootstrap(grants.fixtureJson, hostSource),
                    mediaInterceptor = { url, range -> serve(grants, url, range) },
                    onRendererGone = { _, crashed ->
                        failure.compareAndSet(null, "the renderer process ended (crashed=$crashed)")
                        done.countDown()
                    },
                )
                when (val endpoint = runtime.create()) {
                    is TrustedRuntimeEndpoint.Unsupported -> {
                        failure.set("unsupported WebView: ${endpoint.reason}")
                        done.countDown()
                    }
                    is TrustedRuntimeEndpoint.Ready -> {
                        val viewport = fixture.optJSONObject("viewport")
                        endpoint.webView.layoutParams = android.view.ViewGroup.LayoutParams(
                            viewport?.optInt("width", 1280) ?: 1280,
                            viewport?.optInt("height", 720) ?: 720,
                        )
                        activity.container.addView(endpoint.webView)
                        webView = endpoint.webView
                        owner = runtime
                    }
                }
            }
            // Widget, Widget control, three Plugin phases and the Plugin
            // control each observe for observationMs, plus mount time.
            val budgetMs = observationMs * 8 + 120_000
            if (!done.await(budgetMs, TimeUnit.MILLISECONDS)) failure.compareAndSet(null, "timed out")
            scenario.onActivity { _ -> webView?.let { view -> owner?.destroy(view) } }
            scenario.close()
        } catch (error: Throwable) {
            failure.compareAndSet(null, "${error.javaClass.simpleName}: ${error.message}")
        }
        val engine = JSONObject().put("userAgent", runCatching { android.webkit.WebSettings.getDefaultUserAgent(context) }.getOrNull())
        WebViewCompat.getCurrentWebViewPackage(context)?.let { pkg ->
            engine.put("webViewPackage", pkg.packageName).put("webViewVersion", pkg.versionName)
        }
        val observed = result.get()?.let { runCatching { JSONObject(it) }.getOrNull() } ?: JSONObject()
        val pageNotes = observed.optJSONArray("notes") ?: JSONArray()
        for (index in 0 until notes.length()) pageNotes.put(notes.get(index))
        observed.put("notes", pageNotes)
        observed.put("engine", engine)
        if (!observed.has("userAgent")) observed.put("userAgent", engine.opt("userAgent"))
        observed.put("device", JSONObject()
            .put("sdk", android.os.Build.VERSION.SDK_INT)
            .put("model", android.os.Build.MODEL)
            .put("television", context.packageManager.hasSystemFeature("android.software.leanback")))
        failure.get()?.let { observed.put("failure", it) }
        resultFile.writeText(observed.toString(2))
    }

    /**
     * Verifies every fixture object against its digest, copies it into
     * app storage, and mints grants in the production URI forms. Returns
     * the fixture with every content address replaced by its grant URI.
     */
    private fun mintGrants(fixture: JSONObject, fixtureText: String, casRoot: File, grantDir: File): Grants {
        grantDir.deleteRecursively()
        grantDir.mkdirs()
        // Rewrite the driver's own text: org.json would escape every slash.
        var serialized = fixtureText
        val frames = mutableSetOf<FrameAuthorization.AuthorizedFrame>()
        val frameFiles = mutableMapOf<String, String>()
        val controlPolicies = mutableMapOf<String, String>()
        val frameMap = fixture.getJSONObject("frames")
        for (name in frameMap.keys()) {
            val frame = frameMap.getJSONObject(name)
            val digest = frame.getString("uri").removePrefix("tcframe://sha256/")
            val kind = when (frame.getString("kind")) {
                "widget" -> FrameAuthorization.Kind.WIDGET
                "plugin" -> FrameAuthorization.Kind.EXTERNAL_PLUGIN
                else -> error("frame $name has no kind")
            }
            val file = verifiedCopy(casRoot, digest, grantDir)
            val token = hex(32)
            frames += FrameAuthorization.AuthorizedFrame(token, kind, file.length())
            frameFiles[token] = file.path
            frame.optString("controlPolicy").takeIf { it.isNotEmpty() }?.let { policy ->
                require(policy.none { it == '\r' || it == '\n' }) { "frame $name control policy is not a header value" }
                controlPolicies[token] = policy
            }
            val addressed = "tcframe://sha256/$digest"
            require(serialized.contains(addressed)) { "the fixture never uses $addressed" }
            serialized = serialized.replace(addressed, "${FrameAuthorization.SCHEME}://cap/$token")
        }
        val media = mutableSetOf<MediaAuthorization.AuthorizedMedia>()
        val mediaFiles = mutableMapOf<String, String>()
        val mimeByVariant = mutableMapOf<String, String>()
        val mediaMap = fixture.optJSONObject("media") ?: JSONObject()
        for (name in mediaMap.keys()) {
            val digest = mediaMap.getString(name).removePrefix("tcmedia://sha256/")
            val file = verifiedCopy(casRoot, digest, grantDir)
            val head = file.inputStream().use { input -> ByteArray(8).also { input.read(it) } }
            require(head.contentEquals(byteArrayOf(-119, 80, 78, 71, 13, 10, 26, 10))) { "media $name is not PNG" }
            val asset = UUID.randomUUID().toString()
            val variant = UUID.randomUUID().toString()
            media += MediaAuthorization.AuthorizedMedia(asset, variant)
            mediaFiles[variant] = file.path
            mimeByVariant[variant] = "image/png"
            serialized = serialized.replace("tcmedia://sha256/$digest", "${MediaAuthorization.SCHEME}://variant/$asset/$variant")
        }
        require(!serialized.contains("tcframe://sha256/")) { "the fixture names a frame outside its frames map" }
        require(!serialized.contains("tcmedia://sha256/")) { "the fixture names media outside its media map" }
        return Grants(frames, frameFiles, controlPolicies, media, mediaFiles, mimeByVariant, serialized)
    }

    private fun verifiedCopy(casRoot: File, digest: String, grantDir: File): File {
        require(digest.matches(Regex("[0-9a-f]{64}"))) { "not a content address: $digest" }
        val source = File(casRoot, "sha256/${digest.take(2)}/$digest")
        val bytes = source.readBytes()
        val actual = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
        require(actual == digest) { "object $digest failed verification" }
        return File(grantDir, digest).apply { writeBytes(bytes) }
    }

    /** The production interceptor's dispatch, with the two control tokens' weakened header. */
    private fun serve(grants: Grants, url: String, range: String?): WebResourceResponse? {
        if (url.substringBefore('#').startsWith("${FrameAuthorization.SCHEME}:")) {
            val resolved = TcWidgetBridge.resolve(url, grants.frames, grants.frameFiles, range) ?: return null
            val control = FrameAuthorization.tokenOf(url)?.let(grants.controlPolicies::get)
            return TcWidgetBridge.toResponse(if (control != null && resolved.file != null) resolved.copy(policy = control) else resolved)
        }
        val resolved = TcMediaBridge.resolve(url, grants.media, grants.mediaFiles, grants.mimeByVariant, range)
            ?: return null
        return TcMediaBridge.toResponse(resolved)
    }

    /**
     * The runner object the shared host needs, then the host itself. The
     * production listener already confines the script to the app-owned
     * origin; the guard keeps it out of any same-origin child document too.
     */
    private fun bootstrap(fixtureJson: String, hostSource: String): String =
        "(function(){\n" +
            "if (window.parent !== window || location.origin !== ${JSONObject.quote(TrustedRuntimeOrigin.origin)}) return;\n" +
            "var bridgeName = ${JSONObject.quote(RuntimeBridgeProtocol.BRIDGE_NAME)};\n" +
            "globalThis.__tilecastConformanceRunner = Object.freeze({\n" +
            "fixture: $fixtureJson,\n" +
            "snapshot: function () { return Promise.resolve(); },\n" +
            "finish: function (result) { window[bridgeName].postMessage(JSON.stringify({ tcConformance: 'finish', result: result })); }\n" +
            "});\n" +
            hostSource +
            "\n})();"

    private fun hex(bytes: Int): String =
        ByteArray(bytes).also(random::nextBytes).joinToString("") { "%02x".format(it) }
}
