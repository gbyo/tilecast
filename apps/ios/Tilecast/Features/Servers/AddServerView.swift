import SwiftUI
import TilecastCore

/// Adds a server: address entry, identity check, confirmation.
struct AddServerView: View {
    @Environment(StudioHost.self) private var host
    @Environment(\.dismiss) private var dismiss
    @State private var setup: ServerSetup
    @State private var added = false
    @State private var nearby = NearbyBrowser()
    @State private var discovering = false
    @State private var searchDelayElapsed = false
    @State private var scanning = false
    @State private var scannerUnavailable = false
    @Environment(\.scenePhase) private var phase
    @FocusState private var addressFocused: Bool

    init(directory: ServerDirectory) {
        _setup = State(initialValue: ServerSetup(directory: directory, identityClient: InstallationIdentityClient()))
    }

    var body: some View {
        NavigationStack {
            form(setup)
                .navigationTitle("Add Server")
                .navigationBarTitleDisplayMode(.inline)
        }
        .sensoryFeedback(.success, trigger: added)
        .interactiveDismissDisabled(setup.step == .checking)
        .onDisappear { setup.edit() }
    }

    @ViewBuilder private func form(_ setup: ServerSetup) -> some View {
        @Bindable var setup = setup
        Form {
            switch setup.step {
            case .enterAddress, .checking:
                Section {
                    TextField("Server address", text: $setup.addressText, prompt: Text(verbatim: "signage.example.org"))
                        .keyboardType(.URL)
                        .textContentType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.continue)
                        .focused($addressFocused)
                        .disabled(setup.step == .checking)
                        .onSubmit { Task { await setup.check() } }
                        .accessibilityIdentifier("addServer.address")
                } footer: {
                    Text("Enter the address you use for Tilecast Studio. Plain HTTP works only for local network addresses.")
                        .font(.geist(.footnote))
                }
                if let problem = setup.problem {
                    Section {
                        Label(problem.message, systemImage: "exclamationmark.circle")
                            .foregroundStyle(.red)
                            .accessibilityIdentifier("addServer.problem")
                    }
                }
                if setup.step == .enterAddress {
                    Section {
                        Button {
                            addressFocused = false
                            scanning = true
                            scannerUnavailable = false
                            Task {
                                let result = await SystemQRScanner.scan()
                                scanning = false
                                switch result {
                                case .scanned(let text): await setup.checkCode(text)
                                case .unavailable: scannerUnavailable = true
                                case .cancelled: break
                                }
                            }
                        } label: {
                            Label("Scan QR Code", systemImage: "qrcode.viewfinder")
                        }
                        .disabled(scanning)
                        if scannerUnavailable {
                            Label("Camera unavailable. Enter the server address.", systemImage: "camera.fill")
                        }
                    }
                    nearbySection
                }
            case .confirm(let address, let identity):
                Section {
                    LabeledContent("Organization", value: identity.organizationName)
                    LabeledContent("Address", value: address.displayString)
                } header: {
                    Text("Server")
                        .font(.geist(.footnote))
                }
                Section {
                    TextField("Name", text: $setup.displayName)
                        .textInputAutocapitalization(.words)
                } header: {
                    Text("Name")
                        .font(.geist(.footnote))
                } footer: {
                    Text("Shown in the server switcher on this device.")
                        .font(.geist(.footnote))
                }
                if address.isLocalCleartext {
                    Section {
                        Label("This connection isn’t encrypted. Use it only on a network you trust.", systemImage: "lock.open")
                            .foregroundStyle(.orange)
                    }
                }
            }
        }
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                if case .confirm = setup.step {
                    Button("Back") { setup.edit() }
                } else {
                    Button("Cancel", role: .cancel) { dismiss() }
                }
            }
            ToolbarItem(placement: .confirmationAction) {
                switch setup.step {
                case .enterAddress:
                    Button("Continue") { Task { await setup.check() } }
                        .disabled(!setup.canCheck)
                case .checking:
                    ProgressView()
                case .confirm:
                    Button("Add") { add(setup) }
                        .accessibilityIdentifier("addServer.add")
                }
            }
        }
        .scrollDismissesKeyboard(.interactively)
    }

    private var nearbySection: some View {
        Section {
            if !discovering {
                Button {
                    addressFocused = false
                    discovering = true
                } label: {
                    Label("Find Nearby Servers", systemImage: "antenna.radiowaves.left.and.right")
                }
            } else if phase == .active && !scanning {
                Group {
                    switch nearby.status {
                    case .searching:
                        ForEach(nearby.servers) { server in
                            Button {
                                Task { await setup.check(server.address, installationID: server.id) }
                            } label: {
                                Label(server.address.description, systemImage: "server.rack")
                            }
                        }
                        if nearby.servers.isEmpty {
                            if searchDelayElapsed {
                                Label("No servers found yet", systemImage: "magnifyingglass")
                            } else {
                                HStack {
                                    ProgressView()
                                    Text("Looking for servers…")
                                }
                                .task {
                                    try? await Task.sleep(for: .seconds(6))
                                    if !Task.isCancelled { searchDelayElapsed = true }
                                }
                            }
                        }
                    case .denied:
                        Label("Allow Local Network access for Tilecast in Settings.", systemImage: "lock.fill")
                    case .unavailable:
                        Label("Discovery unavailable", systemImage: "wifi.slash")
                    }
                }
                Button("Stop Searching") { discovering = false }
            }
        } footer: {
            if discovering && nearby.servers.isEmpty {
                Text("If your server doesn’t appear, enter its address or scan its QR code.")
            }
        }
        .task(id: discovering && phase == .active && !scanning) {
            if discovering && phase == .active && !scanning {
                searchDelayElapsed = false
                await nearby.browse()
            }
        }
    }

    private func add(_ setup: ServerSetup) {
        guard let profile = setup.add() else { return }
        added = true
        dismiss()
        Task { await host.activate(profile.id) }
    }
}

extension ServerSetup.Problem {
    var message: String {
        switch self {
        case .address(let error):
            error.message
        case .identityMismatch:
            String(localized: "This address belongs to a different installation. Check the server address.")
        case .invalidCode:
            String(localized: "Scan the Add to Tilecast code from Studio’s Network settings.")
        case .identity(let error, let address):
            error.title + ". " + error.message(for: address)
        case .alreadyAdded(let existing):
            String(localized: "This Tilecast server is already added as “\(existing.displayName)”.")
        }
    }
}
