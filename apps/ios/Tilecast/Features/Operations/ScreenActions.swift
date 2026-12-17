import SwiftUI
import TilecastCore
import TilecastOperations

/// A screen as the action model sees it: identity plus the computed status
/// the Server sent with the row.
struct ScreenTarget: Hashable, Sendable, Identifiable {
    let id: String
    let name: String
    let status: String

    init(_ row: ScreenRow) {
        id = row.id
        name = row.name
        status = row.status
    }

    init(id: String, name: String, status: String) {
        self.id = id
        self.name = name
        self.status = status
    }

    var isConnected: Bool { ScreenStatusStyle.isConnected(status) }
}

/// The Player commands the app offers, by command type. The Server decides
/// whether each one applies to a screen.
enum PlayerCommands {
    static let all = [
        "identify_screen", "sync_now", "reload_playback",
        "restart_player_process", "display_power_on", "display_power_off",
    ]
    /// Commands that send on the first tap for one connected screen. They do
    /// not interrupt what the screen shows.
    static let immediate: Set<String> = ["identify_screen", "sync_now"]
}

/// Where a Server command appears on a screen or Display Group: Identify
/// among the primary actions, the others in a menu by what they affect.
enum CommandPlacement {
    static func placement(_ actionID: String) -> (section: String, submenu: (title: LocalizedStringResource, systemImage: String)?) {
        let section = switch actionID {
        case "identify": "primary"
        case "sync", "reload": "playback"
        case "display_on", "display_off": "display"
        default: "player"
        }
        guard section != "primary" else { return (section, nil) }
        return (section, (title(section), symbol(section)))
    }

    private static func title(_ section: String) -> LocalizedStringResource {
        switch section {
        case "playback": "Playback"
        case "display": "Display Power"
        default: "Player"
        }
    }

    private static func symbol(_ section: String) -> String {
        switch section {
        case "playback": "play.rectangle"
        case "display": "tv"
        default: "cpu"
        }
    }
}

extension OperationsError {
    /// What the person can do about the failure.
    var message: LocalizedStringResource {
        switch self {
        case .unauthenticated: "Sign in again to continue."
        case .forbidden: "Your account can't do this."
        case .notFound: "This is no longer available."
        case .conflict: "The Server refused this because the target changed. Check it and try again."
        case .invalid: "The Server refused this request."
        case .rateLimited: "Too many requests. Try again shortly."
        case .unavailable, .relayUnreachable: "The Server can't be reached."
        case .unexpectedResponse: "The Server sent an answer this app doesn't understand."
        }
    }
}

/// The actions on screens in lists, grids and tables. One definition serves
/// the context menu, the visible overflow menu, swipe actions and the
/// keyboard commands.
@MainActor
enum ScreenActions {
    struct Context {
        let store: OperationsStore
        let open: (ScreenTarget) -> Void
        /// Opens the native screenshot viewer. Nil without a native credential.
        let preview: ((ScreenTarget) -> Void)?
        /// Opens Studio's Watch Live for the screen. Nil without a native
        /// credential.
        var watchLive: ((ScreenTarget) async -> Void)?
        /// Starts a confirmed bulk command for the selection.
        let bulk: (String, [ScreenTarget]) -> Void
        let unavailable: () -> Void
        /// Receives favorite changes, so a person can undo them.
        var undoManager: UndoManager?
    }

    static func actions(_ context: Context) -> [ResourceAction<ScreenTarget>] {
        let canCommand = context.store.permissions?.sendCommands == true
        var actions: [ResourceAction<ScreenTarget>] = [
            ResourceAction(id: "screen.open", title: "Open", systemImage: "info.circle", section: "open",
                           inOverflowMenu: false) { targets in
                if let target = targets.first { context.open(target) }
            },
        ]
        if let preview = context.preview {
            actions.append(ResourceAction(id: "screen.screenshot", title: "Screenshot", systemImage: "photo",
                                          section: "open", shortcut: KeyboardShortcut("p", modifiers: [.command, .shift])) { targets in
                if let target = targets.first { preview(target) }
            })
        }
        if let watchLive = context.watchLive {
            // The row has no presentation path: the handler reads the
            // screen's detail, which names it and says whether it applies.
            actions.append(ResourceAction(
                id: "screen.watchLive", title: "Watch Live", systemImage: "dot.radiowaves.left.and.right", section: "open",
                availability: { targets in
                    targets.first?.isConnected == true ? .available : .disabled("The Player isn't connected.")
                }
            ) { targets in
                if let target = targets.first { await watchLive(target) }
            })
        }
        // Favorites are the account's own Overview choice. They appear once
        // the Overview store knows the account.
        let overview = context.store.overview
        if overview.preferences != nil {
            actions.append(ResourceAction(
                id: "screen.favorite.add", title: "Add to Favorites", systemImage: "star", section: "favorite",
                availability: { targets in
                    targets.first.map { overview.isFavorite(screen: $0.id) } == false ? .available : .hidden
                }
            ) { targets in
                if let target = targets.first { overview.toggleFavorite(screen: target.id, undoManager: context.undoManager) }
            })
            actions.append(ResourceAction(
                id: "screen.favorite.remove", title: "Remove from Favorites", systemImage: "star.slash", section: "favorite",
                availability: { targets in
                    targets.first.map { overview.isFavorite(screen: $0.id) } == true ? .available : .hidden
                }
            ) { targets in
                if let target = targets.first { overview.toggleFavorite(screen: target.id, undoManager: context.undoManager) }
            })
        }
        // One connected screen: the commands that do not interrupt playback
        // send at once, each tracked with its own idempotency key. The
        // Server's catalog names them; an older Server gets the app's list.
        let catalog = context.store.commandCatalog?.filter { $0.isNativelySupported }
        let immediate: [(type: String, title: LocalizedStringResource, symbol: String)] = catalog.map { commands in
            commands.filter(\.sendsImmediately).filter { $0.group == "playback" }.map {
                ($0.commandType, LocalizedStringResource(stringLiteral: $0.title), CommandIcon.symbol($0.icon))
            }
        } ?? PlayerCommands.all.filter { PlayerCommands.immediate.contains($0) }.map {
            ($0, ScreenActionStyle($0).label, ScreenActionStyle($0).symbol)
        }
        for (command, title, symbol) in immediate {
            actions.append(ResourceAction(
                id: "screen.command.\(command)", title: title, systemImage: symbol, section: "commands",
                shortcut: command == "identify_screen" ? KeyboardShortcut("i", modifiers: [.command, .shift]) : nil,
                availability: { targets in
                    guard canCommand else { return .hidden }
                    return targets.first?.isConnected == true ? .available : .disabled("The Player isn't connected.")
                }
            ) { targets in
                guard let target = targets.first else { return }
                guard let service = await context.store.service() else {
                    context.unavailable()
                    return
                }
                context.store.tracker.sendCommand(command, screenID: target.id, screenName: target.name,
                                                  serverID: context.store.serverID,
                                                  installationID: context.store.installationID, service: service)
            })
        }
        // Several screens: every command goes through the Server's bulk
        // preview, which the person confirms before it applies.
        // Commands with parameters are sent to one screen at a time.
        let bulk: [(type: String, title: LocalizedStringResource, symbol: String)] = catalog.map { commands in
            commands.filter { $0.appliesToSelections && $0.parameters.isEmpty }.map {
                ($0.commandType, LocalizedStringResource(stringLiteral: $0.title), CommandIcon.symbol($0.icon))
            }
        } ?? PlayerCommands.all.map { ($0, ScreenActionStyle($0).label, ScreenActionStyle($0).symbol) }
        for (command, title, symbol) in bulk {
            actions.append(ResourceAction(
                id: "screens.bulk.\(command)", title: title, systemImage: symbol, section: "commands",
                submenu: ("Send Command", "terminal"), selection: .multiple,
                availability: { _ in canCommand ? .available : .hidden }
            ) { targets in
                context.bulk(command, targets)
            })
        }
        return actions
    }
}

/// A command for a selection of screens: the Server's preview, the person's
/// confirmation, then apply with the confirmed change count.
struct BulkCommandRequest: Identifiable {
    let id = UUID()
    let commandType: String
    let targets: [ScreenTarget]
}

struct BulkCommandSheet: View {
    let request: BulkCommandRequest
    let store: OperationsStore

    @Environment(\.dismiss) private var dismiss
    @State private var phase: Phase = .previewing
    @State private var applying = false

    enum Phase {
        case previewing
        case preview(BulkPreview)
        case applied(BulkOperation?)
        case failed(OperationsError, preview: BulkPreview?)
    }

    private var style: ScreenActionStyle { ScreenActionStyle(request.commandType) }
    private var catalogEntry: CommandAction? {
        store.commandCatalog?.first { $0.commandType == request.commandType }
    }
    private var disruptive: Bool { catalogEntry?.interruptsPlayback ?? style.disruptive }

    var body: some View {
        NavigationStack {
            List {
                content
            }
            .navigationTitle(Text(store.commandTitle(request.commandType)))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(isFinished ? "Done" : "Cancel") { dismiss() }
                        .disabled(applying)
                }
                if case .preview(let preview) = phase, preview.changeCount > 0 {
                    ToolbarItem(placement: .confirmationAction) {
                        Button(role: disruptive ? .destructive : nil) {
                            Task { await apply(preview) }
                        } label: {
                            Text("Send")
                        }
                        .disabled(applying)
                        .accessibilityIdentifier("bulk.apply")
                    }
                }
            }
            .task { await loadPreview() }
        }
        .interactiveDismissDisabled(applying)
    }

    private var isFinished: Bool {
        if case .applied = phase { return true }
        return false
    }

    @ViewBuilder private var content: some View {
        switch phase {
        case .previewing:
            HStack {
                ProgressView()
                Text("Checking the screens…")
            }
        case .preview(let preview):
            previewSections(preview)
        case .applied(let operation):
            Section {
                if let operation {
                    LabeledContent("Sent", value: operation.appliedCount, format: .number)
                    if operation.skippedCount > 0 {
                        LabeledContent("Skipped", value: operation.skippedCount, format: .number)
                    }
                    if operation.failedCount > 0 {
                        LabeledContent("Failed", value: operation.failedCount, format: .number)
                    }
                } else {
                    ToneLabel(text: "The Server accepted the command.", symbol: "checkmark.circle", tone: .active)
                }
            } footer: {
                Text("The Server queued the commands. Each Player runs its command when it next connects.")
            }
            if let results = operation?.results.filter({ $0.error != nil || $0.blocked != nil }), !results.isEmpty {
                Section("Not Sent") { ForEach(results, id: \.screenId) { change in changeRow(change) } }
            }
        case .failed(let error, let preview):
            Section {
                ToneLabel(text: error.message, symbol: "exclamationmark.triangle.fill", tone: .degraded)
                if error == .conflict {
                    Button("Check Again") { Task { await loadPreview() } }
                }
            } footer: {
                if preview != nil, error != .conflict {
                    Text("The request may have reached the Server. Check the screens before you send it again.")
                }
            }
        }
    }

    @ViewBuilder private func previewSections(_ preview: BulkPreview) -> some View {
        Section {
            LabeledContent("Will receive it", value: preview.changeCount, format: .number)
            if preview.blockedCount > 0 {
                LabeledContent("Can't receive it", value: preview.blockedCount, format: .number)
            }
            if preview.unchangedCount > 0 {
                LabeledContent("Unchanged", value: preview.unchangedCount, format: .number)
            }
        } footer: {
            if disruptive {
                Text("This interrupts what the screens show.")
            }
        }
        if !preview.warnings.isEmpty {
            Section("Warnings") {
                ForEach(preview.warnings, id: \.self) { Text(verbatim: $0) }
            }
        }
        Section("Screens") {
            ForEach(preview.screens, id: \.screenId) { changeRow($0) }
        }
    }

    private func changeRow(_ change: Components.Schemas.BulkScreenChange) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: change.name)
            if let blocked = change.blocked ?? change.error {
                Text(verbatim: blocked).font(.footnote).foregroundStyle(.secondary)
            } else if change.changes {
                Text(verbatim: change.next).font(.footnote).foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func loadPreview() async {
        phase = .previewing
        guard let bulk = await store.bulkCommands() else {
            phase = .failed(.unauthenticated, preview: nil)
            return
        }
        do {
            phase = .preview(try await bulk.preview(screenIDs: request.targets.map(\.id), commandType: request.commandType))
        } catch {
            phase = .failed(error, preview: nil)
        }
    }

    /// Applies once. A failure is shown, never retried on its own: apply has
    /// no idempotency key, and the Server may have applied it.
    private func apply(_ preview: BulkPreview) async {
        guard !applying else { return }
        applying = true
        defer { applying = false }
        guard let bulk = await store.bulkCommands() else {
            phase = .failed(.unauthenticated, preview: nil)
            return
        }
        do {
            let operation = try await bulk.apply(screenIDs: request.targets.map(\.id), commandType: request.commandType,
                                                 expectedChangeCount: preview.changeCount)
            phase = .applied(operation)
        } catch {
            phase = .failed(error, preview: preview)
        }
        await store.refresh()
    }
}
