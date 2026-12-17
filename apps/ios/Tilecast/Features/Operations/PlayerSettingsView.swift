import SwiftUI
import TilecastCore
import TilecastOperations

/// The Player settings of one screen or Display Group, rendered from the
/// Server's settings projection. The Server names each setting's control,
/// bounds, labels and current source, so a new registry setting appears
/// here without an app release. A control this app doesn't know opens
/// Studio. Changes are saved together with the revision that was read.
struct PlayerSettingsView: View {
    let target: PlayerSettingsDraft.Target
    let name: String
    let studioPath: String?
    let store: OperationsStore
    @Binding var path: [NativeRoute]

    @State private var settings: PlayerSettings?
    @State private var draft: PlayerSettingsDraft?
    @State private var error: OperationsError?
    @State private var saving = false
    @State private var saved = false
    @State private var conflict = false

    private var canEdit: Bool { store.permissions?.manageScreens == true }

    private var hasChanges: Bool {
        guard let settings, let draft else { return false }
        return PlayerSettingsDraft(settings: settings).overrides != draft.overrides
    }

    var body: some View {
        Form {
            if let error, settings != nil {
                OperationsErrorBanner(error: error) { await load() }
            }
            if let settings, let draft {
                ForEach(settings.sections, id: \.id) { section in
                    Section {
                        ForEach(section.settings, id: \.key) { setting in
                            PlayerSettingRow(setting: setting, draft: binding(draft), canEdit: canEdit) {
                                if let studioPath = studioPath { path.append(.studio(path: studioPath, title: name)) }
                            }
                        }
                    } header: {
                        Text(verbatim: section.title)
                    } footer: {
                        if let description = section.description { Text(verbatim: description) }
                    }
                }
            } else if let error {
                ContentUnavailableView {
                    Label { Text("Player Settings Unavailable") } icon: { Image(systemName: "exclamationmark.triangle") }
                } description: {
                    Text(error.message)
                } actions: {
                    Button("Try Again") { Task { await load() } }
                }
            }
        }
        .overlay { if settings == nil, error == nil { ProgressView() } }
        .navigationTitle(Text("Player Settings"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if canEdit {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }
                        .disabled(!hasChanges || saving)
                        .accessibilityIdentifier("playerSettings.save")
                }
                if hasChanges {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Revert") { draft = settings.map(PlayerSettingsDraft.init) }
                    }
                }
            }
        }
        .refreshable { await load() }
        .task(id: target) { await load() }
        .alert("Someone else changed these settings", isPresented: $conflict) {
            Button("Reload") { Task { await load() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Reload to see their changes, then make yours again.")
        }
        .sensoryFeedback(.success, trigger: saved)
    }

    private func binding(_ current: PlayerSettingsDraft) -> Binding<PlayerSettingsDraft> {
        Binding(get: { draft ?? current }, set: { draft = $0 })
    }

    private func load() async {
        guard let service = await store.management() else {
            error = .unauthenticated
            return
        }
        do {
            let value: PlayerSettings = switch target {
            case .screen(let id): try await service.playerSettings(screenID: id)
            case .group(let id): try await service.playerSettings(groupID: id)
            }
            settings = value
            draft = PlayerSettingsDraft(settings: value)
            error = nil
        } catch {
            self.error = error
        }
    }

    /// Saves once. A conflict asks the person to reload; any other failure
    /// is shown and never retried on its own.
    private func save() async {
        guard let draft, !saving, let service = await store.management() else { return }
        saving = true
        defer { saving = false }
        do {
            try await service.savePlayerSettings(draft)
            saved.toggle()
            await load()
        } catch .conflict {
            conflict = true
        } catch {
            self.error = error
        }
    }
}

/// One setting: its control, where its value comes from, and a reset to
/// the inherited value.
struct PlayerSettingRow: View {
    let setting: PlayerSetting
    @Binding var draft: PlayerSettingsDraft
    let canEdit: Bool
    let openStudio: () -> Void

    private var overridden: Bool { draft.isOverridden(setting.key) }

    /// The value shown: this target's draft value, else the inherited one.
    private var value: AnySendableValue? {
        draft.overrides[setting.key] ?? AnySendableValue(setting.inherited.value?.value)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if setting.isNativelyEditable {
                control.disabled(!canEdit || !setting.applies)
            } else {
                Button(action: openStudio) {
                    LabeledContent {
                        Image(systemName: "arrow.up.forward.app").foregroundStyle(.secondary)
                    } label: {
                        Text(verbatim: setting.title)
                    }
                }
                .accessibilityHint(Text("Edits this setting in Studio."))
            }
            source.font(.footnote).foregroundStyle(.secondary)
            if let description = setting.description {
                Text(verbatim: description).font(.footnote).foregroundStyle(.secondary)
            }
        }
        .swipeActions {
            if canEdit, overridden {
                Button("Reset") { draft.reset(setting.key) }
            }
        }
        .contextMenu {
            if canEdit, overridden {
                Button("Use Inherited Value", systemImage: "arrow.uturn.backward") { draft.reset(setting.key) }
            }
        }
        .accessibilityIdentifier("playerSetting.\(setting.key)")
    }

    @ViewBuilder private var source: some View {
        if !setting.applies {
            Text("This screen's Player doesn't use this setting.")
        } else if overridden {
            HStack {
                Text(timingText)
                if canEdit {
                    Button("Reset") { draft.reset(setting.key) }
                        .buttonStyle(.borderless)
                }
            }
        } else {
            switch setting.inherited.source {
            case "group":
                Text("From \(setting.inherited.sourceName ?? String(localized: "Display Group"))")
            case "organization": Text("Organization default")
            default: Text("Built-in default")
            }
        }
    }

    private var timingText: LocalizedStringResource {
        switch setting.timing {
        case "restart": "Set here. Applies after the Player restarts."
        case "future_only": "Set here. Applies to what plays next."
        case "next_sync": "Set here. Applies at the next sync."
        default: "Set here."
        }
    }

    @ViewBuilder private var control: some View {
        switch setting.control {
        case "toggle":
            Toggle(isOn: Binding(
                get: { value?.boolValue ?? false },
                set: { draft.set(setting.key, to: .bool($0)) }
            )) {
                Text(verbatim: setting.title)
            }
        case "choice":
            Picker(selection: Binding(
                get: { value?.stringValue ?? "" },
                set: { draft.set(setting.key, to: .string($0)) }
            )) {
                ForEach(setting.options ?? [], id: \.value) { option in
                    Text(verbatim: option.label).tag(option.value)
                }
            } label: {
                Text(verbatim: setting.title)
            }
        case "percent":
            VStack(alignment: .leading) {
                LabeledContent {
                    Text(value?.doubleValue ?? 0, format: .percent.precision(.fractionLength(0)))
                } label: {
                    Text(verbatim: setting.title)
                }
                Slider(value: Binding(
                    get: { value?.doubleValue ?? 0 },
                    set: { draft.set(setting.key, to: .number(($0 * 100).rounded() / 100)) }
                ), in: (setting.min ?? 0)...(setting.max ?? 1)) {
                    Text(verbatim: setting.title)
                }
            }
        case "number", "bytes", "decimal":
            NumberSettingField(setting: setting, value: value?.doubleValue) { number in
                if setting.control == "decimal" {
                    draft.set(setting.key, to: .number(number))
                } else {
                    draft.set(setting.key, to: .integer(Int64(number.rounded())))
                }
            }
        default:
            TextField(text: Binding(
                get: { value?.stringValue ?? "" },
                set: { draft.set(setting.key, to: .string($0)) }
            )) {
                Text(verbatim: setting.title)
            }
        }
    }
}

/// A number with its unit and bounds. A value outside the bounds is not
/// kept; the Server bounds it again.
struct NumberSettingField: View {
    let setting: PlayerSetting
    let value: Double?
    let commit: (Double) -> Void

    @State private var text = ""
    @FocusState private var focused: Bool

    private var outOfBounds: Bool {
        guard let number = Double(text) else { return !text.isEmpty }
        if let minimum = setting.min, number < minimum { return true }
        if let maximum = setting.max, number > maximum { return true }
        return false
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            LabeledContent {
                HStack(spacing: 4) {
                    TextField(text: $text) { Text(verbatim: setting.title) }
                        .keyboardType(setting.control == "decimal" ? .decimalPad : .numberPad)
                        .multilineTextAlignment(.trailing)
                        .focused($focused)
                        .frame(minWidth: 60, maxWidth: 120)
                        .onSubmit(apply)
                    if let unit = unitText { Text(unit).foregroundStyle(.secondary) }
                }
            } label: {
                Text(verbatim: setting.title)
            }
            if outOfBounds, let minimum = setting.min, let maximum = setting.max {
                Text("Enter \(minimum, format: .number) to \(maximum, format: .number).")
                    .font(.footnote).foregroundStyle(.orange)
            }
        }
        .onAppear { text = value.map { $0.formatted(.number.grouping(.never)) } ?? "" }
        .onChange(of: value) { _, new in
            if !focused { text = new.map { $0.formatted(.number.grouping(.never)) } ?? "" }
        }
        .onChange(of: focused) { _, isFocused in if !isFocused { apply() } }
    }

    private func apply() {
        guard let number = Double(text), !outOfBounds, number != value else { return }
        commit(number)
    }

    private var unitText: LocalizedStringResource? {
        switch setting.unit {
        case "bytes": "bytes"
        case "seconds": "s"
        case "minutes": "min"
        case "hours": "h"
        case "days": "days"
        default: nil
        }
    }
}
