package org.tilecast.player.core

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.tilecast.player.network.PresentationCapabilities
import org.tilecast.player.runtime.RuntimeBridgeProtocol
import org.tilecast.player.runtime.RuntimeSupport
import org.tilecast.player.runtime.RuntimeSupportAssessment
import org.tilecast.player.runtime.WidgetComponentCapabilities

/**
 * The `ready` report a live renderer sends Core.
 *
 * The shared Runtime reports its own support with `ready`, and that report is
 * the authority on what it can render. This host adds only what it proved
 * itself: the installed WebView runs the trusted Runtime and the Widget
 * component probe passed. Those facts set a ceiling, built from generated
 * definitions only. Features, schemas, and the
 * host-provided capabilities come from `apps/player-android/renderer-profile.json`;
 * the declarative table from the shared presentation capability contract; the
 * Widget components and component schemas from the Widget contract. The report
 * keeps a Runtime entry only when the ceiling has it, at the lower version.
 *
 * A Runtime that sends no support report gets the ceiling itself, as before
 * the Runtime reported support. Core then keeps the report inside the
 * packaged profile, which the native crate builds from the same sources.
 */
object RendererReadyReport {
    fun build(
        generation: Long,
        support: RuntimeSupport,
        runtime: RuntimeBridgeProtocol.ReportedSupport? = null,
    ): String {
        val ceilingSchemas = RuntimeSupportAssessment.schemasFor(support)
        val ceilingDeclarative = declarativeCapabilities(support)
        val ceilingWidgets = widgetComponents(support)
        val schemas = if (runtime == null) ceilingSchemas else ceilingSchemas.filter { it.toLong() in runtime.presentationSchemas }
        val declarative = if (runtime == null) ceilingDeclarative else clip(runtime.declarativeCapabilities, ceilingDeclarative)
        val widgets = if (runtime == null) ceilingWidgets else clip(runtime.widgetComponents, ceilingWidgets)
        return buildJsonObject {
            put("type", "ready")
            put("generation", generation)
            put(
                "report",
                buildJsonObject {
                    put("features", JsonArray(RendererProfile.FEATURES.map { JsonPrimitive(it) }))
                    put(
                        "support",
                        buildJsonObject {
                            put("presentationSchemas", JsonArray(schemas.map { JsonPrimitive(it) }))
                            put("declarativeCapabilities", table(declarative))
                            put("widgetComponents", table(widgets))
                        },
                    )
                },
            )
        }.toString()
    }

    /** The Runtime's entries that the ceiling also has, at the lower version. */
    private fun clip(runtime: Map<String, Long>, ceiling: Map<String, Int>): Map<String, Int> =
        ceiling.mapNotNull { (name, version) ->
            runtime[name]?.let { reported -> name to minOf(reported, version.toLong()).toInt() }
        }.toMap()

    private fun table(entries: Map<String, Int>): JsonObject =
        buildJsonObject { for ((name, version) in entries) put(name, version) }

    /**
     * An untrusted runtime advertises nothing: the server must not negotiate
     * content this build cannot render.
     */
    fun declarativeCapabilities(support: RuntimeSupport): Map<String, Int> {
        if (!support.trustedRuntimeSupported) return emptyMap()
        val entries = LinkedHashMap<String, Int>()
        entries.putAll(PresentationCapabilities.SHARED_RUNTIME_DECLARATIVE_PRESENTATION_CAPABILITIES)
        entries[RendererProfile.WEB_REMOTE_CAPABILITY] = RendererProfile.WEB_REMOTE_VERSION
        // The install script sets externalPluginFrames, so the shared
        // Runtime announces external Plugin surfaces on a trusted WebView.
        entries[RendererProfile.EXTERNAL_PLUGIN_RUNTIME_CAPABILITY] = RendererProfile.EXTERNAL_PLUGIN_RUNTIME_VERSION
        // The install script sets interaction, so the Runtime runs visitor
        // sessions.
        entries[RendererProfile.INTERACTION_SESSION_CAPABILITY] = RendererProfile.INTERACTION_SESSION_VERSION
        // Plugin API v2: the same shared Runtime hosts it on this WebView,
        // with the services the generated contract names. A host-assisted
        // service such as player.events is not in that list.
        entries[RendererProfile.PLUGIN_HOST_CAPABILITY] = RendererProfile.PLUGIN_HOST_VERSION
        entries.putAll(RendererProfile.SHARED_RUNTIME_PLAYER_SERVICES)
        return entries
    }

    fun widgetComponents(support: RuntimeSupport): Map<String, Int> {
        if (!support.componentRuntimeSupported) return emptyMap()
        val entries = LinkedHashMap<String, Int>(WidgetComponentCapabilities.WIDGET_COMPONENT_CAPABILITIES)
        // The frame execution ABI is one capability for every downloaded
        // Widget, not a discovered component: component schemas never
        // imply it.
        entries[RendererProfile.EXTERNAL_WIDGET_RUNTIME_CAPABILITY] = RendererProfile.EXTERNAL_WIDGET_RUNTIME_VERSION
        return entries
    }
}
