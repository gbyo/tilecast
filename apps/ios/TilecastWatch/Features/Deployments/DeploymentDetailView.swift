import SwiftUI
import TilecastOperations

/// One Player update deployment: its version, its counts, and each
/// screen's state, failures first. The Watch reads it while it is open;
/// it is not updated in the background.
struct DeploymentDetailView: View {
    let deploymentID: String

    @Environment(WatchModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase
    @State private var deployment: Received<DeploymentProgress>?
    @State private var error: OperationsError?

    var body: some View {
        List {
            if let deployment = deployment?.value {
                Section {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(deployment.name).font(.headline)
                        Text("Version \(deployment.versionName)").font(.footnote).foregroundStyle(.secondary)
                        ToneLabel(text: statusText(deployment), symbol: deployment.terminal ? "flag.checkered" : "arrow.down.circle",
                                  tone: deployment.failed > 0 ? .degraded : deployment.terminal ? .healthy : .active)
                            .font(.footnote)
                    }
                    ProgressView(value: Double(deployment.completed), total: Double(max(deployment.targets, 1))) {
                        Text("\(deployment.completed) of \(deployment.targets) updated")
                    }
                    .tint(deployment.failed > 0 ? Tone.degraded.color : Tone.active.color)
                    counts(deployment)
                    if let error { ErrorRow(error: error) }
                    if let at = self.deployment?.at { AgeLabel(date: at) }
                }
                if let screens = deployment.screens, !screens.isEmpty {
                    Section("Screens") {
                        ForEach(screens, id: \.screenId) { screen in
                            NavigationLink(value: WatchRoute.screen(screen.screenId)) {
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(screen.name).lineLimit(2)
                                    let style = targetStyle(screen.state)
                                    ToneLabel(text: style.label, symbol: style.symbol, tone: style.tone).font(.footnote)
                                    if let failure = screen.safeError, !failure.isEmpty {
                                        Text(failure).font(.footnote).foregroundStyle(.secondary).lineLimit(3)
                                    }
                                }
                                .accessibilityElement(children: .combine)
                            }
                        }
                    }
                }
            } else if let error {
                ErrorRow(error: error) { await reload() }
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .navigationTitle("Player Update")
        .task(id: scenePhase == .active) {
            guard scenePhase == .active else { return }
            while !Task.isCancelled {
                await reload()
                if deployment?.value.terminal == true { return }
                try? await Task.sleep(for: .seconds(15))
            }
        }
        .studioHandoff(.deployment, path: deployment?.value.studioPath, title: deployment?.value.name ?? "")
    }

    private func counts(_ deployment: DeploymentProgress) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            if deployment.inProgress > 0 { Text("\(deployment.inProgress) in progress") }
            if deployment.failed > 0 { ToneLabel(text: "\(deployment.failed) failed", symbol: "xmark.octagon.fill", tone: .critical) }
            if deployment.blocked > 0 { ToneLabel(text: "\(deployment.blocked) blocked", symbol: "hand.raised.fill", tone: .degraded) }
            if deployment.cancelled > 0 { Text("\(deployment.cancelled) cancelled") }
        }
        .font(.footnote)
    }

    private func statusText(_ deployment: DeploymentProgress) -> LocalizedStringResource {
        switch deployment.status {
        case "completed": "Finished"
        case "cancelled": "Cancelled"
        case "paused": "Paused"
        default: "Updating"
        }
    }

    private func targetStyle(_ state: String) -> (label: LocalizedStringResource, symbol: String, tone: Tone) {
        switch state {
        case "succeeded": ("Updated", "checkmark.circle.fill", .healthy)
        case "already_current": ("Already current", "checkmark.circle", .healthy)
        case "failed": ("Failed", "xmark.octagon.fill", .critical)
        case "incompatible": ("Incompatible", "nosign", .degraded)
        case "waiting_for_permission", "waiting_for_user": ("Waiting for someone at the screen", "hand.raised.fill", .degraded)
        case "cancelled": ("Cancelled", "minus.circle", .neutral)
        case "pending": ("Waiting", "clock", .neutral)
        case "downloading": ("Downloading", "arrow.down.circle", .active)
        case "installing": ("Installing", "gearshape", .active)
        default: ("Updating", "arrow.down.circle", .active)
        }
    }

    private func reload() async {
        guard let service = model.service else {
            error = .relayUnreachable
            return
        }
        let scope = model.scope
        do {
            let value = try await service.deployment(id: deploymentID)
            guard scope == model.scope, !Task.isCancelled else { return }
            deployment = Received(value: value, at: .now)
            error = nil
        } catch {
            guard scope == model.scope, !Task.isCancelled else { return }
            if error == .unauthenticated || error == .forbidden || error == .notFound { deployment = nil }
            self.error = error
        }
    }
}
