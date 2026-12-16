import SwiftUI
import TilecastOperations

/// Plays the haptic that matches what the Server reports: a tap when the
/// action leaves, success only when the Player reports success.
struct OperationFeedback: ViewModifier {
    let phase: TrackedOperation.Phase?

    func body(content: Content) -> some View {
        content
            .sensoryFeedback(trigger: phase) { old, new in
                guard old != new, let new else { return nil }
                switch new {
                case .sending: return .start
                case .succeeded, .showNow(.playing), .showNow(.groupActive(blocked: 0)): return .success
                case .partial, .unconfirmed, .showNow(.blockedByTakeover), .showNow(.groupActive): return .warning
                case .failed, .refused: return .error
                default: return nil
                }
            }
    }
}

/// One tracked operation in a row: what, where, and where it stands.
struct OperationSummaryRow: View {
    let operation: TrackedOperation

    var body: some View {
        // One screen reports its own steps; a group rolls them up.
        let text: (label: LocalizedStringResource, symbol: String, tone: Tone) = {
            if operation.members.count == 1, case .inProgress = operation.phase {
                let member = CommandPhaseText(operation.members[0].phase)
                return (member.label, member.symbol, member.tone)
            }
            let whole = OperationPhaseText(operation.phase)
            return (whole.label, whole.symbol, whole.tone)
        }()
        VStack(alignment: .leading, spacing: 2) {
            Text(title).lineLimit(2)
            Text(operation.target.name).font(.footnote).foregroundStyle(.secondary).lineLimit(1)
            HStack(spacing: 4) {
                Image(systemName: text.symbol)
                    .symbolRenderingMode(.hierarchical)
                    .foregroundStyle(text.tone.color)
                    .symbolEffect(.pulse, isActive: !operation.phase.isFinal)
                Text(text.label)
            }
            .font(.footnote)
            if case .refused(let error) = operation.phase {
                Text(error.message).font(.footnote).foregroundStyle(.secondary)
            }
            if operation.members.count > 1 {
                let done = operation.members.filter { $0.phase == .succeeded }.count
                Text("\(done) of \(operation.members.count) screens done")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .contentTransition(.numericText(value: Double(done)))
            }
        }
        .accessibilityElement(children: .combine)
        .modifier(OperationFeedback(phase: operation.phase))
    }

    private var title: LocalizedStringResource {
        switch operation.kind {
        case .command(let type): ScreenActionStyle(type).label
        case .showNow(_, let name): "Show Now: \(name)"
        }
    }
}

/// A Show Now or Takeover on the screen or group. Only one that an
/// ordinary operator may end offers to end it; an emergency or life-safety
/// Takeover is shown but never ended here.
struct OverrideRow: View {
    let item: ScreenOverride
    let onChange: () async -> Void

    @Environment(WatchModel.self) private var model
    @State private var confirming = false
    @State private var error: OperationsError?
    @State private var working = false
    @State private var ended: Bool?

    private var protected: Bool { item._class == "emergency" || item._class == "life_safety" }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(item.contentName)
            ToneLabel(text: kindText, symbol: item.kind == "takeover" ? "exclamationmark.bubble.fill" : "play.rectangle.fill",
                      tone: item.kind == "takeover" ? .critical : .active)
                .font(.footnote)
            if let expires = item.expiresAt, expires > .now {
                HStack(spacing: 3) {
                    Text("Ends in")
                    Text(timerInterval: Date.now...expires, countsDown: true)
                        .monospacedDigit()
                }
                .font(.footnote)
                .foregroundStyle(.secondary)
            } else if item.expiresAt == nil {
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
            if item.endable, !protected {
                Button(role: .destructive) { confirming = true } label: {
                    if working { ProgressView() } else { Text("End") }
                }
                .disabled(working || !model.canReach)
            }
        }
        .sensoryFeedback(trigger: ended) { _, new in new.map { $0 ? .success : .error } }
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
            ended = true
        } catch {
            self.error = error
            ended = false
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
            ToneLabel(verbatim: incident.title, symbol: severity.symbol, tone: severity.tone)
                .lineLimit(3)
            HStack(spacing: 4) {
                Text(severity.label)
                Text(incident.openedAt, format: .relative(presentation: .named))
            }
            .font(.footnote)
            .foregroundStyle(.secondary)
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
                .disabled(working || !model.canReach)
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
        } catch {
            self.error = error
        }
        await onChange()
    }
}

struct CommandHistoryRow: View {
    let command: ScreenCommand

    var body: some View {
        let text = CommandPhaseText(CommandPhase(state: command.state, resultCode: command.resultCode))
        VStack(alignment: .leading) {
            Text(ScreenActionStyle(command._type).label)
            HStack(spacing: 4) {
                Image(systemName: text.symbol).foregroundStyle(text.tone.color)
                Text(text.label)
                Text(command.createdAt, format: .relative(presentation: .named))
            }
            .font(.footnote)
            .foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .combine)
    }
}
