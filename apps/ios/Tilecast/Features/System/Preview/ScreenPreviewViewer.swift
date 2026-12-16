import SwiftUI
import TilecastCore
import TilecastOperations

/// Which screen's preview viewer is open, if any.
@MainActor
@Observable
final class ScreenPreviewRoute {
    struct Request: Identifiable, Equatable {
        let screenID: String
        let title: String
        let serverID: UUID
        let installationID: UUID
        var id: String { "\(serverID)/\(screenID)" }
    }

    var request: Request?
    /// A Studio presentation to open once the viewer has closed, because
    /// one sheet cannot present over another from the root.
    var presentationAfterDismiss: (path: String, title: String, serverID: UUID, installationID: UUID)?
}

extension StudioHost {
    /// The screen the main page shows, when the app can show its preview
    /// natively: Studio named a screen and the app holds a native
    /// credential for this server.
    func isPreviewAuthorized(_ request: ScreenPreviewRoute.Request) -> Bool {
        guard let profile = directory.activeServer, profile.id == request.serverID,
              profile.installationID == request.installationID, page?.signInRequired == false else { return false }
        return hasNativeCredential(forServer: request.serverID)
    }

    var screenPreviewRequest: ScreenPreviewRoute.Request? {
        guard findSurface == .main, let resource = resourceContext?.resource, resource.type == "screen",
              let profile = directory.activeServer, hasNativeCredential(forServer: profile.id) else { return nil }
        return .init(screenID: resource.id, title: resource.title, serverID: profile.id, installationID: profile.installationID)
    }
}

/// Opens the native preview viewer for the screen on the page.
struct ScreenPreviewButton: View {
    @Environment(StudioHost.self) private var host
    @Environment(ScreenPreviewRoute.self) private var route

    var body: some View {
        if let request = host.screenPreviewRequest {
            Button("Screenshot", systemImage: "photo") { route.request = request }
                .accessibilityIdentifier("native.screenPreview")
        }
    }
}

struct ScreenPreviewSheet: ViewModifier {
    @Environment(StudioHost.self) private var host
    @Environment(ScreenPreviewRoute.self) private var route

    func body(content: Content) -> some View {
        @Bindable var route = route
        content
            .sheet(item: $route.request, onDismiss: openPendingPresentation) { request in
                ScreenPreviewViewer(request: request)
                    .environment(host)
            }
            // Sign-out, revocation and installation replacement all end the viewer.
            .onChange(of: route.request.map { host.isPreviewAuthorized($0) } ?? true) { _, authorized in
                if !authorized {
                    route.presentationAfterDismiss = nil
                    route.request = nil
                }
            }
    }

    private func openPendingPresentation() {
        guard let pending = route.presentationAfterDismiss else { return }
        route.presentationAfterDismiss = nil
        Task { await host.openPresentation(path: pending.path, title: pending.title, serverID: pending.serverID, installationID: pending.installationID) }
    }
}

/// The latest still image of a screen: who it is, when the image was
/// captured, zoom and pan, a refresh, Live Text, Markup, and an explicit
/// share. It reads the Server through the shared operations service with
/// the app's native credential, which never reaches Studio's page.
struct ScreenPreviewViewer: View {
    let request: ScreenPreviewRoute.Request
    @Environment(StudioHost.self) private var host
    @Environment(ScreenPreviewRoute.self) private var route
    @Environment(\.dismiss) private var dismiss
    @State private var session: ScreenPreviewSession?
    @State private var unavailable = false
    @State private var image: UIImage?
    @State private var liveText = false
    @State private var foundText: Bool?
    @State private var stagingFailed = false

    var body: some View {
        NavigationStack {
            content
                .navigationTitle(session?.name ?? request.title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { toolbar }
        }
        .task(id: request.id) { await run() }
        .onChange(of: session?.imageRevision) { _, _ in decodeImage() }
        .onChange(of: host.isPreviewAuthorized(request), initial: true) { _, authorized in
            if !authorized {
                session?.close()
                image = nil
                liveText = false
                dismiss()
            }
        }
        .onDisappear {
            session?.close()
            image = nil
        }
        .alert("The screenshot couldn't be prepared.", isPresented: $stagingFailed) {
            Button("OK", role: .cancel) {}
        }
    }

    @ViewBuilder
    private var content: some View {
        if unavailable {
            ContentUnavailableView(
                "Screenshots Unavailable",
                systemImage: "photo.badge.exclamationmark",
                description: Text("Sign in to this server again to see screenshots.")
            )
        } else if let session {
            VStack(spacing: 0) {
                imageArea(session)
                details(session)
            }
        } else {
            ProgressView()
        }
    }

    @ViewBuilder
    private func imageArea(_ session: ScreenPreviewSession) -> some View {
        if let image, !session.isProtected, session.imageData != nil, host.isPreviewAuthorized(request) {
            PreviewImageView(
                image: image,
                revision: session.imageRevision,
                liveText: liveText,
                accessibilityLabel: String(localized: "Screenshot of \(session.name ?? request.title)")
            ) { foundText = $0 }
            .background(Color.black)
            .accessibilityHint(Text("Double-tap to zoom."))
        } else if session.isProtected {
            ContentUnavailableView(
                "Protected Content",
                systemImage: "eye.slash",
                description: Text("The screen shows protected content, so no screenshot is shown.")
            )
        } else if session.loadError != nil {
            ContentUnavailableView(
                "Screenshot Unavailable",
                systemImage: "wifi.exclamationmark",
                description: Text("The server couldn't be reached.")
            )
        } else if session.metadata?.imageAvailable == false {
            ContentUnavailableView(
                "No Screenshot Yet",
                systemImage: "photo",
                description: Text("Waiting for the screen to send a screenshot.")
            )
        } else {
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private func details(_ session: ScreenPreviewSession) -> some View {
        TimelineView(.periodic(from: .now, by: 5)) { context in
            VStack(alignment: .leading, spacing: 4) {
                if let capturedAt = session.capturedAt {
                    HStack(spacing: 6) {
                        Text("Captured \(capturedAt, format: .relative(presentation: .named))")
                        if session.isStale(at: context.date) {
                            Label("Out of date", systemImage: "clock.badge.exclamationmark")
                                .labelStyle(.titleAndIcon)
                                .foregroundStyle(.orange)
                        }
                    }
                }
                if liveText, foundText == false {
                    Text("No text found in this screenshot.")
                        .foregroundStyle(.secondary)
                }
                if session.refreshError != nil {
                    Text("The screen couldn't take a new screenshot.")
                        .foregroundStyle(.red)
                }
            }
            .font(.footnote)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding()
        }
    }

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .cancellationAction) {
            Button("Done") { dismiss() }
        }
        ToolbarItemGroup(placement: .primaryAction) {
            // Watch Live is Studio's own viewer, at the path the Server gave.
            if let live = session?.presentation(ResourcePresentation.watchLive) {
                Button("Watch Live", systemImage: "dot.radiowaves.left.and.right") {
                    route.presentationAfterDismiss = (live.path, session?.name ?? request.title, request.serverID, request.installationID)
                    dismiss()
                }
                .disabled(!live.available)
                .accessibilityHint(live.reason.map { Text(reasonText($0)) } ?? Text(verbatim: ""))
                .accessibilityIdentifier("preview.watchLive")
            }
            if let session {
                Button("Refresh", systemImage: "arrow.clockwise") {
                    Task { await session.refresh() }
                }
                .disabled(session.isRefreshing || session.isProtected)
            }
            if PreviewImageView.isLiveTextSupported, image != nil {
                Toggle(isOn: $liveText) {
                    Label("Live Text", systemImage: "text.viewfinder")
                }
                .onChange(of: liveText) { _, _ in foundText = nil }
            }
            Menu("More", systemImage: "ellipsis.circle") {
                Button("Markup", systemImage: "pencil.tip.crop.circle") { stage(markUp: true) }
                Button("Share…", systemImage: "square.and.arrow.up") { stage(markUp: false) }
            }
            .disabled(image == nil || session?.imageData == nil || session?.isProtected == true || !host.isPreviewAuthorized(request))
        }
    }

    private func run() async {
        guard let auth = await host.nativeSession(forServer: request.serverID, installationID: request.installationID) else {
            unavailable = true
            return
        }
        let session = ScreenPreviewSession(screenID: request.screenID, service: DirectOperationsService(session: auth))
        guard !Task.isCancelled, host.isPreviewAuthorized(request) else { return }
        self.session = session
        await session.run()
    }

    private func decodeImage() {
        guard let data = session?.imageData else {
            image = nil
            liveText = false
            return
        }
        image = UIImage(data: data)
        foundText = nil
    }

    /// Copies the image the viewer shows into staging, so Quick Look and
    /// the share sheet work on a file the person chose to keep.
    private func stage(markUp: Bool) {
        guard host.isPreviewAuthorized(request), let session, !session.isProtected,
              let data = session.imageData else { return }
        let captured = (session.capturedAt ?? .now).formatted(.iso8601.year().month().day().dateTimeSeparator(.space).time(includingFractionalSeconds: false))
            .replacingOccurrences(of: ":", with: ".")
        let name = "Screenshot - \(session.name ?? request.title) \(captured).jpg"
            .replacingOccurrences(of: "/", with: "-")
            .replacingOccurrences(of: "\\", with: "-")
        // Keep the original filename validation; unusual or long names
        // fall back to a bounded, unambiguous name.
        guard let file = host.fileExports.stage(data, filename: name)
            ?? host.fileExports.stage(data, filename: "Screenshot \(captured).jpg") else {
            stagingFailed = true
            return
        }
        let shown = markUp ? StagedFilePresenter.markUp(file) : StagedFilePresenter.present(file)
        if !shown { stagingFailed = true }
    }
}
