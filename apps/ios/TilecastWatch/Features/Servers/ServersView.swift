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
                    switch model.access {
                    case .independent:
                        Label("Connected directly", systemImage: "applewatch.radiowaves.left.and.right")
                        Button("Disconnect This Watch", role: .destructive) {
                            Task {
                                working = true
                                await model.disconnectIndependent()
                                working = false
                            }
                        }
                        .disabled(working)
                    case .iPhone, .unavailable:
                        Label(model.access == .iPhone ? "Through your iPhone" : "Not connected",
                              systemImage: model.access == .iPhone ? "iphone" : "wifi.slash")
                        Button {
                            Task { await connect() }
                        } label: {
                            if working { ProgressView() } else { Text("Connect Directly") }
                        }
                        .disabled(working || !model.phoneReachable)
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

    private func connect() async {
        working = true
        defer { working = false }
        do {
            try await model.connectIndependently()
            error = nil
            await model.refresh()
        } catch {
            self.error = error
        }
    }
}
