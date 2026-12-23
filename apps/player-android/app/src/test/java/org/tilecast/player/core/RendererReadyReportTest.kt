package org.tilecast.player.core

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.tilecast.player.network.PlayerPresentationSupport
import org.tilecast.player.network.PresentationCapabilities
import org.tilecast.player.runtime.RuntimeBridgeProtocol.ReportedSupport
import org.tilecast.player.runtime.RuntimeSupport
import org.tilecast.player.runtime.WidgetComponentCapabilities

/**
 * Parity between the ready report the live renderer sends and the contract the
 * native crate prepares manifests against.
 *
 * `apps/player-android/renderer-profile.json` is the one definition. This test
 * rebuilds the expected report from that file plus the generated capability
 * tables, independently of how [RendererReadyReport] assembles it; the Rust
 * `packaged_profile_equals_the_live_report_contract` test rebuilds the same
 * report for the packaged profile. Both fail the build when either side adds,
 * drops, or renumbers a capability alone.
 */
class RendererReadyReportTest {
    private val full = RuntimeSupport(trustedRuntimeSupported = true, componentRuntimeSupported = true)
    private val compatOnly = RuntimeSupport(trustedRuntimeSupported = true, componentRuntimeSupported = false)
    private val untrusted = RuntimeSupport(trustedRuntimeSupported = false, componentRuntimeSupported = false)

    private val contract: JsonObject by lazy {
        // Gradle runs unit tests with the module directory as the working directory.
        val file = listOf("../renderer-profile.json", "apps/player-android/renderer-profile.json")
            .map(::File).first { it.isFile }
        Json.parseToJsonElement(file.readText()).jsonObject
    }

    /**
     * The Plugin API v2 host and the Shared Runtime services, read from the
     * canonical vocabulary rather than from the generated constants: a
     * service with a `hostCapability` needs host help, which Android does
     * not provide yet.
     */
    private val pluginServices: JsonObject by lazy {
        val file = listOf(
            "../../../packages/plugin-sdk/player-services.json",
            "packages/plugin-sdk/player-services.json",
        ).map(::File).first { it.isFile }
        Json.parseToJsonElement(file.readText()).jsonObject
    }

    private fun expectedPluginCapabilities(): Map<String, Int> {
        val host = pluginServices["host"]!!.jsonObject
        val services = pluginServices["services"]!!.jsonArray.map { it.jsonObject }
            .filter {
                it["execution"]!!.jsonPrimitive.content == "runtime" && it["hostCapability"] == null
            }
            .associate { it["name"]!!.jsonPrimitive.content to it["version"]!!.jsonPrimitive.int }
        return services + (host["capability"]!!.jsonPrimitive.content to host["version"]!!.jsonPrimitive.int)
    }

    private fun report(support: RuntimeSupport, runtime: ReportedSupport? = null): JsonObject =
        Json.parseToJsonElement(RendererReadyReport.build(7, support, runtime)).jsonObject["report"]!!.jsonObject

    /** What the shared Runtime would report on a host that proved everything. */
    private fun runtimeReportOf(sent: JsonObject): ReportedSupport {
        val support = sent["support"]!!.jsonObject
        return ReportedSupport(
            support["presentationSchemas"]!!.jsonArray.map { it.jsonPrimitive.int.toLong() }.toSet(),
            table(support["declarativeCapabilities"]!!.jsonObject).mapValues { it.value.toLong() },
            table(support["widgetComponents"]!!.jsonObject).mapValues { it.value.toLong() },
        )
    }

    private fun names(array: JsonArray) = array.map { it.jsonPrimitive.content }

    private fun table(value: JsonObject) = value.mapValues { it.value.jsonPrimitive.int }

    @Test fun aFullySupportedRendererAdvertisesExactlyTheContract() {
        val sent = report(full)
        assertEquals(names(contract["features"]!!.jsonArray), names(sent["features"]!!.jsonArray))

        val support = sent["support"]!!.jsonObject
        val schemas = contract["presentationSchemas"]!!.jsonObject
        // Component schemas are the Widget contract's, never the profile's.
        assertNull(schemas["componentRuntime"])
        assertEquals(
            schemas["baseline"]!!.jsonArray.map { it.jsonPrimitive.int } +
                WidgetComponentCapabilities.COMPONENT_PRESENTATION_SCHEMAS,
            support["presentationSchemas"]!!.jsonArray.map { it.jsonPrimitive.int },
        )
        assertEquals(listOf(1, 2, 3), support["presentationSchemas"]!!.jsonArray.map { it.jsonPrimitive.int })

        fun capability(entry: JsonObject): Pair<String, Int> {
            // The profile names an ABI and its version; nothing gates it.
            assertEquals(setOf("name", "version"), entry.keys)
            return entry["name"]!!.jsonPrimitive.content to entry["version"]!!.jsonPrimitive.int
        }
        fun capability(key: String) = capability(contract[key]!!.jsonObject)

        val declarative = PresentationCapabilities.SHARED_RUNTIME_DECLARATIVE_PRESENTATION_CAPABILITIES +
            capability("webRemote") +
            expectedPluginCapabilities() +
            capability("externalPluginRuntime") +
            contract["interaction"]!!.jsonArray.map { capability(it.jsonObject) }
        assertEquals(declarative, table(support["declarativeCapabilities"]!!.jsonObject))

        val widgets = WidgetComponentCapabilities.WIDGET_COMPONENT_CAPABILITIES + capability("externalWidgetRuntime")
        assertEquals(widgets, table(support["widgetComponents"]!!.jsonObject))
    }

    @Test fun theLiveReportAdvertisesEveryFeatureAndCapabilityPreparationAccepts() {
        val features = names(report(full)["features"]!!.jsonArray)
        // The packaged profile accepts these plugins; the live report once omitted them.
        assertTrue("plugin.countdown_bar" in features)
        assertTrue("plugin.alert_ticker" in features)
        // No surface exists for the retired plugin.
        assertFalse("plugin.brand_bug" in features)

        // environment.time is in the shared runtime table but not the legacy baseline.
        val declarative = table(report(full)["support"]!!.jsonObject["declarativeCapabilities"]!!.jsonObject)
        assertEquals(1, declarative["environment.time"])
        assertTrue(PresentationCapabilities.BASELINE_DECLARATIVE_PRESENTATION_CAPABILITIES.keys.none { it == "environment.time" })
        assertEquals(PlayerPresentationSupport.webRuntimeVersion, declarative["web.remote"])
    }

    @Test fun anUnprovenComponentRuntimeAdvertisesOnlyTheBaseline() {
        val support = report(compatOnly)["support"]!!.jsonObject
        assertEquals(listOf(1), support["presentationSchemas"]!!.jsonArray.map { it.jsonPrimitive.int })
        assertTrue(support["widgetComponents"]!!.jsonObject.isEmpty())
        assertTrue(support["declarativeCapabilities"]!!.jsonObject.isNotEmpty())
    }

    @Test fun anUntrustedRuntimeAdvertisesNoSupportAtAll() {
        val support = report(untrusted)["support"]!!.jsonObject
        assertTrue(support["presentationSchemas"]!!.jsonArray.isEmpty())
        assertTrue(support["declarativeCapabilities"]!!.jsonObject.isEmpty())
        assertTrue(support["widgetComponents"]!!.jsonObject.isEmpty())
    }

    @Test fun hostPinnedVersionsMatchTheSharedFixturesAndGeneratedTables() {
        val frames = listOf("../../../packages/player-contracts/fixtures/widget-frames.json", "packages/player-contracts/fixtures/widget-frames.json")
            .map(::File).first { it.isFile }
        val constants = Json.parseToJsonElement(frames.readText()).jsonObject["constants"]!!.jsonObject
        assertEquals(constants["capability"]!!.jsonPrimitive.content, RendererProfile.EXTERNAL_WIDGET_RUNTIME_CAPABILITY)
        assertEquals(constants["capabilityVersion"]!!.jsonPrimitive.int, RendererProfile.EXTERNAL_WIDGET_RUNTIME_VERSION)
        assertEquals(
            WidgetComponentCapabilities.COMPONENT_PRESENTATION_SCHEMA_VERSION,
            WidgetComponentCapabilities.COMPONENT_PRESENTATION_SCHEMAS.last(),
        )
    }

    @Test fun externalExecutionIsOfferedOnlyWhereTheComponentRuntimeIsTrusted() {
        val full = report(full)["support"]!!.jsonObject
        assertTrue(3 in full["presentationSchemas"]!!.jsonArray.map { it.jsonPrimitive.int })
        assertEquals(
            RendererProfile.EXTERNAL_WIDGET_RUNTIME_VERSION,
            full["widgetComponents"]!!.jsonObject[RendererProfile.EXTERNAL_WIDGET_RUNTIME_CAPABILITY]!!.jsonPrimitive.int,
        )
        // Without a proven component runtime no Widget component is offered,
        // so the frame ABI is not either.
        val compat = report(compatOnly)["support"]!!.jsonObject
        assertTrue(RendererProfile.EXTERNAL_WIDGET_RUNTIME_CAPABILITY !in compat["widgetComponents"]!!.jsonObject)
        for (support in listOf(full, compat)) {
            assertEquals(
                RendererProfile.EXTERNAL_PLUGIN_RUNTIME_VERSION,
                support["declarativeCapabilities"]!!.jsonObject[RendererProfile.EXTERNAL_PLUGIN_RUNTIME_CAPABILITY]!!
                    .jsonPrimitive.int,
            )
        }
        val untrusted = report(untrusted)["support"]!!.jsonObject
        assertTrue(RendererProfile.EXTERNAL_PLUGIN_RUNTIME_CAPABILITY !in untrusted["declarativeCapabilities"]!!.jsonObject)
    }

    @Test fun pluginApiTwoIsAdvertisedOnlyWhereTheTrustedRuntimeRuns() {
        for (support in listOf(full, compatOnly)) {
            val declarative = table(report(support)["support"]!!.jsonObject["declarativeCapabilities"]!!.jsonObject)
            for ((name, version) in expectedPluginCapabilities()) assertEquals(name, version, declarative[name])
            // Events need a transport this host does not have.
            assertFalse("player.events" in declarative)
            // Nothing in the report names a native service this build lacks.
            assertTrue(declarative.keys.none { it.startsWith("player.reference.") })
        }
        val untrusted = table(report(untrusted)["support"]!!.jsonObject["declarativeCapabilities"]!!.jsonObject)
        assertFalse("plugin.host" in untrusted)
        assertEquals(expectedPluginCapabilities(), RendererProfile.SHARED_RUNTIME_PLAYER_SERVICES +
            (RendererProfile.PLUGIN_HOST_CAPABILITY to RendererProfile.PLUGIN_HOST_VERSION))
    }

    @Test fun aRuntimeReportThatMatchesTheHostCeilingChangesNothing() {
        val ceiling = report(full)
        assertEquals(ceiling, report(full, runtimeReportOf(ceiling)))
    }

    @Test fun theRuntimeReportDecidesInsideTheHostCeiling() {
        val ceiling = runtimeReportOf(report(full))
        val clock = "widget.tilecast.clock"
        val weather = "widget.tilecast.weather"
        val runtime = ReportedSupport(
            presentationSchemas = setOf(1L, 2L, 99L),
            declarativeCapabilities = ceiling.declarativeCapabilities - "web.remote" + ("content.text" to 4_294_967_295L) +
                ("player.reference.unknown" to 1L),
            widgetComponents = mapOf(clock to 1L, weather to 9L, "widget.example.unknown" to 1L),
        )
        val support = report(full, runtime)["support"]!!.jsonObject
        // Schema 3 is not in the Runtime's report and 99 is not in the ceiling.
        assertEquals(listOf(1, 2), support["presentationSchemas"]!!.jsonArray.map { it.jsonPrimitive.int })
        val declarative = table(support["declarativeCapabilities"]!!.jsonObject)
        assertFalse("web.remote" in declarative)
        assertFalse("player.reference.unknown" in declarative)
        // A version above the ceiling is lowered to it.
        assertEquals(ceiling.declarativeCapabilities["content.text"]!!.toInt(), declarative["content.text"])
        val widgets = table(support["widgetComponents"]!!.jsonObject)
        // A lower Runtime version stays lower; a higher one is lowered; an unknown one is dropped.
        assertEquals(
            mapOf(clock to 1, weather to ceiling.widgetComponents[weather]!!.toInt()),
            widgets,
        )
    }

    @Test fun anExplicitlyEmptyRuntimeReportAdvertisesNothing() {
        val support = report(full, ReportedSupport(emptySet(), emptyMap(), emptyMap()))["support"]!!.jsonObject
        assertTrue(support["presentationSchemas"]!!.jsonArray.isEmpty())
        assertTrue(support["declarativeCapabilities"]!!.jsonObject.isEmpty())
        assertTrue(support["widgetComponents"]!!.jsonObject.isEmpty())
        // The features stay the host's own facts.
        assertEquals(names(contract["features"]!!.jsonArray), names(report(full, ReportedSupport(emptySet(), emptyMap(), emptyMap()))["features"]!!.jsonArray))
    }

    @Test fun hostFactsStillLimitAFullRuntimeReport() {
        val everything = runtimeReportOf(report(full))
        val compat = report(compatOnly, everything)["support"]!!.jsonObject
        assertEquals(listOf(1), compat["presentationSchemas"]!!.jsonArray.map { it.jsonPrimitive.int })
        assertTrue(compat["widgetComponents"]!!.jsonObject.isEmpty())
        val none = report(untrusted, everything)["support"]!!.jsonObject
        assertTrue(none["presentationSchemas"]!!.jsonArray.isEmpty())
        assertTrue(none["declarativeCapabilities"]!!.jsonObject.isEmpty())
        assertTrue(none["widgetComponents"]!!.jsonObject.isEmpty())
    }

    @Test fun theGeneratedProfileIsTheContractFile() {
        assertEquals(names(contract["features"]!!.jsonArray), RendererProfile.FEATURES)
        val webRemote = contract["webRemote"]!!.jsonObject
        assertEquals(webRemote["name"]!!.jsonPrimitive.content, RendererProfile.WEB_REMOTE_CAPABILITY)
        assertEquals(webRemote["version"]!!.jsonPrimitive.int, RendererProfile.WEB_REMOTE_VERSION)
    }
}
