import Foundation
import UIKit

/// The operational reads of a Tilecast Server for the native Overview, in
/// made-up scenarios. Every answer follows the open `/api/v1/operations/*`
/// schemas and the closed Activity, content health and access schemas, so
/// the app decodes exactly what a Server would send. Nothing here computes
/// status: each scenario states the Server's answer.
final class FixtureOperationsAPI: @unchecked Sendable {
    enum Scenario: String, CaseIterable {
        /// Every screen online and playing, with favorites to show.
        case healthy
        /// Offline, stale and impaired screens with open incidents and a
        /// running Player update.
        case attention
        /// No screens yet: the first-run checklist.
        case firstRun
        /// An emergency Takeover and a Show Now session on air.
        case takeover
        /// A Viewer: no Activity, no assigning, no pairing.
        case restricted
        /// The fleet reads, but every other section fails.
        case failures
        /// Like `healthy`, but each read waits, to show loading states.
        case slow
    }

    private let lock = NSLock()
    /// One capture time for the fixture's life, as a Server reports the
    /// same capture until a new one is taken.
    private let capturedAt = FixtureOperationsAPI.iso(-90)
    /// A new account for each fixture, so favorites and dismissals saved by
    /// one test do not reach the next.
    private let accountID = UUID().uuidString.lowercased()
    private var _scenario = Scenario.healthy
    private var _seen: [String] = []

    var scenario: Scenario {
        get { lock.withLock { _scenario } }
        set { lock.withLock { _scenario = newValue } }
    }

    /// The paths the app read, in order.
    var seen: [String] { lock.withLock { _seen } }

    /// The commands and assignment changes the app sent, as method, path,
    /// query and body.
    private var _writes: [(method: String, path: String, query: [String: String], body: String)] = []
    var writes: [(method: String, path: String, query: [String: String], body: String)] { lock.withLock { _writes } }
    /// When set, the next assignment change answers that the scope changed.
    private var _refuseScopeOnce = false
    var refuseScopeOnce: Bool {
        get { lock.withLock { _refuseScopeOnce } }
        set { lock.withLock { _refuseScopeOnce = newValue } }
    }

    func handles(_ path: String) -> Bool {
        path == "/api/v1/navigation" || path.hasPrefix("/api/v1/operations/") || path == "/api/v1/content-health"
            || path.hasPrefix("/api/v1/activity/") || path == "/api/v1/me/access"
            || (path.hasPrefix("/api/v1/screens/") && path.contains("/preview"))
            || (path.hasPrefix("/api/v1/screens/") && (path.hasSuffix("/playlist-assignment") || path.hasSuffix("/commands")
                || path.hasSuffix("/policy")))
            || path == "/api/v1/playlists" || path == "/api/v1/layouts"
    }

    func respond(to request: FixtureUploadAPI.Request) -> FixtureUploadAPI.Response {
        let scenario = lock.withLock { () -> Scenario in
            _seen.append(request.path)
            return _scenario
        }
        guard request.headers["authorization"]?.hasPrefix("Bearer tca_") == true else {
            return error(401, "authentication_required")
        }
        if scenario == .slow, request.path != "/api/v1/navigation" { Thread.sleep(forTimeInterval: 2.5) }
        let path = request.path
        switch path {
        case "/api/v1/navigation": return json(navigation)
        case "/api/v1/me/access": return json(access(scenario))
        case "/api/v1/operations/fleet": return json(fleet(scenario))
        case "/api/v1/operations/screens": return json(screenList(scenario))
        case "/api/v1/operations/overview":
            return scenario == .failures ? error(503, "unavailable") : json(overview(scenario))
        case "/api/v1/operations/activity":
            if scenario == .failures { return error(503, "unavailable") }
            return scenario == .restricted ? error(403, "forbidden") : json(activity(scenario))
        case "/api/v1/content-health":
            if scenario == .failures { return error(503, "unavailable") }
            return scenario == .restricted ? error(403, "forbidden") : json(contentHealth(scenario))
        case "/api/v1/activity/uptime":
            if scenario == .failures { return error(503, "unavailable") }
            let window = request.query["window"] ?? "7d"
            return json(uptime(window: window, scenario: scenario))
        default:
            break
        }
        if path.hasPrefix("/api/v1/screens/"), path.hasSuffix("/preview-session") {
            return json(#"{"active":true,"captureIntervalSeconds":60,"captureNow":false}"#)
        }
        if path.hasPrefix("/api/v1/screens/"), path.hasSuffix("/preview/image") {
            let id = path.split(separator: "/")[3]
            let screen = Self.screens.first { $0.id == id }
            return FixtureUploadAPI.Response(status: 200, headers: ["Content-Type": "image/jpeg"],
                                             body: Self.slide(screen?.content ?? "Welcome", hue: screen?.hue ?? 0.6))
        }
        if path.hasPrefix("/api/v1/screens/"), path.hasSuffix("/preview") {
            let id = path.split(separator: "/")[3]
            return json(#"{"screenId":"\#(id)","status":"available","capturedAt":"\#(capturedAt)","width":1920,"height":1080,"imageAvailable":true,"updatedAt":"\#(Self.iso(-90))"}"#)
        }
        if request.method != "GET" {
            lock.withLock { _writes.append((request.method, path, request.query, String(decoding: request.body, as: UTF8.self))) }
        }
        if path == "/api/v1/operations/commands" { return json(#"{"items":\#(commandActions(screenID: nil, scenario))}"#) }
        if path == "/api/v1/playlists" { return json(playlists) }
        if path == "/api/v1/layouts" { return json(layouts) }
        if path.hasPrefix("/api/v1/screens/"), path.hasSuffix("/playlist-assignment") {
            let id = String(path.split(separator: "/")[3])
            if request.method == "GET" { return json(assignment(id)) }
            if lock.withLock({ let refuse = _refuseScopeOnce; _refuseScopeOnce = false; return refuse }) {
                return error(409, "assignment_scope_changed")
            }
            return request.method == "DELETE" ? FixtureUploadAPI.Response(status: 204, body: Data()) : json(assignment(id))
        }
        if path.hasPrefix("/api/v1/screens/"), path.hasSuffix("/commands") {
            let id = String(path.split(separator: "/")[3])
            return FixtureUploadAPI.Response(status: 202, body: Data(#"{"data":{"id":"c3000000-0000-4000-8000-000000000001","screenId":"\#(id)","type":"sync_now","status":"pending","createdAt":"\#(Self.iso(0))"}}"#.utf8))
        }
        if path.hasPrefix("/api/v1/screens/"), path.hasSuffix("/policy") {
            return json(#"{"revision":4,"values":{}}"#)
        }
        if path.hasPrefix("/api/v1/operations/screens/"), path.hasSuffix("/settings") {
            return json(settings(target: "screen", id: String(path.split(separator: "/")[4])))
        }
        if path.hasPrefix("/api/v1/operations/groups/"), path.hasSuffix("/settings") {
            return json(settings(target: "group", id: String(path.split(separator: "/")[4])))
        }
        if path.hasPrefix("/api/v1/operations/screens/") {
            let id = String(path.split(separator: "/").last ?? "")
            return Self.screens.contains { $0.id == id } ? json(screenDetail(id, scenario)) : error(404, "not_found")
        }
        if path.hasPrefix("/api/v1/operations/groups/") {
            let id = String(path.split(separator: "/").last ?? "")
            return json(groupDetail(id, scenario))
        }
        return error(404, "not_found")
    }

    // MARK: Encoding

    private func json(_ data: String) -> FixtureUploadAPI.Response {
        FixtureUploadAPI.Response(status: 200, body: Data(#"{"data":\#(data)}"#.utf8))
    }

    private func error(_ status: Int, _ code: String) -> FixtureUploadAPI.Response {
        FixtureUploadAPI.Response(status: status, body: Data(#"{"error":{"code":"\#(code)","message":"Fixture refused it."}}"#.utf8))
    }

    static func iso(_ seconds: TimeInterval) -> String {
        Date.now.addingTimeInterval(seconds).formatted(Date.ISO8601FormatStyle())
    }

    // MARK: Fixture data

    struct Screen {
        let id: String
        let name: String
        let location: String
        let content: String
        let type: String
        let hue: CGFloat
    }

    static let installationName = "Fixture School"

    static let screens: [Screen] = [
        Screen(id: "a1000000-0000-4000-8000-000000000001", name: "Main Lobby", location: "Front Building", content: "Morning Announcements", type: "playlist", hue: 0.58),
        Screen(id: "a1000000-0000-4000-8000-000000000002", name: "Cafeteria North", location: "Commons", content: "Lunch Menu", type: "layout", hue: 0.08),
        Screen(id: "a1000000-0000-4000-8000-000000000003", name: "Cafeteria South", location: "Commons", content: "Lunch Menu", type: "layout", hue: 0.08),
        Screen(id: "a1000000-0000-4000-8000-000000000004", name: "Gym Scoreboard", location: "Athletics", content: "Game Day", type: "layout", hue: 0.0),
        Screen(id: "a1000000-0000-4000-8000-000000000005", name: "Library Entrance", location: "Library", content: "Reading Week", type: "playlist", hue: 0.33),
        Screen(id: "a1000000-0000-4000-8000-000000000006", name: "Front Office", location: "Front Building", content: "Morning Announcements", type: "playlist", hue: 0.58),
        Screen(id: "a1000000-0000-4000-8000-000000000007", name: "Hallway A", location: "Main Hall", content: "Morning Announcements", type: "playlist", hue: 0.58),
        Screen(id: "a1000000-0000-4000-8000-000000000008", name: "Hallway B", location: "Main Hall", content: "Club Fair", type: "playlist", hue: 0.78),
        Screen(id: "a1000000-0000-4000-8000-000000000009", name: "Auditorium", location: "Arts Center", content: "Spring Concert", type: "playlist", hue: 0.9),
        Screen(id: "a1000000-0000-4000-8000-000000000010", name: "Bus Loop", location: "Outdoors", content: "Bus Arrivals", type: "layout", hue: 0.14),
    ]

    static let groups = [
        (id: "b2000000-0000-4000-8000-000000000001", name: "Cafeteria", members: [1, 2]),
        (id: "b2000000-0000-4000-8000-000000000002", name: "Hallways", members: [6, 7]),
    ]

    /// The status, playback state, and attention of each screen.
    private func state(_ index: Int, _ scenario: Scenario) -> (status: String, playback: String, reasons: String) {
        guard scenario == .attention || scenario == .failures else { return ("online", "healthy", "[]") }
        switch index {
        case 3: return ("offline", "offline", #"[{"kind":"status","status":"offline"},{"kind":"incident","incidentType":"offline","severity":"critical"}]"#)
        case 7: return ("stale", "unmeasured", #"[{"kind":"status","status":"stale"}]"#)
        case 1: return ("online", "impaired", #"[{"kind":"playback","playbackState":"impaired"},{"kind":"incident","incidentType":"playback","severity":"warning"}]"#)
        case 9: return ("offline", "offline", #"[{"kind":"status","status":"offline"}]"#)
        default: return ("online", "healthy", "[]")
        }
    }

    private func visibleScreens(_ scenario: Scenario) -> [(Int, Screen)] {
        switch scenario {
        case .firstRun: []
        case .restricted: Array(Self.screens.enumerated().filter { [0, 4, 5, 6].contains($0.offset) })
        default: Array(Self.screens.enumerated())
        }
    }

    private var navigation: String {
        #"""
        {"schemaVersion":1,"language":"en","features":["operations","media","content"],"groups":[
          {"id":"home","placement":"main","destinations":[{"id":"overview","title":"Overview","icon":"home","path":"/","placement":"primary"}]},
          {"id":"work","title":"Work","placement":"main","destinations":[
            {"id":"screens","title":"Screens","icon":"screens","path":"/screens","placement":"primary"},
            {"id":"media","title":"Media","icon":"media","path":"/media","placement":"primary"},
            {"id":"schedules","title":"Schedules","icon":"schedules","path":"/schedules","placement":"more"},
            {"id":"activity","title":"Activity","icon":"activity","path":"/activity","placement":"more"}]},
          {"id":"secondary","placement":"secondary","destinations":[{"id":"settings","title":"Settings","icon":"settings","path":"/settings","placement":"more"}]}]}
        """#
    }

    private func access(_ scenario: Scenario) -> String {
        let capabilities = scenario == .restricted
            ? #"["screen.read","media.read"]"#
            : #"["screen.read","screen.manage","screen.assign","screen.pair","media.read","media.upload","activity.read","schedule.read"]"#
        let role = scenario == .restricted ? "viewer" : "owner"
        return #"{"role":{"key":"\#(role)","name":"\#(role.capitalized)","builtin":true},"capabilities":\#(capabilities),"content":{"libraryMode":"all","tagMode":"all"},"screens":{"mode":"all","locationIds":[],"groupIds":[]}}"#
    }

    private func permissions(_ scenario: Scenario) -> String {
        scenario == .restricted
            ? #"{"sendCommands":false,"assignContent":false,"readActivity":false,"manageIncidents":false,"manageScreens":false}"#
            : #"{"sendCommands":true,"assignContent":true,"readActivity":true,"manageIncidents":true,"manageScreens":true}"#
    }

    // MARK: Screen management

    /// The Server's command catalog for a screen, in the words a Server
    /// would send. `display_set_color_temperature` has a kind this app
    /// doesn't know, so it opens Studio.
    private func commandActions(screenID: String?, _ scenario: Scenario) -> String {
        let send = scenario != .restricted
        let reason = send ? "" : #","reason":"permission_denied""#
        func action(_ type: String, _ group: String, _ groupTitle: String, _ title: String, _ icon: String, _ role: String,
                    confirm: (String, String)? = nil, parameters: String = "[]", kind: String = "command") -> String {
            let confirmation = confirm.map { #","confirmation":{"title":"\#($0.0)","message":"\#($0.1)"}"# } ?? ""
            let studio = screenID.map { #","studioPath":"/screens/\#($0)""# } ?? ""
            return #"{"id":"\#(type)","kind":"\#(kind)","commandType":"\#(type)","group":"\#(group)","groupTitle":"\#(groupTitle)","title":"\#(title)","icon":"\#(icon)","role":"\#(role)","selection":"any","available":\#(send)\#(reason)\#(confirmation),"parameters":\#(parameters)\#(studio)}"#
        }
        return "[" + [
            action("identify_screen", "playback", "Playback", "Identify", "identify", "normal",
                   parameters: #"[{"name":"durationSeconds","type":"integer","label":"Duration","min":10,"max":120,"step":5,"default":30,"unit":"seconds","control":"stepper"}]"#),
            action("sync_now", "playback", "Playback", "Sync Now", "sync", "normal"),
            action("reload_playback", "playback", "Playback", "Reload Playback", "reload", "disruptive"),
            action("display_set_volume", "display", "Display", "Set Volume", "volume", "normal",
                   parameters: #"[{"name":"volume","type":"integer","label":"Volume","min":0,"max":100,"step":1,"default":50,"unit":"percent","control":"slider"}]"#),
            action("display_set_input", "display", "Display", "Set Input", "input", "disruptive",
                   parameters: #"[{"name":"input","type":"string","label":"Input","pattern":"^[A-Za-z0-9._:-]{1,32}$","maxLength":32,"control":"field"}]"#),
            action("display_power_off", "display", "Display", "Turn Display Off", "power_off", "disruptive",
                   confirm: ("Turn the display off?", "The screen goes dark until someone turns it on.")),
            action("restart_player_process", "recovery", "Recovery", "Restart Player", "restart", "disruptive"),
            action("clear_media_cache", "maintenance", "Maintenance", "Clear Media Cache", "clear_cache", "destructive",
                   confirm: ("Clear the media cache?", "The Player downloads its content again.")),
            action("display_set_color_temperature", "display", "Display", "Set Color Temperature", "brightness", "normal",
                   parameters: #"[{"name":"kelvin","type":"color","label":"Temperature"}]"#),
        ].joined(separator: ",") + "]"
    }

    /// The Player settings of a screen or group, as the Server projects them.
    private func settings(target: String, id: String) -> String {
        let group = target == "screen" ? #"{"value":true,"source":"group","sourceId":"b2000000-0000-4000-8000-000000000001","sourceName":"Cafeteria"}"# : #"{"value":false,"source":"default"}"#
        return #"""
        {"target":"\#(target)","targetId":"\#(id)","revision":4,"overrides":{"reliability.playback_stall_seconds":45},"dedicatedKeys":["branding.logo"],
         "sections":[
          {"id":"playback","title":"Playback","description":"How the Player plays and recovers.","settings":[
           {"key":"reliability.playback_stall_seconds","type":"integer","control":"number","title":"Stall timeout","description":"Restart an item that stops for this long.","min":5,"max":600,"unit":"seconds",
            "default":30,"effective":{"value":45,"source":"\#(target)"},"inherited":{"value":30,"source":"default"},"overridden":true,"timing":"immediate","applies":true},
           {"key":"player.website.clear_on_restart","type":"boolean","control":"toggle","title":"Clear website data on restart","default":false,
            "effective":\#(group),"inherited":\#(group),"overridden":false,"timing":"restart","applies":true},
           {"key":"playback.transition","type":"string","control":"choice","title":"Transition","default":"fade","options":[{"value":"fade","label":"Fade"},{"value":"cut","label":"Cut"}],
            "effective":{"value":"fade","source":"organization"},"inherited":{"value":"fade","source":"organization"},"overridden":false,"timing":"next_sync","applies":true}]},
          {"id":"kiosk","title":"Linux kiosk","settings":[
           {"key":"linux_kiosk.cursor","type":"boolean","control":"toggle","title":"Hide the cursor","default":true,
            "effective":{"value":true,"source":"default"},"inherited":{"value":true,"source":"default"},"overridden":false,"timing":"restart","applies":false,"platforms":["linux"]},
           {"key":"linux_kiosk.schedule","type":"object","control":"weekly_schedule","title":"Kiosk hours","default":null,
            "effective":{"source":"default"},"inherited":{"source":"default"},"overridden":false,"timing":"restart","applies":true}]}
         ]}
        """#
    }

    /// The assignment of a screen. A Cafeteria screen gets its content from
    /// its Display Group.
    private func assignment(_ id: String) -> String {
        let inGroup = Self.groups[0].members.contains { Self.screens[$0].id == id }
        let scope = inGroup
            ? #"{"kind":"group","groupId":"b2000000-0000-4000-8000-000000000001","groupName":"Cafeteria","memberCount":2,"fingerprint":"5f2c1a9be0d34477"}"#
            : #"{"kind":"screen","memberCount":1,"fingerprint":"0a1b2c3d4e5f6071"}"#
        return #"{"screenId":"\#(id)","playlistId":"d4000000-0000-4000-8000-000000000001","playlistName":"Morning Announcements","manifestVersion":3,"synchronizationStatus":"current","groups":[],"relevantSchedules":[],"clockSkewWarningSeconds":30,"playbackDisabled":false,"scope":\#(scope)}"#
    }

    private var playlists: String {
        let names = ["Morning Announcements", "Lunch Menu", "Club Fair", "Reading Week", "Spring Concert"]
        let items = names.enumerated().map { index, name in
            let published = index == 4 ? "" : #","publishedRevision":3"#
            return #"{"id":"d4000000-0000-4000-8000-00000000000\#(index + 1)","name":"\#(name)","description":"","revision":3\#(published),"hasUnpublishedChanges":false,"createdAt":"\#(Self.iso(-86400))","updatedAt":"\#(Self.iso(-3600))","items":[],"itemCount":6,"warnings":[],"layoutUsage":[],"sourceType":"static","dataSourceIds":null}"#
        }
        return #"{"items":[\#(items.joined(separator: ","))],"total":\#(names.count),"page":1,"pageSize":50}"#
    }

    private var layouts: String {
        let names = ["Lunch Menu", "Game Day", "Bus Arrivals"]
        let items = names.enumerated().map { index, name in
            #"{"id":"e5000000-0000-4000-8000-00000000000\#(index + 1)","name":"\#(name)","description":"","orientation":"landscape","canvasWidth":1920,"canvasHeight":1080,"draftRevision":2,"publishedRevision":2,"hasUnpublishedChanges":false,"createdAt":"\#(Self.iso(-86400))","updatedAt":"\#(Self.iso(-3600))"}"#
        }
        return #"{"items":[\#(items.joined(separator: ","))],"total":\#(names.count),"page":1,"pageSize":50}"#
    }

    private func row(_ index: Int, _ screen: Screen, _ scenario: Scenario) -> String {
        let state = state(index, scenario)
        let contact = state.status == "online" ? Self.iso(-20) : Self.iso(-3 * 3600)
        let preview = #"{"status":"available","imageAvailable":true,"capturedAt":"\#(capturedAt)","captureAvailable":true}"#
        return #"{"id":"\#(screen.id)","name":"\#(screen.name)","location":"\#(screen.location)","status":"\#(state.status)","playback":{"state":"\#(state.playback)"},"lastContactAt":"\#(contact)","nowPlayingName":"\#(screen.content)","nowPlayingType":"\#(screen.type)","attention":\#(state.reasons),"preview":\#(preview)}"#
    }

    private func screenList(_ scenario: Scenario) -> String {
        let rows = visibleScreens(scenario).map { row($0.0, $0.1, scenario) }.joined(separator: ",")
        let groups = scenario == .firstRun ? "" : Self.groups.map { group in
            let ids = group.members.map { #""\#(Self.screens[$0].id)""# }.joined(separator: ",")
            return #"{"id":"\#(group.id)","name":"\#(group.name)","displayMode":"independent","screenIds":[\#(ids)]}"#
        }.joined(separator: ",")
        return #"{"generatedAt":"\#(Self.iso(0))","items":[\#(rows)],"groups":[\#(groups)]}"#
    }

    private func fleet(_ scenario: Scenario) -> String {
        let visible = visibleScreens(scenario)
        let states = visible.map { state($0.0, scenario) }
        let total = visible.count
        let online = states.filter { $0.status == "online" }.count
        let healthy = states.filter { $0.playback == "healthy" }.count
        let impaired = states.filter { $0.playback == "impaired" }.count
        let attentionItems = visible.filter { state($0.0, scenario).reasons != "[]" }.map { index, screen in
            let state = state(index, scenario)
            return #"{"screenId":"\#(screen.id)","screenName":"\#(screen.name)","location":"\#(screen.location)","status":"\#(state.status)","reasons":\#(state.reasons)}"#
        }
        var byStatus: [String: Int] = [:]
        for state in states { byStatus[state.status, default: 0] += 1 }
        let statusJSON = byStatus.map { #""\#($0.key)":\#($0.value)"# }.joined(separator: ",")
        let recap: String
        if total == 0 {
            recap = ""
        } else if attentionItems.isEmpty {
            recap = #","recap":{"kind":"allOnlineHealthyPlayback","online":\#(online),"total":\#(total),"attention":{"kind":"none","count":0}}"#
        } else {
            recap = #","recap":{"kind":"mostOnline","online":\#(online),"total":\#(total),"attention":{"kind":"exact","count":\#(attentionItems.count)}}"#
        }
        let incidents = scenario == .restricted || scenario == .firstRun ? "" : (scenario == .attention || scenario == .failures ? #"""
            ,"incidents":{"active":2,"bySeverity":{"critical":1,"warning":1},"items":[
              {"id":"c3000000-0000-4000-8000-000000000001","incidentType":"offline","severity":"critical","status":"open","title":"Gym Scoreboard is offline","description":"No contact for 3 hours.","primaryScreenId":"\#(Self.screens[3].id)","primaryScreenName":"Gym Scoreboard","affectedScreens":1,"openedAt":"\#(Self.iso(-3 * 3600))","lastSeenAt":"\#(Self.iso(-600))"},
              {"id":"c3000000-0000-4000-8000-000000000002","incidentType":"playback","severity":"warning","status":"open","title":"Playback failing on Cafeteria North","description":"The menu Layout fails to load.","primaryScreenId":"\#(Self.screens[1].id)","primaryScreenName":"Cafeteria North","affectedScreens":1,"openedAt":"\#(Self.iso(-1800))","lastSeenAt":"\#(Self.iso(-60))"}]}
            """# : #","incidents":{"active":0,"bySeverity":{},"items":[]}"#)
        let deployments = scenario == .attention ? #"""
            {"id":"d4000000-0000-4000-8000-000000000001","name":"Tilecast Edge 0.27.2","versionName":"0.27.2","versionCode":2700200,"platform":"linux","playerFamily":"edge","createdAt":"\#(Self.iso(-5400))","status":"active","terminal":false,"targets":10,"completed":6,"inProgress":2,"failed":1,"blocked":1,"cancelled":0}
            """# : (scenario == .healthy ? #"""
            {"id":"d4000000-0000-4000-8000-000000000002","name":"Tilecast Edge 0.27.1","versionName":"0.27.1","versionCode":2700100,"platform":"linux","playerFamily":"edge","createdAt":"\#(Self.iso(-86400))","completedAt":"\#(Self.iso(-80000))","status":"completed","terminal":true,"targets":10,"completed":10,"inProgress":0,"failed":0,"blocked":0,"cancelled":0}
            """# : "")
        let takeovers = scenario == .takeover ? 1 : 0
        let studio = scenario == .restricted ? "" : #","studioPath":"/""#
        return #"""
        {"generatedAt":"\#(Self.iso(0))","installationId":"8c7d4a52-6a1e-4c1a-9f2b-2f6f0e6d7a10","installationName":"\#(Self.installationName)"\#(studio),
         "permissions":\#(permissions(scenario)),
         "screens":{"total":\#(total),"online":\#(online),"byStatus":{\#(statusJSON)}},
         "playback":{"measured":\#(total),"online":\#(online),"healthy":\#(healthy),"impaired":\#(impaired),"offline":\#(total - online),"unmeasured":0}\#(recap),
         "attention":{"total":\#(attentionItems.count),"items":[\#(attentionItems.joined(separator: ","))]}\#(incidents),
         "operations":{"temporaryContent":\#(scenario == .takeover ? 1 : 0),"takeovers":\#(takeovers),"deployments":[\#(deployments)]}}
        """#
    }

    private func overview(_ scenario: Scenario) -> String {
        let account = accountID
        let overrides = scenario == .takeover ? #"""
            [{"kind":"takeover","id":"f6000000-0000-4000-8000-000000000001","class":"emergency","contentType":"playlist","contentId":"f6000000-0000-4000-8000-000000000011","contentName":"Severe Weather: Shelter in Place","screens":10,"startedAt":"\#(Self.iso(-420))"},
             {"kind":"quick_present","id":"f6000000-0000-4000-8000-000000000002","contentType":"playlist","contentId":"f6000000-0000-4000-8000-000000000012","contentName":"Pep Rally Countdown","targetType":"group","targetId":"\#(Self.groups[1].id)","targetName":"Hallways","startedAt":"\#(Self.iso(-900))","expiresAt":"\#(Self.iso(2700))"}]
            """# : "[]"
        let total = scenario == .takeover ? 2 : 0
        let upcoming = scenario == .restricted || scenario == .firstRun ? "" : #"""
            ,"upcoming":{"defaultTimezone":"America/New_York","items":[
              {"scheduleId":"a7000000-0000-4000-8000-000000000001","scheduleName":"Lunch Periods","kind":"starts","at":"\#(Self.iso(2400))","timezone":"America/New_York","contentType":"layout","contentName":"Lunch Menu","targets":[{"type":"group","id":"\#(Self.groups[0].id)","name":"Cafeteria"}],"targetCount":1},
              {"scheduleId":"a7000000-0000-4000-8000-000000000002","scheduleName":"Morning Announcements","kind":"ends","at":"\#(Self.iso(5400))","timezone":"America/New_York","contentType":"playlist","contentName":"Morning Announcements","targets":[{"type":"screen","id":"\#(Self.screens[0].id)","name":"Main Lobby"},{"type":"screen","id":"\#(Self.screens[5].id)","name":"Front Office"},{"type":"screen","id":"\#(Self.screens[6].id)","name":"Hallway A"}],"targetCount":4},
              {"scheduleId":"a7000000-0000-4000-8000-000000000003","scheduleName":"Friday Game","kind":"starts","at":"\#(Self.iso(26 * 3600))","timezone":"America/New_York","contentType":"layout","contentName":"Game Day","targets":[{"type":"screen","id":"\#(Self.screens[3].id)","name":"Gym Scoreboard"}],"targetCount":1}]}
            """#
        let recommendations: String = switch scenario {
        case .restricted: "[]"
        case .firstRun: #"[{"id":"https","studioPath":"/settings/system/network","subject":"https"}]"#
        default: #"[{"id":"updates","studioPath":"/settings/player/updates","count":3,"subject":"edge-0.27.2"},{"id":"groups","studioPath":"/groups","count":3,"subject":"3"}]"#
        }
        let setup = scenario == .firstRun
            ? #","setup":{"steps":[{"id":"screen","complete":false},{"id":"content","complete":true},{"id":"assign","complete":false},{"id":"playback","complete":false}]}"#
            : ""
        let pair = scenario == .restricted
            ? #"{"id":"add_screen","available":false,"path":"/__native/modal/add-screen","reason":"permission_denied"}"#
            : #"{"id":"add_screen","available":true,"path":"/__native/modal/add-screen"}"#
        return #"{"generatedAt":"\#(Self.iso(0))","accountId":"\#(account)","overrides":\#(overrides),"overridesTotal":\#(total)\#(upcoming),"recommendations":\#(recommendations)\#(setup),"presentations":[\#(pair)]}"#
    }

    private func activity(_ scenario: Scenario) -> String {
        let items = scenario == .firstRun ? "" : #"""
            {"id":"i1","kind":"incident","occurredAt":"\#(Self.iso(-600))","severity":"critical","screenId":"\#(Self.screens[3].id)","screenName":"Gym Scoreboard","state":"opened","incident":{"id":"c3000000-0000-4000-8000-000000000001","incidentType":"offline","severity":"critical","status":"open","title":"Gym Scoreboard is offline","description":"","affectedScreens":1,"openedAt":"\#(Self.iso(-3 * 3600))","lastSeenAt":"\#(Self.iso(-600))"}},
            {"id":"i2","kind":"command","occurredAt":"\#(Self.iso(-1500))","severity":"info","screenId":"\#(Self.screens[0].id)","screenName":"Main Lobby","commandType":"identify_screen","commandState":"succeeded","state":"succeeded"},
            {"id":"i3","kind":"deployment","occurredAt":"\#(Self.iso(-5400))","severity":"info","deploymentId":"d4000000-0000-4000-8000-000000000001","deploymentName":"Tilecast Edge 0.27.2","state":"active"},
            {"id":"i4","kind":"incident","occurredAt":"\#(Self.iso(-7200))","severity":"warning","screenId":"\#(Self.screens[4].id)","screenName":"Library Entrance","state":"recovered","incident":{"id":"c3000000-0000-4000-8000-000000000003","incidentType":"offline","severity":"warning","status":"recovered","title":"Library Entrance reconnected","description":"","affectedScreens":1,"openedAt":"\#(Self.iso(-8000))","lastSeenAt":"\#(Self.iso(-7200))"}}
            """#
        return #"{"generatedAt":"\#(Self.iso(0))","items":[\#(items)]}"#
    }

    private func contentHealth(_ scenario: Scenario) -> String {
        guard scenario == .attention else {
            return #"{"staleSources":[],"expiringAssets":[],"emptyPlaylists":[],"unassignedScreens":[],"thresholds":{"StaleSourceHours":1,"ExpiringMediaDays":7},"generatedAt":"\#(Self.iso(0))"}"#
        }
        return #"""
        {"staleSources":[{"id":"a8000000-0000-4000-8000-000000000001","name":"Bus Arrivals Feed","provider":"rss","lastSuccessAt":"\#(Self.iso(-7200))","usingCachedData":true}],
         "expiringAssets":[{"id":"a8000000-0000-4000-8000-000000000002","name":"Spring Concert Poster","expiresAt":"\#(Self.iso(2 * 86400))","inUse":true},{"id":"a8000000-0000-4000-8000-000000000003","name":"Club Fair Video","expiresAt":"\#(Self.iso(5 * 86400))","inUse":false}],
         "emptyPlaylists":[],"unassignedScreens":[],"thresholds":{"StaleSourceHours":1,"ExpiringMediaDays":7},"generatedAt":"\#(Self.iso(0))"}
        """#
    }

    private func uptime(window: String, scenario: Scenario) -> String {
        let count = window == "24h" ? 24 : (window == "30d" ? 30 : 7)
        let seconds = window == "24h" ? 3600 : 86400
        let tracked = visibleScreens(scenario).count
        let calendar = Calendar(identifier: .gregorian)
        let end = window == "24h"
            ? calendar.dateInterval(of: .hour, for: .now)!.start
            : calendar.startOfDay(for: .now)
        var buckets: [String] = []
        var upTotal = 0.0
        for index in 0..<count {
            let start = end.addingTimeInterval(TimeInterval(-(count - 1 - index) * seconds))
            // A steady fleet with one rough period, as an outage looks.
            let dip = scenario == .attention && index == count - 3
            let down = dip ? 14.0 : Double((index * 7) % 3) * 0.6
            let impaired = dip ? 6.0 : Double((index * 5) % 4) * 0.5
            let unknown = index % 5 == 0 ? 1.0 : 0
            let up = max(0, 100 - down - impaired - unknown)
            upTotal += up
            let startText = start.formatted(Date.ISO8601FormatStyle())
            buckets.append(#"{"start":"\#(startText)","upPercent":\#(up),"impairedPercent":\#(impaired),"downPercent":\#(down),"unknownPercent":\#(unknown),"uptimePercent":\#(up + impaired),"screensDown":\#(dip ? 2 : 0)}"#)
        }
        let uptime = tracked == 0 ? "null" : String(format: "%.2f", upTotal / Double(count))
        let previous = tracked == 0 ? "null" : "97.8"
        let from = end.addingTimeInterval(TimeInterval(-count * seconds)).formatted(Date.ISO8601FormatStyle())
        return #"""
        {"range":{"from":"\#(from)","to":"\#(Self.iso(0))"},"window":"\#(window)","windowLabel":"\#(window)","bucketSeconds":\#(seconds),
         "screensTracked":\#(tracked),"screensWithDowntime":\#(scenario == .attention ? 2 : 0),"screensUnmeasured":\#(scenario == .attention ? 1 : 0),
         "trackedSeconds":\#(tracked * count * seconds),"upSeconds":0,"impairedSeconds":0,"downSeconds":0,
         "uptimePercent":\#(uptime),"previousUptimePercent":\#(previous),"buckets":[\#(tracked == 0 ? "" : buckets.joined(separator: ","))],"screens":[]}
        """#
    }

    private func screenDetail(_ id: String, _ scenario: Scenario) -> String {
        let index = Self.screens.firstIndex { $0.id == id } ?? 0
        let screen = Self.screens[index]
        let state = state(index, scenario)
        let assign = scenario != .restricted
        return #"""
        {"generatedAt":"\#(Self.iso(0))","id":"\#(id)","name":"\#(screen.name)","location":"\#(screen.location)","roomName":"","status":"\#(state.status)","enabled":true,
         "platform":"edge","playerVersion":"0.27.1","permissions":\#(permissions(scenario)),"playback":{"state":"\#(state.playback)"},
         "actual":{},"expected":{"source":"none"},"overrides":[],"upcoming":[],"incidents":[],"attention":\#(state.reasons),"commands":[],"actions":[],
         "commandActions":\#(commandActions(screenID: id, scenario)),"studioPath":"/screens/\#(id)",
         "defaultContent":{"type":"playlist","id":"d4000000-0000-4000-8000-000000000001","name":"Morning Announcements"},
         "preview":{"status":"available","imageAvailable":true,"capturedAt":"\#(capturedAt)","width":1920,"height":1080,"captureAvailable":true},
         "presentations":[{"id":"show_now","available":\#(assign),"path":"/__native/modal/show-now"\#(assign ? "" : #","reason":"permission_denied""#)}]}
        """#
    }

    private func groupDetail(_ id: String, _ scenario: Scenario) -> String {
        let group = Self.groups.first { $0.id == id } ?? Self.groups[0]
        let rows = group.members.map { row($0, Self.screens[$0], scenario) }.joined(separator: ",")
        return #"""
        {"generatedAt":"\#(Self.iso(0))","id":"\#(group.id)","name":"\#(group.name)","displayMode":"independent","permissions":\#(permissions(scenario)),
         "screens":[\#(rows)],"actions":[],"presentations":[{"id":"show_now","available":true,"path":"/__native/modal/show-now"}]}
        """#
    }

    /// A made-up screenshot: the content's name on a colored slide.
    static func slide(_ title: String, hue: CGFloat) -> Data {
        let size = CGSize(width: 640, height: 360)
        let renderer = UIGraphicsImageRenderer(size: size, format: { let f = UIGraphicsImageRendererFormat(); f.scale = 1; return f }())
        let image = renderer.image { context in
            let colors = [UIColor(hue: hue, saturation: 0.65, brightness: 0.55, alpha: 1).cgColor,
                          UIColor(hue: hue, saturation: 0.75, brightness: 0.25, alpha: 1).cgColor]
            let gradient = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors as CFArray, locations: [0, 1])!
            context.cgContext.drawLinearGradient(gradient, start: .zero, end: CGPoint(x: size.width, y: size.height), options: [])
            let paragraph = NSMutableParagraphStyle()
            paragraph.alignment = .left
            let attributes: [NSAttributedString.Key: Any] = [
                .font: UIFont.systemFont(ofSize: 44, weight: .bold), .foregroundColor: UIColor.white, .paragraphStyle: paragraph,
            ]
            (title as NSString).draw(in: CGRect(x: 40, y: 200, width: 560, height: 120), withAttributes: attributes)
            let small: [NSAttributedString.Key: Any] = [.font: UIFont.systemFont(ofSize: 22, weight: .medium), .foregroundColor: UIColor(white: 1, alpha: 0.75)]
            ("Fixture School" as NSString).draw(at: CGPoint(x: 40, y: 40), withAttributes: small)
        }
        return image.jpegData(compressionQuality: 0.8) ?? Data()
    }
}
