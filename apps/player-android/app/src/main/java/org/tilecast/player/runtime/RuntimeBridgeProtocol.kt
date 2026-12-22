package org.tilecast.player.runtime

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull

/** Typed subset of `TilecastRuntimeHostV1` messages crossing the Android bridge.
 *
 * Widget component payloads stay opaque: the host forwards the JSON it was
 * given without interpreting `type`. There is intentionally no `when` over
 * widget types anywhere in this package; a future Widget must require zero
 * Android code.
 */
object RuntimeBridgeProtocol {
    const val CONTRACT_VERSION = 1
    const val HOST_GLOBAL = "tilecastRuntimeHost"
    const val BRIDGE_NAME = "tilecastRuntimeHostV1"

    private val json = Json { ignoreUnknownKeys = true }

    // ------------------------------------------------ host -> runtime -------

    sealed interface HostMessage {
        data class Presentation(val body: JsonObject, val activationId: String?, val generation: Long?) : HostMessage
        data class Plugins(val body: JsonObject) : HostMessage
        data class Identify(val body: JsonObject) : HostMessage
        data class Command(val body: JsonObject) : HostMessage
        data class DiscoveredServer(val body: JsonObject) : HostMessage
    }

    /** Strict envelope parse. Unknown `type` values and malformed bodies are refused. */
    fun parseHostMessage(raw: String): Result<HostMessage> = runCatching {
        if (raw.isBlank() || raw.length > 2_000_000) throw IllegalArgumentException("message refused")
        val obj = json.parseToJsonElement(raw).jsonObject
        when (obj["type"]?.jsonPrimitive?.contentOrNull) {
            "presentation" -> {
                val activation = obj["activation"]?.jsonObject
                HostMessage.Presentation(
                    body = obj,
                    activationId = activation?.get("activationId")?.jsonPrimitive?.contentOrNull?.take(64),
                    generation = activation?.get("generation")?.jsonPrimitive?.longOrNull,
                )
            }
            "plugins" -> HostMessage.Plugins(obj)
            "identify" -> HostMessage.Identify(obj)
            "command" -> HostMessage.Command(obj)
            "discovered-server", "discovered_server" -> HostMessage.DiscoveredServer(obj)
            else -> throw IllegalArgumentException("unknown message type")
        }
    }

    // ------------------------------------------------ runtime -> host -------

    /** Evidence vocabulary the supervisor understands (contract `EVIDENCE_KINDS`). */
    val evidenceKinds: Set<String> = setOf(
        "item-started", "item-transition", "image-shown", "video-progress",
        "widget-shown", "widget-alive", "widget-empty",
        "layout-shown", "layout-alive", "layout-zone-rendered",
        "layout-zone-declared", "layout-zone-rotating",
        "website-loaded", "website-unverifiable", "website-alive", "surface-shown",
    )

    /** Why a visitor session ended (contract `InteractionEndReason`). */
    private val interactionEndReasons: Set<String> = setOf(
        "idle_timeout", "session_limit", "content_ended", "command", "replaced",
    )

    sealed interface RuntimeReport {
        /** [support] is the Runtime's own `RuntimeSupportV1`, or null when the
         * Runtime sent none. A malformed support report refuses the whole
         * `ready`, as the Edge and Windows hosts do. */
        data class Ready(
            val contractVersion: Int,
            val runtimeVersion: String,
            val support: ReportedSupport? = null,
        ) : RuntimeReport
        data class PresentationResult(val activationId: String?, val outcome: String) : RuntimeReport
        data class Evidence(val activationId: String?, val itemId: String?, val kind: String, val zoneId: String?) : RuntimeReport
        data class PlaybackError(val activationId: String?, val itemId: String?, val message: String) : RuntimeReport

        /** A visitor session started, with its limit, or ended when [maxSessionSeconds] is null. */
        data class InteractionSession(
            val activationId: String?,
            val sessionId: String,
            val maxSessionSeconds: Long?,
        ) : RuntimeReport
    }

    /** Validates one runtime-originated report. Returns null when refused. */
    fun parseRuntimeReport(raw: String): RuntimeReport? =
        runCatching { parseReportOrThrow(raw) }.getOrNull()

    private fun parseReportOrThrow(raw: String): RuntimeReport? {
        if (raw.isBlank() || raw.length > 256_000) return null
        val obj = runCatching { json.parseToJsonElement(raw).jsonObject }.getOrNull() ?: return null
        return when (obj["type"]?.jsonPrimitive?.contentOrNull) {
            "ready" -> {
                val version = obj["contractVersion"]?.jsonPrimitive?.intOrNull ?: return null
                if (version != CONTRACT_VERSION) return null
                val runtimeVersion = obj["runtimeVersion"]?.jsonPrimitive?.contentOrNull
                    ?.take(64)?.takeIf { it.isNotBlank() } ?: return null
                val support = when (val value = obj["support"]) {
                    null, JsonNull -> null
                    else -> parseSupport(value) ?: return null
                }
                RuntimeReport.Ready(version, runtimeVersion, support)
            }
            "presentation.accepted", "presentation.rejected", "presentation-result" -> {
                val outcome = when (obj["type"]?.jsonPrimitive?.contentOrNull) {
                    "presentation.accepted" -> "accepted"
                    "presentation.rejected" -> "rejected"
                    else -> obj["outcome"]?.jsonPrimitive?.contentOrNull?.takeIf { it == "accepted" || it == "rejected" }
                        ?: return null
                }
                RuntimeReport.PresentationResult(activationOf(obj), outcome)
            }
            "evidence" -> {
                val kind = obj["kind"]?.jsonPrimitive?.contentOrNull ?: return null
                if (kind !in evidenceKinds) return null
                RuntimeReport.Evidence(
                    activationId = activationOf(obj),
                    itemId = obj["itemId"]?.jsonPrimitive?.contentOrNull?.take(128),
                    kind = kind,
                    zoneId = obj["zoneId"]?.jsonPrimitive?.contentOrNull?.take(128),
                )
            }
            "playback-error", "playback_error" -> {
                val message = obj["message"]?.jsonPrimitive?.contentOrNull
                    ?.take(240)?.takeIf { it.isNotBlank() } ?: return null
                RuntimeReport.PlaybackError(
                    activationId = activationOf(obj),
                    itemId = obj["itemId"]?.jsonPrimitive?.contentOrNull?.take(128),
                    message = message,
                )
            }
            "interaction-session" -> {
                val sessionId = obj["sessionId"]?.jsonPrimitive?.contentOrNull
                    ?.takeIf { it.isNotBlank() && it.length <= 64 } ?: return null
                val limit = when (obj["state"]?.jsonPrimitive?.contentOrNull) {
                    "active" -> obj["maxSessionSeconds"]?.let(::uint32) ?: return null
                    "ended" -> {
                        if (obj["reason"]?.jsonPrimitive?.contentOrNull !in interactionEndReasons) return null
                        null
                    }
                    else -> return null
                }
                RuntimeReport.InteractionSession(activationOf(obj), sessionId, limit)
            }
            else -> null
        }
    }

    /**
     * The live support the shared Runtime reports with `ready`. Each
     * namespace has at most [MAX_SUPPORT_ENTRIES] entries and every version
     * is a positive uint32, as the Runtime host contract requires.
     */
    data class ReportedSupport(
        val presentationSchemas: Set<Long>,
        val declarativeCapabilities: Map<String, Long>,
        val widgetComponents: Map<String, Long>,
    )

    const val MAX_SUPPORT_ENTRIES = 256
    private const val MAX_UINT32 = 4_294_967_295L
    private const val MAX_CAPABILITY_NAME = 128

    /** Parses one `RuntimeSupportV1`. Returns null for anything outside the contract. */
    fun parseSupport(value: JsonElement): ReportedSupport? {
        val obj = value as? JsonObject ?: return null
        val schemaList = obj["presentationSchemas"] as? JsonArray ?: return null
        if (schemaList.size > MAX_SUPPORT_ENTRIES) return null
        val schemas = schemaList.map { uint32(it) ?: return null }
        if (schemas.toSet().size != schemas.size) return null
        val declarative = capabilityTable(obj["declarativeCapabilities"]) ?: return null
        val widgets = capabilityTable(obj["widgetComponents"]) ?: return null
        return ReportedSupport(schemas.toSet(), declarative, widgets)
    }

    private fun capabilityTable(value: JsonElement?): Map<String, Long>? {
        val obj = value as? JsonObject ?: return null
        if (obj.size > MAX_SUPPORT_ENTRIES) return null
        return obj.entries.associate { (name, version) ->
            if (!capabilityName(name)) return null
            name to (uint32(version) ?: return null)
        }
    }

    private fun capabilityName(name: String): Boolean =
        name.isNotEmpty() && name.length <= MAX_CAPABILITY_NAME &&
            name.all { it in 'a'..'z' || it in '0'..'9' || it == '.' || it == '_' || it == '-' }

    private fun uint32(value: JsonElement): Long? {
        val primitive = value as? JsonPrimitive ?: return null
        if (primitive.isString) return null
        return primitive.longOrNull?.takeIf { it in 1..MAX_UINT32 }
    }

    private fun activationOf(obj: JsonObject): String? {
        val direct = obj["activationId"]?.jsonPrimitive?.contentOrNull
        if (!direct.isNullOrBlank()) return direct.take(64)
        val nested: JsonElement? = obj["activation"]
        if (nested is JsonObject) {
            return nested["activationId"]?.jsonPrimitive?.contentOrNull?.take(64)
        }
        return null
    }

    /** Minimal PR1 document-start adapter. It publishes the complete required
     * host contract so the shared runtime can start even when callers use the
     * public default [TrustedRuntimeWebView] configuration. */
    fun bootstrapScript(): String =
        """
        (function(){
          if(window.__tilecastHostReady)return;
          window.__tilecastHostReady=true;
          var bridgeName="$BRIDGE_NAME";
          function post(message){
            try{
              var bridge=window[bridgeName];
              if(!bridge||typeof bridge.postMessage!=="function")return false;
              bridge.postMessage(JSON.stringify(message));
              return true;
            }catch(e){
              return false;
            }
          }
          window.__tilecastHostNudge=function(){};
          var host={
            contractVersion:$CONTRACT_VERSION,
            info:{host:"android",hostVersion:"unknown",engine:"android-webview",engineVersion:"unknown"},
            capabilities:{remoteWeb:null,synchronizedPlayback:false,setup:false,discovery:false,
              // The default endpoint has no grant interceptor.
              externalFrames:false},
            subscribe:function(listener){
              if(typeof listener!=="function")throw new TypeError("listener must be a function");
              return function(){};
            },
            ready:function(ready){
              post({type:"ready",contractVersion:$CONTRACT_VERSION,runtimeVersion:String((ready&&ready.runtimeVersion)||"unknown").slice(0,64),support:(ready&&ready.support&&typeof ready.support==="object")?ready.support:null});
            },
            presentationResult:function(result){
              post({type:"presentation-result",activation:(result&&result.activation)||null,outcome:result&&result.outcome});
            },
            reportEvidence:function(report){
              post({type:"evidence",activation:(report&&report.activation)||null,itemId:(report&&report.itemId)||null,kind:report&&report.kind,zoneId:(report&&report.zoneId)||null});
            },
            reportPlaybackError:function(report){
              post({type:"playback-error",activation:(report&&report.activation)||null,itemId:(report&&report.itemId)||null,message:String((report&&report.message)||"").slice(0,240)});
            }
          };
          Object.defineProperty(window,"$HOST_GLOBAL",{value:Object.freeze(host),writable:false,configurable:false});
        })();
        """.trimIndent()

    /** Numeric-only nudge evaluated in the page to pull host state. */
    fun nudgeJs(stateGeneration: Long): String =
        "__tilecastHostNudge(${stateGeneration.coerceAtLeast(0)});"

    fun hostInfo(hostVersion: String, engineVersion: String): Map<String, String> = mapOf(
        "host" to "android",
        "hostVersion" to hostVersion.take(32),
        "engine" to "android-webview",
        "engineVersion" to engineVersion.take(32),
    )

    /** PR1 advertises no presentation capabilities: the legacy stack still owns the screen. */
    fun pr1Capabilities(): Map<String, Any?> = mapOf(
        "remoteWeb" to null,
        "synchronizedPlayback" to false,
        "setup" to false,
        "discovery" to false,
        "externalFrames" to false,
    )
}
