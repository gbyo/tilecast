import SwiftUI
import TilecastCore
import TilecastOperations

/// SF Symbols for the command catalog's semantic icon tokens. A token this
/// app does not know shows a generic symbol, so a new catalog command
/// needs no app release.
enum CommandIcon {
    static func symbol(_ token: String) -> String {
        switch token {
        case "identify": "viewfinder"
        case "sync": "arrow.triangle.2.circlepath"
        case "reload": "arrow.clockwise"
        case "retry": "arrow.uturn.backward"
        case "skip": "forward.end"
        case "pause": "pause.circle"
        case "play": "play.circle"
        case "power_on": "power"
        case "power_off": "power.dotted"
        case "input": "rectangle.connected.to.line.below"
        case "volume": "speaker.wave.2"
        case "mute": "speaker.slash"
        case "unmute": "speaker.wave.1"
        case "brightness": "sun.max"
        case "probe": "stethoscope"
        case "sleep": "moon.zzz"
        case "wake": "sunrise"
        case "renderer": "rectangle.stack"
        case "session": "play.rectangle"
        case "app_restart": "app.badge"
        case "restart": "restart"
        case "resync": "clock.arrow.2.circlepath"
        case "safe_mode": "shield.lefthalf.filled"
        case "self_test": "checklist"
        case "autostart": "bolt.badge.automatic"
        case "autostart_remove": "bolt.slash"
        case "airplay": "airplayvideo"
        case "clear_cache": "externaldrive.badge.xmark"
        case "clear_website": "globe.badge.chevron.backward"
        case "network": "network"
        case "update": "arrow.down.circle"
        default: "terminal"
        }
    }

    /// The submenu symbol of a catalog group. An unknown group gets a
    /// generic symbol.
    static func group(_ group: String) -> String {
        switch group {
        case "playback": "play.rectangle"
        case "display": "tv"
        case "recovery": "cross.case"
        case "player": "cpu"
        case "maintenance": "wrench.and.screwdriver"
        case "presentation": "rectangle.on.rectangle"
        case "updates": "arrow.down.circle"
        default: "ellipsis.circle"
        }
    }
}

/// A command waiting for its parameters, for the form sheet.
struct CommandFormRequest: Identifiable {
    let id = UUID()
    let action: CommandAction
    let screenID: String
    let screenName: String
}

/// The screen actions built from the Server's command catalog. Labels,
/// icons, grouping, confirmation and parameters all come from the Server;
/// the app adds only the way it sends: one tap, a confirmation, or a form.
@MainActor
enum CatalogCommandActions {
    /// Keyboard shortcuts for a few common commands. A command without one
    /// is still in the menus.
    private static let shortcuts: [String: KeyboardShortcut] = [
        "identify_screen": KeyboardShortcut("i", modifiers: [.command, .shift]),
        "sync_now": KeyboardShortcut("r", modifiers: [.command, .option]),
    ]

    static func actions(_ commands: [CommandAction], store: OperationsStore,
                        openStudio: @escaping (String, String) -> Void,
                        presentForm: @escaping (CommandFormRequest) -> Void) -> [ResourceAction<ScreenDetail>] {
        commands.map { command in
            let title = LocalizedStringResource(stringLiteral: command.title)
            let inProgress: (ScreenDetail) -> Bool = { detail in
                store.tracker.inProgress(target: .screen(id: detail.id, name: detail.name),
                                         kind: .command(type: command.commandType), serverID: store.serverID) != nil
            }
            let confirmation: (([ScreenDetail]) -> ResourceAction<ScreenDetail>.Confirmation)?
            if let confirm = command.confirmation, command.parameters.isEmpty {
                confirmation = { _ in
                    .init(title: LocalizedStringResource(stringLiteral: confirm.title),
                          message: LocalizedStringResource(stringLiteral: confirm.message),
                          confirmLabel: title, destructive: command.interruptsPlayback)
                }
            } else {
                confirmation = nil
            }
            return ResourceAction(
                id: "screen.command.\(command.commandType)", title: title,
                systemImage: CommandIcon.symbol(command.icon),
                section: "commands",
                submenu: (LocalizedStringResource(stringLiteral: command.groupTitle), CommandIcon.group(command.group)),
                role: command.isDestructive ? .destructive : nil,
                shortcut: shortcuts[command.commandType],
                confirmation: confirmation,
                availability: { targets in
                    guard command.available else { return .disabled(command.reason.map(reasonText)) }
                    // One of each command at a time: the Server already has it.
                    if let detail = targets.first, inProgress(detail) { return .disabled("Waiting for the Player.") }
                    return .available
                }
            ) { targets in
                guard let detail = targets.first else { return }
                guard command.isNativelySupported else {
                    // A kind or parameter this app can't render: the
                    // Studio page that offers the same command.
                    if let studioPath = command.studioPath ?? detail.studioPath { openStudio(studioPath, detail.name) }
                    return
                }
                if !command.parameters.isEmpty {
                    presentForm(CommandFormRequest(action: command, screenID: detail.id, screenName: detail.name))
                    return
                }
                guard let service = await store.service() else { return }
                store.tracker.sendCommand(command.commandType, screenID: detail.id, screenName: detail.name,
                                          serverID: store.serverID, installationID: store.installationID, service: service)
            }
        }
    }
}

/// The parameters of one command, bounded by the catalog. Send queues the
/// command once with its own idempotency key; the Server validates the
/// payload again.
struct CommandParameterSheet: View {
    let request: CommandFormRequest
    let store: OperationsStore

    @Environment(\.dismiss) private var dismiss
    @State private var form: CommandParameterForm
    @State private var confirming = false

    init(request: CommandFormRequest, store: OperationsStore) {
        self.request = request
        self.store = store
        _form = State(initialValue: CommandParameterForm(action: request.action))
    }

    private var action: CommandAction { request.action }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    ForEach(action.parameters, id: \.name) { parameter in
                        CommandParameterField(parameter: parameter, form: $form)
                    }
                } footer: {
                    if let description = action.description {
                        Text(verbatim: description)
                    }
                }
                if let confirmation = action.confirmation {
                    Section {
                        Text(verbatim: confirmation.message).foregroundStyle(.secondary)
                    }
                }
            }
            .navigationTitle(Text(verbatim: action.title))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Send") {
                        if action.confirmation != nil { confirming = true } else { Task { await send() } }
                    }
                    .disabled(!form.isValid)
                    .accessibilityIdentifier("command.send")
                }
            }
            .confirmationDialog(Text(verbatim: action.confirmation?.title ?? action.title), isPresented: $confirming,
                                titleVisibility: .visible) {
                Button(role: action.interruptsPlayback ? .destructive : nil) {
                    Task { await send() }
                } label: {
                    Text(verbatim: action.title)
                }
            } message: {
                if let message = action.confirmation?.message { Text(verbatim: message) }
            }
        }
    }

    private func send() async {
        guard let payload = form.payload, let service = await store.service() else { return }
        store.tracker.sendCommand(action.commandType, payload: payload, screenID: request.screenID,
                                  screenName: request.screenName, serverID: store.serverID,
                                  installationID: store.installationID, service: service)
        dismiss()
    }
}

/// One parameter's control. The catalog suggests a control; an integer
/// with bounds becomes a slider or a stepper, a string a text field.
struct CommandParameterField: View {
    let parameter: CommandParameter
    @Binding var form: CommandParameterForm

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            control
            if let issue = form.issue(for: parameter) {
                Text(issueText(issue)).font(.footnote).foregroundStyle(.orange)
            }
        }
    }

    @ViewBuilder private var control: some View {
        switch parameter._type {
        case "integer":
            integerControl
        case "boolean":
            Toggle(isOn: Binding(
                get: { if case .boolean(let value) = form.values[parameter.name] { value } else { false } },
                set: { form.values[parameter.name] = .boolean($0) }
            )) {
                Text(verbatim: parameter.label)
            }
        case "enum":
            Picker(selection: Binding(
                get: { if case .string(let value) = form.values[parameter.name] { value } else { "" } },
                set: { form.values[parameter.name] = .string($0) }
            )) {
                ForEach(parameter.options ?? [], id: \.value) { option in
                    Text(verbatim: option.label).tag(option.value)
                }
            } label: {
                Text(verbatim: parameter.label)
            }
        default:
            TextField(text: Binding(
                get: { if case .string(let value) = form.values[parameter.name] { value } else { "" } },
                set: { form.values[parameter.name] = .string($0) }
            )) {
                Text(verbatim: parameter.label)
            }
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
        }
    }

    private var integer: Int64 {
        if case .integer(let value) = form.values[parameter.name] { value } else { parameter.min ?? 0 }
    }

    @ViewBuilder private var integerControl: some View {
        let minimum = parameter.min ?? 0
        let maximum = parameter.max ?? Swift.max(minimum, integer) + 100
        let step = Swift.max(parameter.step ?? 1, 1)
        if parameter.control == "slider", maximum > minimum {
            VStack(alignment: .leading) {
                LabeledContent {
                    valueText(integer)
                } label: {
                    Text(verbatim: parameter.label)
                }
                Slider(value: sliderValue(step: step), in: Double(minimum)...Double(maximum), step: Double(step)) {
                    Text(verbatim: parameter.label)
                }
            }
        } else {
            Stepper(value: Binding(
                get: { integer },
                set: { form.values[parameter.name] = .integer($0) }
            ), in: minimum...maximum, step: Int(clamping: step)) {
                LabeledContent {
                    valueText(integer)
                } label: {
                    Text(verbatim: parameter.label)
                }
            }
        }
    }

    private func sliderValue(step: Int64) -> Binding<Double> {
        Binding(
            get: { Double(integer) },
            set: { value in
                let steps = Int64((value / Double(step)).rounded())
                form.values[parameter.name] = .integer(steps * step)
            }
        )
    }

    private func valueText(_ value: Int64) -> Text {
        switch parameter.unit {
        case "seconds": Text(Duration.seconds(value), format: .units(allowed: [.minutes, .seconds], width: .abbreviated))
        case "minutes": Text(Duration.seconds(value * 60), format: .units(allowed: [.hours, .minutes], width: .abbreviated))
        case "percent": Text(Double(value) / 100, format: .percent)
        default: Text(value, format: .number)
        }
    }

    private func issueText(_ issue: CommandParameterForm.Issue) -> LocalizedStringResource {
        switch issue {
        case .required: "Enter a value."
        case .belowMinimum(let minimum): "Enter \(minimum) or more."
        case .aboveMaximum(let maximum): "Enter \(maximum) or less."
        case .tooLong(let limit): "Use at most \(limit) characters."
        case .mismatchedPattern: "The Server doesn't accept this value."
        case .unknownOption: "Choose one of the options."
        }
    }
}
