import SwiftUI
import TilecastOperations

/// The servers that Tilecast on iPhone shared, and how this Watch reaches
/// the selected one.
struct ServersView: View {
    @Environment(WatchModel.self) private var model
    @State private var working = false
    @State private var error: OperationsError?

    var body: some View {
        List {
            Section("Servers") {
                ForEach(model.servers) { server in
                    Button {
                        model.select(server.id)
                    } label: {
                        HStack {
                            VStack(alignment: .leading) {
                                Text(server.name)
                                if !server.signedIn {
                                    Text("Signed out on iPhone").font(.footnote).foregroundStyle(.secondary)
                                }
                            }
                            Spacer()
                            if server.id == model.selectedServerID {
                                Image(systemName: "checkmark").foregroundStyle(.tint)
                            }
                        }
                    }
                    .accessibilityAddTraits(server.id == model.selectedServerID ? .isSelected : [])
                }
            }

            if let server = model.selectedServer, server.signedIn {
                Section {
                    accessLabel
                    if model.independentServers.contains(server.id) {
                        Button("Disconnect This Watch", role: .destructive) {
                            Task {
                                working = true
                                await model.disconnectIndependent()
                                working = false
                            }
                        }
                        .disabled(working)
                    } else {
                        Button {
                            Task { await connect() }
                        } label: {
                            if working { ProgressView() } else { Text("Connect Directly") }
                        }
                        .disabled(working || !model.phoneReachable)
                        if !model.phoneReachable {
                            Text("Connecting directly needs your iPhone nearby once.")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                    }
                } header: {
                    Text("This Watch")
                } footer: {
                    Text("A direct connection uses its own sign-in, so the Watch works away from your iPhone. You can revoke it in Studio under My Account > Sign-in security.")
                }
                if let error {
                    Text(error.message).font(.footnote).foregroundStyle(.orange)
                }
            }
        }
        .navigationTitle("Servers")
    }

    /// How the last request reached the Server, not whether a credential
    /// exists.
    @ViewBuilder
    private var accessLabel: some View {
        switch model.access {
        case .independent:
            ToneLabel(text: "Connected directly", symbol: "applewatch.radiowaves.left.and.right", tone: .healthy)
        case .iPhone:
            ToneLabel(text: model.independentServers.contains(model.selectedServerID ?? UUID())
                      ? "Through your iPhone; the direct connection didn't answer" : "Through your iPhone",
                      symbol: "iphone", tone: .healthy)
        case .unavailable:
            ToneLabel(text: "Can't reach the Server", symbol: "wifi.exclamationmark", tone: .critical)
        case .unknown:
            ToneLabel(text: "Not checked yet", symbol: "questionmark.circle", tone: .neutral)
        }
    }

    private func connect() async {
        working = true
        defer { working = false }
        do {
            try await model.connectIndependently()
            error = nil
            await model.refresh(force: true)
        } catch {
            self.error = error
        }
    }
}
