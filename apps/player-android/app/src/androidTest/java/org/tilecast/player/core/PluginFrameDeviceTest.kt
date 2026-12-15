package org.tilecast.player.core

import android.util.Base64
import android.view.ViewGroup
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import java.io.InputStream
import java.io.OutputStream
import java.net.ServerSocket
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.time.Instant
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread
import kotlin.coroutines.resume
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.tilecast.player.security.KeystoreCredentialStore

/**
 * Runs an external Plugin surface on-device through the production Player
 * Core: the stub serves a schema-20 manifest with one image item and the
 * shared security corpus Plugin frame
 * (packages/player-contracts/fixtures/extension-security/plugin.js), built
 * by `frames.mjs build` and pinned by frames.test.mjs.
 *
 * The test asserts the verified fetch with the device credential, a Plugin
 * frame grant beside the presentation, a surface that claims its slot (the
 * probe claims only when no in-frame vector escaped), no request at the
 * canary, a credential that never reaches the page, and a removal that
 * clears the surface.
 */
class PluginFrameDeviceTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    private class StubServer(val frame: ByteArray) {
        val installationId = UUID.randomUUID().toString()
        val sessionId = UUID.randomUUID().toString()
        val screenId = UUID.randomUUID().toString()
        val pollSecret = "s".repeat(43)
        val enrollmentToken = "e".repeat(43)
        val credential = "tc_device_" + "p".repeat(26) + "." + "q".repeat(43)
        val heroAsset = UUID.randomUUID().toString()
        val heroVariant = UUID.randomUUID().toString()
        val imageItem = UUID.randomUUID().toString()
        val playlistId = UUID.randomUUID().toString()
        val frameHits = AtomicInteger(0)
        val frameAuthorized = AtomicInteger(0)
        val canaryHits = CopyOnWriteArrayList<String>()
        private val pairingPolls = AtomicInteger(0)
        val payload: ByteArray = Base64.decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
            Base64.DEFAULT,
        )
        val digest = sha256Hex(payload)
        val frameDigest = sha256Hex(frame)
        val packageDigest = sha256Hex("acme-security-package".toByteArray(StandardCharsets.UTF_8))
        private val socket = ServerSocket(0)
        val port: Int = socket.localPort
        val url: String get() = "http://127.0.0.1:$port"
        private val latch = CountDownLatch(1)
        /**
         * The Runtime refuses an external entry valid for more than five
         * minutes, so the test sets this just before it pairs.
         */
        @Volatile var validUntil: String = Instant.now().plusSeconds(240).toString()

        fun pluginEntry() = "{\"id\":\"$PLUGIN_ID\",\"type\":\"external_plugin\",\"version\":1," +
            "\"definitionVersion\":1," +
            "\"package\":{\"packageId\":\"acme.security\",\"packageDigest\":\"sha256:$packageDigest\"," +
            "\"contributionId\":\"$PLUGIN_ID\"," +
            "\"frame\":{\"sha256\":\"$frameDigest\",\"fileSize\":${frame.size},\"downloadPath\":\"$FRAME_PATH\"}}," +
            "\"runtime\":{\"surfaces\":[\"strip.bottom\"],\"tier\":\"ambient\"}," +
            "\"state\":{\"canary\":\"$url/tc-canary\",\"label\":\"device\",\"slot\":\"strip.bottom\",\"visible\":true}," +
            "\"validUntil\":\"$validUntil\"}"

        fun manifestJson() = "{" +
            "\"schemaVersion\":20,\"manifestVersion\":3,\"screenId\":\"$screenId\",\"mode\":\"presentation\"," +
            "\"assets\":[{\"assetId\":\"$heroAsset\",\"variantId\":\"$heroVariant\",\"sha256\":\"$digest\"," +
            "\"fileSize\":${payload.size},\"mimeType\":\"image/png\"," +
            "\"downloadPath\":\"/api/v1/player/assets/$heroAsset/variants/$heroVariant\"}]," +
            "\"playlist\":{\"id\":\"$playlistId\",\"items\":[" +
            "{\"id\":\"$imageItem\",\"assetId\":\"$heroAsset\",\"variantId\":\"$heroVariant\"," +
            "\"assetType\":\"image\",\"deliveryPolicy\":\"download\",\"durationMs\":60000," +
            "\"fitMode\":\"cover\",\"transition\":\"none\"}]}," +
            "\"playlists\":[],\"schedules\":[],\"websites\":[],\"widgets\":[],\"dataSources\":[]," +
            "\"plugins\":[${pluginEntry()}],\"layouts\":[]}"

        fun start() {
            thread(name = "stub-plugin-server", isDaemon = true) {
                latch.countDown()
                while (!socket.isClosed) {
                    try {
                        val client = socket.accept()
                        thread(name = "stub-plugin-conn", isDaemon = true) {
                            runCatching { serve(client.getInputStream(), client.getOutputStream()) }
                            runCatching { client.close() }
                        }
                    } catch (_: Exception) {
                        return@thread
                    }
                }
            }
            latch.await(5, TimeUnit.SECONDS)
        }

        fun stop() {
            runCatching { socket.close() }
        }

        private fun readLine(input: InputStream): String? {
            val line = StringBuilder()
            while (true) {
                val byte = input.read()
                if (byte < 0) return if (line.isEmpty()) null else line.toString()
                if (byte == '\n'.code) break
                if (byte != '\r'.code) line.append(byte.toChar())
            }
            return line.toString()
        }

        private fun serve(input: InputStream, out: OutputStream) {
            val requestLine = readLine(input) ?: return
            val parts = requestLine.split(" ")
            if (parts.size < 2) return
            val headers = mutableMapOf<String, String>()
            while (true) {
                val line = readLine(input) ?: break
                if (line.isEmpty()) break
                headers[line.substringBefore(":").trim().lowercase()] = line.substringAfter(":").trim()
            }
            val contentLength = headers["content-length"]?.toIntOrNull() ?: 0
            var read = 0
            val body = ByteArray(contentLength)
            while (read < contentLength) {
                val next = input.read(body, read, contentLength - read)
                if (next < 0) break
                read += next
            }
            val (status, bytes, extra, contentType) = route(parts[0], parts[1].substringBefore("?"), headers)
            val head = "HTTP/1.1 $status\r\nContent-Type: $contentType\r\n$extra" +
                "Content-Length: ${bytes.size}\r\nConnection: close\r\n\r\n"
            out.write(head.toByteArray(StandardCharsets.UTF_8))
            out.write(bytes)
            out.flush()
        }

        private fun route(method: String, path: String, headers: Map<String, String>): Route {
            fun json(status: String, body: String, extra: String = "") =
                Route(status, body.toByteArray(StandardCharsets.UTF_8), extra, "application/json")
            if (path.startsWith("/tc-canary")) {
                canaryHits += path
                return Route("204 No Content", ByteArray(0), "", "text/plain")
            }
            if (method == "GET" && path == "/api/v1/system/identity") {
                return json(
                    "200 OK",
                    """{"data":{"product":"tilecast","installationId":"$installationId","organizationName":"Test Org","apiVersion":"1","pairingEnabled":true}}""",
                )
            }
            if (method == "POST" && path == "/api/v1/player/pairing-sessions") {
                val expires = Instant.now().plusSeconds(600).toString()
                return json(
                    "200 OK",
                    """{"data":{"id":"$sessionId","code":"PLG333","pollSecret":"$pollSecret","expiresAt":"$expires","pollingIntervalSeconds":1,"approvalUrl":"$url/approve","organizationName":"Test Org"}}""",
                )
            }
            if (method == "GET" && path == "/api/v1/player/pairing-sessions/$sessionId") {
                return if (pairingPolls.getAndIncrement() == 0) {
                    json("200 OK", """{"data":{"status":"pending"}}""")
                } else {
                    json("200 OK", """{"data":{"status":"claimed","enrollmentToken":"$enrollmentToken"}}""")
                }
            }
            if (method == "POST" && path == "/api/v1/player/enroll") {
                return json(
                    "200 OK",
                    """{"data":{"screenId":"$screenId","screenName":"Plugin Screen","deviceCredential":"$credential"}}""",
                )
            }
            if (method == "GET" && path == "/api/v1/player/config") {
                return json(
                    "200 OK",
                    """{"data":{"schemaVersion":1,"configRevision":7,"generatedAt":"2026-10-05T00:00:00Z"}}""",
                    "ETag: \"config-7\"\r\n",
                )
            }
            if (method == "GET" && path == "/api/v1/player/manifest") {
                return json("200 OK", """{"data":${manifestJson()}}""", "ETag: \"manifest-v3\"\r\n")
            }
            if (method == "GET" && path == FRAME_PATH) {
                frameHits.incrementAndGet()
                if (headers["authorization"]?.contains(credential) == true) frameAuthorized.incrementAndGet()
                return Route("200 OK", frame, "", "text/html")
            }
            if (method == "GET" && path.startsWith("/api/v1/player/assets/")) {
                return Route("200 OK", payload, "", "image/png")
            }
            if (method == "POST" && path == "/api/v1/player/heartbeat") {
                return json("200 OK", """{"data":{}}""")
            }
            if (method == "GET" && path == "/api/v1/player/commands") {
                return json("200 OK", """{"data":{"items":[]}}""")
            }
            return json("404 Not Found", """{"error":{"code":"not_found","message":"no such stub route"}}""")
        }

        private data class Route(
            val status: String,
            val payload: ByteArray,
            val headers: String,
            val contentType: String,
        )
    }

    private suspend fun evaluate(view: android.webkit.WebView?, script: String): String? =
        withContext(Dispatchers.Main) {
            suspendCancellableCoroutine { cont ->
                if (view == null) cont.resume(null) else view.evaluateJavascript(script) { raw -> cont.resume(raw) }
            }
        }

    /** `granted:<height>` for a Plugin iframe served from a frame grant, `other`, or `none`. */
    private suspend fun surface(view: android.webkit.WebView?): String =
        evaluate(view, SURFACE_JS)?.trim('"') ?: "none"

    private suspend fun awaitSurface(view: android.webkit.WebView?, what: String, timeoutMs: Long = 60_000, match: (String) -> Boolean): String {
        var last = surface(view)
        return try {
            withTimeout(timeoutMs) {
                while (!match(last)) {
                    delay(250)
                    last = surface(view)
                }
                last
            }
        } catch (_: kotlinx.coroutines.TimeoutCancellationException) {
            throw AssertionError("timed out waiting for $what; last surface state $last")
        }
    }

    private fun activation(stub: StubServer, plugins: Boolean): String {
        val frames = if (plugins) {
            "[{\"kind\":\"external_plugin\",\"packageId\":\"acme.security\"," +
                "\"packageDigest\":\"${stub.packageDigest}\",\"frameDigest\":\"${stub.frameDigest}\"," +
                "\"sizeBytes\":${stub.frame.size}}]"
        } else {
            "[]"
        }
        return "{\"envelope\":{\"presentation\":{\"state\":\"playing\",\"items\":[" +
            "{\"id\":\"${stub.imageItem}\",\"kind\":\"image\"," +
            "\"src\":\"tcmedia://variant/${stub.heroAsset}/${stub.heroVariant}\"," +
            "\"durationMs\":60000,\"fitMode\":\"cover\",\"transition\":\"none\"}]}," +
            "\"plugins\":[${if (plugins) stub.pluginEntry() else ""}]}," +
            "\"content\":[{\"assetId\":\"${stub.heroAsset}\",\"variantId\":\"${stub.heroVariant}\"," +
            "\"digest\":\"${stub.digest}\",\"sizeBytes\":${stub.payload.size},\"mimeType\":\"image/png\"}]," +
            "\"frames\":$frames,\"source\":\"server_manifest\",\"clockOffsetMs\":0}"
    }

    companion object {
        private const val PLUGIN_ID = "acme.security.probe"
        private const val FRAME_PATH = "/api/v1/player/packages/acme.security/plugins/probe/frame"
        private const val SURFACE_JS =
            "(function(){var f=document.querySelector('[data-plugin=\"$PLUGIN_ID\"] iframe');" +
                "if(!f)return 'none';var src=String(f.getAttribute('src')||'');" +
                "if(src.indexOf('tcwidget:')!==0)return 'other';" +
                "return 'granted:'+Math.round(f.getBoundingClientRect().height);})()"
        private const val TEXT_JS = "document.documentElement.textContent"

        private fun sha256Hex(bytes: ByteArray): String =
            MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
    }

    @Test fun pluginSurfacesExecuteConfinedAndClear() = runBlocking {
        val frame = InstrumentationRegistry.getInstrumentation().context.assets
            .open("plugin-security-frame.html").use { it.readBytes() }
        assertTrue("fixture is the corpus Plugin frame", String(frame).contains("__tilecastExternalPlugin"))
        CoreTestFixtures.resetCoreFiles(context)
        val stub = StubServer(frame)
        stub.start()
        val credentials = KeystoreCredentialStore(
            context,
            KeystoreCredentialStore.CORE_PREFS_NAME,
            KeystoreCredentialStore.CORE_KEY_ALIAS,
        )
        credentials.clear()
        val reports = CopyOnWriteArrayList<JSONObject>()
        val host = PlayerCoreHost.get(context)
        val renderer = WebViewCoreRenderer(
            context,
            "test-host",
            "test-engine",
            report = { json ->
                reports += JSONObject(json)
                host.rendererReport(json)
            },
        )
        val scenario = ActivityScenario.launch(RendererHarnessActivity::class.java)
        try {
            host.startDrivers()
            assertTrue(host.state.value is CoreHostState.Ready)
            host.attachRendererAdapter(renderer)
            assertTrue("renderer did not start", renderer.start())
            var content: ViewGroup? = null
            scenario.onActivity { activity -> content = activity.findViewById(android.R.id.content) }
            renderer.onViewRecreated = { fresh ->
                content?.removeAllViews()
                content?.addView(fresh)
            }
            scenario.onActivity { _ -> renderer.view?.let { view -> content?.addView(view) } }
            // Preparation gates on the connected profile: wait for a ready
            // report that carries the Plugin surface ABI.
            withTimeout(120_000) {
                while (reports.none { report ->
                        report.optString("type") == "ready" &&
                            report.optJSONObject("report")
                                ?.optJSONObject("support")
                                ?.optJSONObject("declarativeCapabilities")
                                ?.optInt(RendererProfile.EXTERNAL_PLUGIN_RUNTIME_CAPABILITY) ==
                            RendererProfile.EXTERNAL_PLUGIN_RUNTIME_VERSION
                    }
                ) {
                    delay(250)
                }
            }

            stub.validUntil = Instant.now().plusSeconds(280).toString()
            val begin = host.beginPairing(stub.url)
            assertTrue("begin failed: $begin", begin.ok)
            withTimeout(30_000) {
                while (host.pairingState.value !is CorePairingState.Paired) delay(200)
            }
            val synced = host.syncManifest()
            assertTrue(
                "sync: $synced",
                synced.ok && synced.version == 3L && (synced.outcome == "prepared" || synced.outcome == "current"),
            )
            // The frame downloads once, with the device credential.
            assertEquals(1, stub.frameHits.get())
            assertEquals(1, stub.frameAuthorized.get())

            val activated = host.activatePresentation(activation(stub, plugins = true))
            assertTrue("activate: $activated", activated.ok && activated.activationId != null)
            // The surface host mounts the frame from its Plugin grant, and
            // the probe claims its strip only when nothing escaped.
            awaitSurface(renderer.view, "a claimed Plugin surface") { state ->
                state.startsWith("granted:") && (state.removePrefix("granted:").toIntOrNull() ?: 0) > 0
            }
            // Let the in-frame vectors and their passive loads finish.
            delay(8_000)
            assertEquals("canary hits: ${stub.canaryHits}", 0, stub.canaryHits.size)
            val text = evaluate(renderer.view, TEXT_JS)
            assertTrue("credential stays out of the page", text == null || !text.contains(stub.credential))
            // Activation never fetched the frame again.
            assertEquals(1, stub.frameHits.get())

            val cleared = host.activatePresentation(activation(stub, plugins = false))
            assertTrue("clear: $cleared", cleared.ok && cleared.activationId != null)
            awaitSurface(renderer.view, "the surface to clear") { it == "none" }
            assertEquals(0, stub.canaryHits.size)
            Unit
        } finally {
            scenario.close()
            host.stop()
            stub.stop()
            credentials.clear()
        }
    }
}
