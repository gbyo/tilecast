package org.tilecast.player.core

import androidx.test.platform.app.InstrumentationRegistry
import java.io.BufferedReader
import java.io.File
import java.io.OutputStream
import java.net.ServerSocket
import java.nio.charset.StandardCharsets
import java.time.Instant
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.tilecast.player.security.KeystoreCredentialStore

/**
 * Qualifies Core configuration upgrades on-device: accept revision 7,
 * upgrade to revision 8 and prove the installed projection follows,
 * then prove the lower revision 7 of a Server restored from a backup
 * replaces revision 8.
 */
class ConfigUpgradeDeviceTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    private class StubServer {
        val installationId = UUID.randomUUID().toString()
        val sessionId = UUID.randomUUID().toString()
        val screenId = UUID.randomUUID().toString()
        val pollSecret = "s".repeat(43)
        val enrollmentToken = "e".repeat(43)
        val credential = "tc_device_" + "c".repeat(26) + "." + "d".repeat(43)
        @Volatile var revision = 7
        val polls = AtomicInteger(0)
        private val socket = ServerSocket(0)
        val port: Int = socket.localPort
        val url: String get() = "http://127.0.0.1:$port"
        private val latch = CountDownLatch(1)

        private fun configJson(rev: Int) =
            """{"schemaVersion":1,"configRevision":$rev,"generatedAt":"2026-09-24T00:00:00Z","updates":{"channel":"${if (rev == 8) "stable" else "beta"}"}}"""

        fun start() {
            thread(name = "stub-config-upgrade", isDaemon = true) {
                latch.countDown()
                while (!socket.isClosed) {
                    try {
                        socket.accept().use { client ->
                            handle(client.getInputStream().bufferedReader(), client.getOutputStream())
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

        private fun handle(reader: BufferedReader, out: OutputStream) {
            val requestLine = reader.readLine() ?: return
            val parts = requestLine.split(" ")
            if (parts.size < 2) return
            val method = parts[0]
            val path = parts[1].substringBefore("?")
            var contentLength = 0
            var authorization: String? = null
            var ifNoneMatch: String? = null
            while (true) {
                val line = reader.readLine() ?: break
                if (line.isEmpty()) break
                if (line.startsWith("Content-Length:", ignoreCase = true)) {
                    contentLength = line.substringAfter(":").trim().toIntOrNull() ?: 0
                }
                if (line.startsWith("Authorization:", ignoreCase = true)) {
                    authorization = line.substringAfter(":").trim()
                }
                if (line.startsWith("If-None-Match:", ignoreCase = true)) {
                    ifNoneMatch = line.substringAfter(":").trim()
                }
            }
            val bodyChars = CharArray(contentLength)
            var read = 0
            while (read < contentLength) {
                val next = reader.read(bodyChars, read, contentLength - read)
                if (next < 0) break
                read += next
            }
            val body = String(bodyChars, 0, read)
            val (status, contentType, payload, headers) = route(method, path, body, authorization, ifNoneMatch)
            val head = "HTTP/1.1 $status\r\nContent-Type: $contentType\r\n$headers" +
                "Content-Length: ${payload.size}\r\nConnection: close\r\n\r\n"
            out.write(head.toByteArray(StandardCharsets.UTF_8))
            out.write(payload)
            out.flush()
        }

        private data class Route(
            val status: String,
            val contentType: String,
            val payload: ByteArray,
            val headers: String,
        )

        private fun json(status: String, payload: String, headers: String = "") =
            Route(status, "application/json", payload.toByteArray(StandardCharsets.UTF_8), headers)

        private fun route(
            method: String,
            path: String,
            body: String,
            authorization: String?,
            ifNoneMatch: String?,
            ): Route {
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
                    """{"data":{"id":"$sessionId","code":"UPG444","pollSecret":"$pollSecret","expiresAt":"$expires","pollingIntervalSeconds":1,"approvalUrl":"$url/approve","organizationName":"Test Org"}}""",
                )
            }
            if (method == "GET" && path == "/api/v1/player/pairing-sessions/$sessionId") {
                if (authorization != "Pairing $pollSecret") {
                    return json("401 Unauthorized", """{"error":{"code":"unauthorized","message":"bad poll secret"}}""")
                }
                return if (polls.getAndIncrement() == 0) {
                    json("200 OK", """{"data":{"status":"pending"}}""")
                } else {
                    json("200 OK", """{"data":{"status":"claimed","enrollmentToken":"$enrollmentToken"}}""")
                }
            }
            if (method == "POST" && path == "/api/v1/player/enroll") {
                if (!body.contains(enrollmentToken)) {
                    return json("400 Bad Request", """{"error":{"code":"bad_token","message":"wrong token"}}""")
                }
                return json(
                    "200 OK",
                    """{"data":{"screenId":"$screenId","screenName":"Upgrade Screen","deviceCredential":"$credential"}}""",
                )
            }
            if (method == "GET" && path == "/api/v1/player/config") {
                val rev = revision
                if (ifNoneMatch == "\"config-$rev\"") {
                    return Route("304 Not Modified", "application/json", ByteArray(0), "")
                }
                return json("200 OK", """{"data":${configJson(rev)}}""", "ETag: \"config-$rev\"\r\n")
            }
            if (method == "GET" && path == "/api/v1/player/manifest") {
                return json("404 Not Found", """{"error":{"code":"not_found","message":"no manifest"}}""")
            }
            if (method == "POST" && path == "/api/v1/player/heartbeat") {
                return json("200 OK", """{"data":{}}""")
            }
            return json("404 Not Found", """{"error":{"code":"not_found","message":"no such stub route"}}""")
        }
    }

    private suspend fun awaitPaired(host: PlayerCoreHost, timeoutMs: Long = 30_000) = coroutineScope {
        try {
            withTimeout(timeoutMs) {
                while (true) {
                    if (host.pairingState.value is CorePairingState.Paired) return@withTimeout
                    delay(200)
                }
                error("unreachable")
            }
        } catch (_: kotlinx.coroutines.TimeoutCancellationException) {
            throw AssertionError("timed out waiting for Paired; last=${host.pairingState.value}")
        }
    }

    private fun installedRevision(): JSONObject =
        JSONObject(File(context.filesDir, "player-core/installed-config.json").readText())

    @Test fun configUpgradeAppliesAndRestoredRevisionApplies() = runBlocking {
        CoreTestFixtures.resetCoreFiles(context)
        val stub = StubServer()
        stub.start()
        val credentials = KeystoreCredentialStore(
            context,
            KeystoreCredentialStore.CORE_PREFS_NAME,
            KeystoreCredentialStore.CORE_KEY_ALIAS,
        )
        credentials.clear()
        val host = PlayerCoreHost.get(context)
        try {
            host.startDrivers()
            assertTrue(host.state.value is CoreHostState.Ready)
            val begin = host.beginPairing(stub.url)
            assertTrue("begin failed: $begin", begin.ok)
            awaitPaired(host)

            // The link may auto-sync first; either way revision 7 lands.
            val first = host.syncConfig()
            assertTrue(
                "first sync: $first",
                first.ok && first.revision == 7L &&
                    (first.outcome == "accepted" || first.outcome == "unchanged"),
            )
            assertEquals(7, installedRevision().getLong("configRevision"))
            assertEquals("beta", installedRevision().getJSONObject("platform").getJSONObject("updates").getString("channel"))

            stub.revision = 8
            val upgraded = host.syncConfig()
            assertTrue(
                "upgrade sync: $upgraded",
                upgraded.ok && upgraded.outcome == "accepted" && upgraded.revision == 8L,
            )
            assertEquals(8, installedRevision().getLong("configRevision"))
            assertEquals("stable", installedRevision().getJSONObject("platform").getJSONObject("updates").getString("channel"))
            host.refreshStatus()
            assertEquals(8L, (host.state.value as? CoreHostState.Ready)?.status?.configRevision)

            // A restored Server answers with a lower revision; it replaces 8.
            stub.revision = 7
            val restored = host.syncConfig()
            assertTrue(
                "restored sync: $restored",
                restored.ok && restored.revision == 7L &&
                    (restored.outcome == "accepted" || restored.outcome == "unchanged"),
            )
            assertEquals(7, installedRevision().getLong("configRevision"))
            assertEquals("beta", installedRevision().getJSONObject("platform").getJSONObject("updates").getString("channel"))
        } finally {
            host.stop()
            stub.stop()
            credentials.clear()
        }
    }
}
