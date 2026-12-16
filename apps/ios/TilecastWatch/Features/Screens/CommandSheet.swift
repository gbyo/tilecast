import SwiftUI
import TilecastOperations
import WatchKit

/// Text for each command phase. Success is shown only when the Player
/// reports it.
struct CommandPhaseText {
    let label: LocalizedStringResource
    let symbol: String

    init(_ phase: CommandPhase) {
        switch phase {
        case .sending: (label, symbol) = ("Sending", "arrow.up.circle")
        case .queued: (label, symbol) = ("Waiting for the Player", "clock")
        case .delivered: (label, symbol) = ("The Player received it", "tray.and.arrow.down")
        case .running: (label, symbol) = ("Running", "gearshape")
        case .succeeded: (label, symbol) = ("Done", "checkmark.circle.fill")
        case .failed: (label, symbol) = ("Failed", "xmark.octagon.fill")
        case .expired: (label, symbol) = ("Expired before it ran", "clock.badge.xmark")
        case .cancelled: (label, symbol) = ("Cancelled", "minus.circle")
        case .unconfirmed: (label, symbol) = ("Not confirmed yet", "questionmark.circle")
        }
    }
}

/// Sends one Player command and follows it to the Player's result. A
/// command that interrupts the screen asks first. Nothing is sent without a
/// connection.
struct CommandSheet: View {
    let screenID: String
    let screenName: String
    let action: ScreenAction
    let onFinished: () async -> Void

    @Environment(WatchModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var phase: CommandPhase?
    @State private var error: OperationsError?

    var body: some View {
        let style = ScreenActionStyle(action.id)
        ScrollView {
            VStack(spacing: 10) {
                Image(systemName: style.symbol)
                    .font(.title2)
                    .foregroundStyle(.tint)
                    .accessibilityHidden(true)
                Text(style.label).font(.headline)
                Text(screenName)
                    .font(.footnote)
                    .foregroundStyle(.secondary)

                if let phase {
                    let text = CommandPhaseText(phase)
                    Label { Text(text.label) } icon: { Image(systemName: text.symbol) }
                        .foregroundStyle(color(phase))
                        .accessibilityAddTraits(.updatesFrequently)
                    if case .failed(let code?) = phase {
                        Text(code).font(.footnote).foregroundStyle(.secondary)
                    }
                    if phase.isFinal || phase == .unconfirmed {
                        Button("Done") { dismiss() }
                    }
                } else if let error {
                    Text(error.message)
                        .font(.footnote)
                        .foregroundStyle(.orange)
                        .multilineTextAlignment(.center)
                    Button("Close") { dismiss() }
                } else {
                    if style.disruptive {
                        Text("This interrupts what the screen shows.")
                            .font(.footnote)
                            .multilineTextAlignment(.center)
                    }
                    Button(role: style.disruptive ? .destructive : nil) {
                        Task { await send() }
                    } label: {
                        Text(style.disruptive ? "Confirm" : "Send")
                    }
                    .disabled(model.service == nil)
                    if model.service == nil {
                        Text(OperationsError.relayUnreachable.message)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }
            }
        }
    }

    private func color(_ phase: CommandPhase) -> Color {
        switch phase {
        case .succeeded: .green
        case .failed, .expired: .red
        case .cancelled, .unconfirmed: .orange
        default: .primary
        }
    }

    private func send() async {
        guard let service = model.service else {
            error = .relayUnreachable
            return
        }
        phase = .sending
        let queued: QueuedCommand
        do {
            queued = try await service.sendCommand(screenID: screenID, commandType: action.commandType, idempotencyKey: UUID().uuidString.lowercased())
        } catch {
            phase = nil
            self.error = error
            WKInterfaceDevice.current().play(.failure)
            return
        }
        WKInterfaceDevice.current().play(.click)
        for await next in CommandProgress(service: service, screenID: screenID, queued: queued).phases() {
            phase = next
        }
        switch phase {
        case .succeeded: WKInterfaceDevice.current().play(.success)
        case .failed, .expired: WKInterfaceDevice.current().play(.failure)
        default: break
        }
        await onFinished()
    }
}

/// A temporary presentation or Takeover on the screen. Only one that an
/// ordinary operator may end offers to end it; an emergency or life-safety
/// Takeover is shown but never ended here.
struct OverrideRow: View {
    let item: ScreenOverride
    let onChange: () async -> Void

    @Environment(WatchModel.self) private var model
    @State private var confirming = false
    @State private var error: OperationsError?
    @State private var working = false

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(item.contentName)
            Text(kindText)
                .font(.footnote)
                .foregroundStyle(item._class == "emergency" || item._class == "life_safety" ? AnyShapeStyle(.red) : AnyShapeStyle(.secondary))
            if let expires = item.expiresAt {
                Text("Ends \(Text(expires, format: .relative(presentation: .named)))")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            } else {
                Text("Until it is ended").font(.footnote).foregroundStyle(.secondary)
            }
            if !item.shown {
                Text("Not showing now: something with higher priority plays.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            if let error {
                Text(error.message).font(.footnote).foregroundStyle(.orange)
            }
            if item.endable {
                Button(role: .destructive) { confirming = true } label: {
                    if working { ProgressView() } else { Text("End") }
                }
                .disabled(working || model.service == nil)
            }
        }
        .confirmationDialog(Text("End \(item.contentName)?"), isPresented: $confirming) {
            Button("End", role: .destructive) { Task { await end() } }
        } message: {
            Text("The screen goes back to what its schedule or default content says.")
        }
    }

    private var kindText: LocalizedStringResource {
        switch (item.kind, item._class) {
        case ("takeover", "life_safety"): "Life-safety Takeover"
        case ("takeover", "emergency"): "Emergency Takeover"
        case ("takeover", _): "Takeover"
        default: "Show Now"
        }
    }

    private func end() async {
        guard let service = model.service else { return }
        working = true
        defer { working = false }
        do {
            if item.kind == "takeover" {
                try await service.endTakeover(id: item.id)
            } else {
                try await service.endQuickPresent(id: item.id)
            }
            error = nil
            WKInterfaceDevice.current().play(.success)
        } catch {
            self.error = error
            WKInterfaceDevice.current().play(.failure)
        }
        await onChange()
    }
}

struct IncidentRow: View {
    let incident: OperationsIncident
    let canAcknowledge: Bool
    let onChange: () async -> Void

    @Environment(WatchModel.self) private var model
    @State private var error: OperationsError?
    @State private var working = false

    var body: some View {
        let severity = SeverityStyle(incident.severity)
        VStack(alignment: .leading, spacing: 2) {
            Text(incident.title).lineLimit(3)
            HStack(spacing: 4) {
                Text(severity.label).foregroundStyle(severity.color)
                Text(incident.openedAt, format: .relative(presentation: .named)).foregroundStyle(.secondary)
            }
            .font(.footnote)
            if incident.acknowledgedAt != nil {
                Label("Acknowledged", systemImage: "checkmark")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            } else if canAcknowledge, incident.status == "open" {
                Button {
                    Task { await acknowledge() }
                } label: {
                    if working { ProgressView() } else { Text("Acknowledge") }
                }
                .disabled(working || model.service == nil)
            }
            if let error {
                Text(error.message).font(.footnote).foregroundStyle(.orange)
            }
        }
        .accessibilityElement(children: .contain)
    }

    private func acknowledge() async {
        guard let service = model.service else { return }
        working = true
        defer { working = false }
        do {
            try await service.acknowledgeIncident(id: incident.id)
            error = nil
            WKInterfaceDevice.current().play(.success)
        } catch {
            self.error = error
        }
        await onChange()
    }
}
