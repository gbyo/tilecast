import Foundation
import OpenAPIRuntime
import Testing
import TilecastAPI
@testable import TilecastOperations

/// The contributor fixtures: Server metadata that a native client renders
/// without its own list of commands or settings. Each JSON body is what the
/// Server sends; the types are the generated ones.
@Suite struct ScreenManagementTests {
    private let transport = CannedTransport()
    private var client: Client {
        Client(serverURL: URL(string: "https://signage.example.org")!, transport: transport)
    }

    private func settingsJSON(_ settings: String, overrides: String = "{}") -> String {
        #"""
        {"target":"screen","targetId":"s-gym","revision":4,"overrides":\#(overrides),"dedicatedKeys":["edge.airplay.beta_enabled"],
         "sections":[{"id":"websites","title":"Websites","settings":[\#(settings)]}]}
        """#
    }

    // MARK: Fixture 1: a Boolean setting renders as a toggle

    @Test func booleanSettingIsAToggle() throws {
        let settings = try decode(PlayerSettings.self, settingsJSON(#"""
        {"key":"player.website.clear_on_restart","type":"bool","control":"toggle","title":"Clear website data on restart",
         "default":false,"effective":{"value":true,"source":"group","sourceId":"g-1","sourceName":"Lobby"},
         "inherited":{"value":true,"source":"group","sourceId":"g-1","sourceName":"Lobby"},
         "overridden":false,"timing":"restart","applies":true,"futureField":1}
        """#))
        let setting = try #require(settings.sections.first?.settings.first)
        #expect(setting.isNativelyEditable)
        #expect(setting.control == "toggle")
        #expect(AnySendableValue(setting.effective.value?.value)?.boolValue == true)
        #expect(setting.effective.sourceName == "Lobby")
    }

    // MARK: Fixture 2: a bounded numeric setting

    @Test func boundedNumberCarriesItsBoundsAndUnit() throws {
        let settings = try decode(PlayerSettings.self, settingsJSON(#"""
        {"key":"reliability.playback_stall_seconds","type":"int","control":"number","title":"Playback stall",
         "min":5,"max":600,"unit":"seconds","default":30,"effective":{"value":30,"source":"default"},
         "inherited":{"value":30,"source":"default"},"overridden":false,"timing":"next_sync","applies":true}
        """#))
        let setting = try #require(settings.sections.first?.settings.first)
        #expect(setting.min == 5 && setting.max == 600 && setting.unit == "seconds")
        #expect(setting.isNativelyEditable)
    }

    @Test func saveSendsTheWholeDocumentWithItsRevision() async throws {
        let settings = try decode(PlayerSettings.self, settingsJSON(#"""
        {"key":"reliability.playback_stall_seconds","type":"int","control":"number","title":"Playback stall",
         "default":30,"effective":{"value":45,"source":"screen"},"inherited":{"value":30,"source":"default"},
         "overridden":true,"timing":"next_sync","applies":true}
        """#, overrides: #"{"reliability.playback_stall_seconds":45,"edge.airplay.beta_enabled":true}"#))
        var draft = PlayerSettingsDraft(settings: settings)
        draft.set("player.website.clear_on_restart", to: .bool(true))
        draft.reset("reliability.playback_stall_seconds")
        let path = "/api/v1/screens/s-gym/policy"
        transport.answer(path, .init(contentType: "application/json", body: Data(#"""
        {"data":{"schemaVersion":1,"revision":5,"values":{},"updatedAt":"2026-12-16T20:00:00Z"}}
        """#.utf8)))
        try await ScreenManagementService(client: client).savePlayerSettings(draft)
        let body = try #require(transport.requestBody(path))
        let object = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
        #expect(object["revision"] as? Int == 4)
        let values = try #require(object["values"] as? [String: Any])
        #expect(values["edge.airplay.beta_enabled"] as? Bool == true, "a dedicated key is sent back unchanged")
        #expect(values["player.website.clear_on_restart"] as? Bool == true)
        #expect(values["reliability.playback_stall_seconds"] == nil, "a reset key is removed")
    }

    @Test func staleRevisionIsAConflict() async throws {
        let settings = try decode(PlayerSettings.self, settingsJSON(""))
        let path = "/api/v1/screens/s-gym/policy"
        transport.answer(path, .init(status: .conflict, contentType: "application/json", body: Data(#"""
        {"error":{"code":"revision_conflict","message":"Stale."}}
        """#.utf8)))
        await #expect(throws: OperationsError.conflict) {
            try await ScreenManagementService(client: client).savePlayerSettings(PlayerSettingsDraft(settings: settings))
        }
    }

    // MARK: Fixture 3: a new command with parameters needs no app change

    private let futureCommand = #"""
    {"id":"command.display_set_color_temperature","kind":"command","commandType":"display_set_color_temperature",
     "group":"display","groupTitle":"Display","title":"Set color temperature","icon":"thermometer.unknown",
     "role":"normal","selection":"any","available":true,"studioPath":"/screens/s-gym",
     "parameters":[{"name":"kelvin","type":"integer","label":"Temperature","min":2700,"max":6500,"step":100,
                    "default":9000,"unit":"kelvin","control":"slider"}]}
    """#

    @Test func newCommandIsRenderedAndSentByType() async throws {
        let action = try decode(CommandAction.self, futureCommand)
        #expect(action.isNativelySupported)
        #expect(!action.sendsImmediately, "a command with parameters opens its form")
        var form = CommandParameterForm(action: action)
        #expect(form.values["kelvin"] == .integer(6500), "a default outside the bounds is clamped")
        form.values["kelvin"] = .integer(2000)
        #expect(form.issue(for: action.parameters[0]) == .belowMinimum(2700))
        #expect(form.payload == nil)
        form.values["kelvin"] = .integer(4000)
        let payload = try #require(form.payload)

        let path = "/api/v1/screens/s-gym/commands"
        transport.answer(path, .init(status: .accepted, contentType: "application/json", body: Data("{}".utf8)))
        _ = try await DirectOperationsService(client: client).sendCommand(
            screenID: "s-gym", commandType: action.commandType, payload: payload, idempotencyKey: UUID().uuidString)
        let sent = try #require(transport.requestBody(path))
        let object = try #require(JSONSerialization.jsonObject(with: sent) as? [String: Any])
        #expect(object["type"] as? String == "display_set_color_temperature")
        #expect((object["payload"] as? [String: Any])?["kelvin"] as? Int == 4000)
    }

    @Test func stringParameterFollowsPatternAndLength() throws {
        let parameter = try decode(CommandParameter.self, #"""
        {"name":"input","type":"string","label":"Input","pattern":"^[A-Za-z0-9._:-]{1,32}$","maxLength":32}
        """#)
        var form = CommandParameterForm(parameters: [parameter])
        #expect(form.issue(for: parameter) == .required)
        form.values["input"] = .string("HDMI 1")
        #expect(form.issue(for: parameter) == .mismatchedPattern)
        form.values["input"] = .string("HDMI1")
        #expect(form.issue(for: parameter) == nil)
        form.values["input"] = .string(String(repeating: "a", count: 33))
        #expect(form.issue(for: parameter) == .tooLong(32))
    }

    // MARK: Fixture 5: an unknown action falls back to Studio

    @Test func unknownKindOrParameterTypeIsNotNative() throws {
        let workflow = try decode(CommandAction.self, #"""
        {"id":"workflow.calibrate","kind":"workflow","commandType":"calibrate","group":"display","groupTitle":"Display",
         "title":"Calibrate","icon":"ruler","role":"normal","selection":"single","available":true,"parameters":[],
         "studioPath":"/screens/s-gym"}
        """#)
        #expect(!workflow.isNativelySupported)
        let color = try decode(CommandAction.self, #"""
        {"id":"command.tint","kind":"command","commandType":"tint","group":"display","groupTitle":"Display",
         "title":"Tint","icon":"paintpalette","role":"normal","selection":"single","available":true,
         "parameters":[{"name":"color","type":"color","label":"Color"}],"studioPath":"/screens/s-gym"}
        """#)
        #expect(!color.isNativelySupported)
        #expect(color.studioPath == "/screens/s-gym")
    }

    @Test func relayedServiceRefusesAPayload() async {
        let relayed = FakeOperationsService()
        await #expect(throws: OperationsError.invalid) {
            _ = try await relayed.sendCommand(screenID: "s-gym", commandType: "display_set_volume",
                                              payload: ["volume": .integer(10)], idempotencyKey: "k")
        }
    }

    // MARK: Default content scope

    @Test func assignmentSendsTheConfirmedScopeAndMapsAChangedScope() async throws {
        let path = "/api/v1/screens/s-gym/playlist-assignment"
        transport.answer(path, .init(status: .conflict, contentType: "application/json", body: Data(#"""
        {"error":{"code":"assignment_scope_changed","message":"Changed."}}
        """#.utf8)))
        await #expect(throws: OperationsError.conflict) {
            try await ScreenManagementService(client: client).assignDefaultContent(
                screenID: "s-gym", contentType: .playlist, contentID: "5d0f6d55-1c1a-4b0f-9f39-1d6c3e1f5b21",
                expectedScope: "0123456789abcdef")
        }
        #expect(transport.queries.last?.contains("expectedScope=0123456789abcdef") == true)
    }
}
