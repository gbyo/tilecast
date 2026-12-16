import SwiftUI

/// One action on a resource type, defined once in its feature and rendered by
/// every native surface: context menus, visible overflow menus, toolbars,
/// swipe actions, and keyboard commands. Every surface calls the same
/// handler. The Server still authorizes and validates each request; the
/// availability here only decides what the app offers.
///
/// This follows Studio's `StudioAction` vocabulary (identifier, label, icon,
/// tone, disabled reason, grouping) without sharing any JavaScript.
struct ResourceAction<Target: Sendable>: Identifiable {
    enum Availability: Equatable {
        case available
        /// Shown, but not usable, in visible menus. Left out of context menus.
        case disabled(LocalizedStringResource?)
        /// Not offered for this selection.
        case hidden
    }

    /// How many targets the action takes.
    enum Selection {
        case single
        case multiple
        /// One or more.
        case any

        func accepts(_ count: Int) -> Bool {
            switch self {
            case .single: count == 1
            case .multiple: count > 1
            case .any: count >= 1
            }
        }
    }

    struct Confirmation {
        var title: LocalizedStringResource
        var message: LocalizedStringResource?
        var confirmLabel: LocalizedStringResource
        var destructive: Bool
    }

    let id: String
    let title: LocalizedStringResource
    let systemImage: String
    /// The section the action belongs to. Sections keep their first
    /// appearance order; destructive actions always come last.
    var section: String = "main"
    /// A shallow submenu inside the section, for example the display
    /// power commands.
    var submenu: (title: LocalizedStringResource, systemImage: String)?
    var role: ButtonRole?
    var selection: Selection = .single
    /// Context menus show only what applies to the selection. Visible
    /// overflow menus can keep a disabled action for discoverability.
    var inContextMenu = true
    var inOverflowMenu = true
    var shortcut: KeyboardShortcut?
    var confirmation: (([Target]) -> Confirmation)?
    var availability: ([Target]) -> Availability = { _ in .available }
    let perform: @MainActor ([Target]) async -> Void

    var isDestructive: Bool { role == .destructive }

    func resolvedAvailability(for targets: [Target]) -> Availability {
        guard selection.accepts(targets.count) else { return .hidden }
        return availability(targets)
    }
}

/// Where a set of actions is shown.
enum ActionPresentation {
    case contextMenu
    case overflowMenu
}

/// The actions of one menu, in display order, ready to render.
struct ResolvedActionMenu<Target: Sendable> {
    struct Entry: Identifiable {
        let action: ResourceAction<Target>
        let disabled: Bool
        let reason: LocalizedStringResource?
        var id: String { action.id }
    }

    /// A section: plain entries, and shallow submenus by title.
    struct Section: Identifiable {
        let id: String
        var items: [Item]
    }

    enum Item: Identifiable {
        case entry(Entry)
        case submenu(id: String, title: LocalizedStringResource, systemImage: String, entries: [Entry])

        var id: String {
            switch self {
            case .entry(let entry): entry.id
            case .submenu(let id, _, _, _): "submenu:\(id)"
            }
        }
    }

    let sections: [Section]
    var isEmpty: Bool { sections.isEmpty }

    /// Resolves availability for the selection. Hidden actions and, in a
    /// context menu, disabled actions are left out. Empty sections and
    /// submenus are removed. Destructive actions move to a final section.
    init(_ actions: [ResourceAction<Target>], targets: [Target], presentation: ActionPresentation) {
        var ordered: [String] = []
        var bySection: [String: [Item]] = [:]
        var destructive: [Item] = []
        for action in actions {
            guard presentation == .contextMenu ? action.inContextMenu : action.inOverflowMenu else { continue }
            let entry: Entry
            switch action.resolvedAvailability(for: targets) {
            case .hidden: continue
            case .disabled(let reason):
                guard presentation == .overflowMenu else { continue }
                entry = Entry(action: action, disabled: true, reason: reason)
            case .available:
                entry = Entry(action: action, disabled: false, reason: nil)
            }
            if action.isDestructive {
                destructive.append(.entry(entry))
                continue
            }
            if !ordered.contains(action.section) { ordered.append(action.section) }
            if let submenu = action.submenu {
                let key = "\(action.section)/\(String(localized: submenu.title))"
                var items = bySection[action.section, default: []]
                if let index = items.firstIndex(where: { $0.id == "submenu:\(key)" }),
                   case .submenu(let id, let title, let image, var entries) = items[index] {
                    entries.append(entry)
                    items[index] = .submenu(id: id, title: title, systemImage: image, entries: entries)
                } else {
                    items.append(.submenu(id: key, title: submenu.title, systemImage: submenu.systemImage, entries: [entry]))
                }
                bySection[action.section] = items
            } else {
                bySection[action.section, default: []].append(.entry(entry))
            }
        }
        var sections = ordered.compactMap { id in bySection[id].map { Section(id: id, items: $0) } }
        if !destructive.isEmpty { sections.append(Section(id: "destructive", items: destructive)) }
        self.sections = sections.filter { !$0.items.isEmpty }
    }

    /// Every entry, flattened, for keyboard commands.
    var entries: [Entry] {
        sections.flatMap { section in
            section.items.flatMap { item -> [Entry] in
                switch item {
                case .entry(let entry): [entry]
                case .submenu(_, _, _, let entries): entries
                }
            }
        }
    }
}

/// Runs actions and owns the confirmation that a consequential action asks
/// for first. One runner belongs to one surface, which presents its dialog.
@MainActor
@Observable
final class ActionRunner<Target: Sendable> {
    struct PendingConfirmation: Identifiable {
        let id = UUID()
        let confirmation: ResourceAction<Target>.Confirmation
        let run: @MainActor () async -> Void
    }

    var pending: PendingConfirmation?
    /// The actions whose handler has not returned. A second request for one
    /// of them is ignored, so a double tap or a repeated shortcut submits
    /// once.
    private(set) var running: Set<String> = []

    func isRunning(_ id: String) -> Bool { running.contains(id) }

    /// Validates the selection again, asks for confirmation when the action
    /// needs it, and runs the handler. The same path serves every surface.
    func run(_ action: ResourceAction<Target>, on targets: [Target]) {
        guard action.resolvedAvailability(for: targets) == .available, !running.contains(action.id),
              pending == nil else { return }
        let execute: @MainActor () async -> Void = { [weak self] in
            guard let self, !running.contains(action.id) else { return }
            running.insert(action.id)
            defer { running.remove(action.id) }
            await action.perform(targets)
        }
        if let confirm = action.confirmation {
            pending = PendingConfirmation(confirmation: confirm(targets), run: execute)
        } else {
            Task { await execute() }
        }
    }

    func confirm() {
        guard let pending else { return }
        self.pending = nil
        Task { await pending.run() }
    }
}

/// The menu content of a set of actions. Use it inside `.contextMenu`,
/// `Menu`, or `.contextMenu(forSelectionType:)`.
struct ResourceActionMenuContent<Target: Sendable>: View {
    let menu: ResolvedActionMenu<Target>
    let targets: [Target]
    let runner: ActionRunner<Target>

    init(_ actions: [ResourceAction<Target>], targets: [Target], presentation: ActionPresentation, runner: ActionRunner<Target>) {
        menu = ResolvedActionMenu(actions, targets: targets, presentation: presentation)
        self.targets = targets
        self.runner = runner
    }

    var body: some View {
        ForEach(menu.sections) { section in
            Section {
                ForEach(section.items) { item in
                    switch item {
                    case .entry(let entry):
                        button(entry)
                    case .submenu(_, let title, let systemImage, let entries):
                        Menu {
                            ForEach(entries) { button($0) }
                        } label: {
                            Label { Text(title) } icon: { Image(systemName: systemImage) }
                        }
                    }
                }
            }
        }
    }

    private func button(_ entry: ResolvedActionMenu<Target>.Entry) -> some View {
        ResourceActionButton(entry: entry, targets: targets, runner: runner)
    }
}

/// One resolved action as a menu button: its title, and the reason when it
/// is unavailable.
struct ResourceActionButton<Target: Sendable>: View {
    let entry: ResolvedActionMenu<Target>.Entry
    let targets: [Target]
    let runner: ActionRunner<Target>

    var body: some View {
        Button(role: entry.action.role) {
            runner.run(entry.action, on: targets)
        } label: {
            Label { Text(entry.action.title) } icon: { Image(systemName: entry.action.systemImage) }
            if let reason = entry.reason { Text(reason) }
        }
        .disabled(entry.disabled || runner.isRunning(entry.action.id))
        .keyboardShortcut(entry.action.shortcut)
        .accessibilityIdentifier("action.\(entry.action.id)")
    }
}

/// The few most frequent actions of a detail view as large buttons, in the
/// order given. An unavailable action stays visible, disabled, with its
/// reason as the accessibility hint; a hidden one is left out.
struct ResourcePrimaryActions<Target: Sendable>: View {
    let actions: [ResourceAction<Target>]
    let ids: [String]
    let targets: [Target]
    let runner: ActionRunner<Target>

    var body: some View {
        let entries = ResolvedActionMenu(actions.filter { ids.contains($0.id) }, targets: targets, presentation: .overflowMenu)
            .entries.sorted { (ids.firstIndex(of: $0.id) ?? 0) < (ids.firstIndex(of: $1.id) ?? 0) }
        if !entries.isEmpty {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 10) {
                    ForEach(entries) { entry in button(entry) }
                }
                VStack(spacing: 8) {
                    ForEach(entries) { entry in button(entry) }
                }
            }
        }
    }

    private func button(_ entry: ResolvedActionMenu<Target>.Entry) -> some View {
        Button(role: entry.action.role) {
            runner.run(entry.action, on: targets)
        } label: {
            Label { Text(entry.action.title) } icon: { Image(systemName: entry.action.systemImage) }
                .font(.subheadline.weight(.medium))
                .fixedSize(horizontal: true, vertical: false)
                .frame(maxWidth: .infinity, minHeight: 30)
        }
        .buttonStyle(.bordered)
        .buttonBorderShape(.roundedRectangle(radius: 10))
        .disabled(entry.disabled || runner.isRunning(entry.action.id))
        .accessibilityHint(entry.reason.map { Text($0) } ?? Text(verbatim: ""))
        .keyboardShortcut(entry.action.shortcut)
        .accessibilityIdentifier("action.\(entry.action.id)")
    }
}

/// The grouped secondary actions of a detail view: one menu per submenu,
/// in a row that scrolls when the text is large.
struct ResourceActionMenuRow<Target: Sendable>: View {
    let actions: [ResourceAction<Target>]
    let targets: [Target]
    let runner: ActionRunner<Target>

    var body: some View {
        let menu = ResolvedActionMenu(actions, targets: targets, presentation: .overflowMenu)
        let items = menu.sections.flatMap(\.items)
        if !items.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(items) { item in
                        switch item {
                        case .submenu(let id, let title, let systemImage, let entries):
                            Menu {
                                ForEach(entries) { ResourceActionButton(entry: $0, targets: targets, runner: runner) }
                            } label: {
                                Label { Text(title) } icon: { Image(systemName: systemImage) }
                            }
                            .buttonStyle(.bordered)
                            .accessibilityIdentifier("menu.\(id)")
                        case .entry(let entry):
                            ResourceActionButton(entry: entry, targets: targets, runner: runner)
                                .buttonStyle(.bordered)
                        }
                    }
                }
            }
            .scrollClipDisabled()
        }
    }
}

/// A visible overflow button with the same actions as the context menu.
struct ResourceActionOverflowMenu<Target: Sendable>: View {
    let actions: [ResourceAction<Target>]
    let targets: [Target]
    let runner: ActionRunner<Target>

    var body: some View {
        let menu = ResolvedActionMenu(actions, targets: targets, presentation: .overflowMenu)
        if !menu.isEmpty {
            Menu {
                ResourceActionMenuContent(actions, targets: targets, presentation: .overflowMenu, runner: runner)
            } label: {
                Label("More Actions", systemImage: "ellipsis")
            }
            .accessibilityIdentifier("actions.overflow")
        }
    }
}

/// Swipe actions for the few frequent actions a list names, by identifier.
struct ResourceSwipeActions<Target: Sendable>: View {
    let actions: [ResourceAction<Target>]
    let ids: [String]
    let target: Target
    let runner: ActionRunner<Target>

    var body: some View {
        ForEach(ids, id: \.self) { id in
            if let action = actions.first(where: { $0.id == id }),
               action.resolvedAvailability(for: [target]) == .available {
                Button(role: action.role) {
                    runner.run(action, on: [target])
                } label: {
                    Label { Text(action.title) } icon: { Image(systemName: action.systemImage) }
                }
                .tint(action.isDestructive ? .red : .accentColor)
            }
        }
    }
}

extension View {
    /// Presents the runner's pending confirmation as a native dialog.
    func actionConfirmations<Target: Sendable>(_ runner: ActionRunner<Target>) -> some View {
        modifier(ActionConfirmationDialog(runner: runner))
    }
}

private struct ActionConfirmationDialog<Target: Sendable>: ViewModifier {
    @Bindable var runner: ActionRunner<Target>

    func body(content: Content) -> some View {
        content.confirmationDialog(
            runner.pending.map { Text($0.confirmation.title) } ?? Text(verbatim: ""),
            isPresented: Binding(get: { runner.pending != nil }, set: { if !$0 { runner.pending = nil } }),
            titleVisibility: .visible,
            presenting: runner.pending
        ) { pending in
            Button(role: pending.confirmation.destructive ? .destructive : nil) {
                runner.confirm()
            } label: {
                Text(pending.confirmation.confirmLabel)
            }
            .accessibilityIdentifier("action.confirm")
            Button("Cancel", role: .cancel) { runner.pending = nil }
        } message: { pending in
            if let message = pending.confirmation.message { Text(message) }
        }
    }
}

/// Keyboard commands for the focused resource selection. A surface publishes
/// the actions for what is selected; the app's command menu renders them,
/// so the iPad menu bar and hardware keyboard reach the same handlers.
struct FocusedResourceActions {
    struct Command: Identifiable {
        let id: String
        let title: LocalizedStringResource
        let systemImage: String
        let shortcut: KeyboardShortcut?
        let disabled: Bool
        let role: ButtonRole?
        let run: @MainActor () -> Void
    }

    let menuTitle: LocalizedStringResource
    let commands: [Command]

    @MainActor
    init<Target: Sendable>(_ menuTitle: LocalizedStringResource, actions: [ResourceAction<Target>], targets: [Target], runner: ActionRunner<Target>) {
        self.menuTitle = menuTitle
        commands = ResolvedActionMenu(actions, targets: targets, presentation: .overflowMenu).entries.map { entry in
            Command(id: entry.action.id, title: entry.action.title, systemImage: entry.action.systemImage,
                    shortcut: entry.action.shortcut, disabled: entry.disabled, role: entry.action.role) {
                runner.run(entry.action, on: targets)
            }
        }
    }
}

extension FocusedValues {
    @Entry var resourceActions: FocusedResourceActions?
}

/// The Actions menu in the iPad menu bar: whatever the focused surface
/// selected. Keyboard shortcuts work from a hardware keyboard.
struct ResourceActionCommands: Commands {
    @FocusedValue(\.resourceActions) private var focused

    var body: some Commands {
        CommandMenu("Actions") {
            if let focused, !focused.commands.isEmpty {
                ForEach(focused.commands) { command in
                    Button(role: command.role) { command.run() } label: {
                        Label { Text(command.title) } icon: { Image(systemName: command.systemImage) }
                    }
                    .keyboardShortcut(command.shortcut)
                    .disabled(command.disabled)
                }
            } else {
                Button("No Selection") {}.disabled(true)
            }
        }
    }
}
