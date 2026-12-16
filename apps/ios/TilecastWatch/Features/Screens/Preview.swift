import SwiftUI
import TilecastOperations

/// The latest still image of a screen. Images are kept in memory only and
/// replaced when a newer capture arrives; none is written to disk. A
/// screenshot is a still image with its capture time, never a live view.
@MainActor
@Observable
final class PreviewState {
    private(set) var image: UIImage?
    private(set) var capturedAt: Date?
    /// The width the current image was requested at.
    private(set) var loadedWidth = 0
    private(set) var loading = false
    private(set) var loadError: OperationsError?
    private(set) var requestingCapture = false
    private(set) var captureError: OperationsError?
    /// The Player's reason for the last failed capture.
    private(set) var failureStatus: String?

    /// Twice the widest Watch screen in points, for the card.
    static let cardWidth = 420
    /// The Server's largest preview, for the viewer.
    static let fullWidth = 960

    @ObservationIgnored private var captureTask: Task<Void, Never>?
    @ObservationIgnored private var generation = 0

    func clear() {
        generation += 1
        image = nil
        capturedAt = nil
        loadedWidth = 0
        loading = false
        cancelCapture()
    }

    /// The image's aspect ratio, from the image or the Server's metadata.
    func aspectRatio(_ metadata: ScreenPreview?) -> CGFloat {
        if let image, image.size.height > 0 { return image.size.width / image.size.height }
        if let width = metadata?.width, let height = metadata?.height, width > 0, height > 0 { return CGFloat(width) / CGFloat(height) }
        return 16 / 9
    }

    func update(from metadata: ScreenPreview?, screenID: String, width: Int = PreviewState.cardWidth, service: any OperationsService) async {
        failureStatus = metadata?.failureStatus
        guard let metadata, metadata.imageAvailable, metadata.protected != true else {
            clear()
            return
        }
        guard image == nil || metadata.capturedAt != capturedAt || width > loadedWidth else { return }
        let attempt = generation
        loading = true
        defer { if attempt == generation { loading = false } }
        do {
            let result = try await service.previewImage(screenID: screenID, maxWidth: width)
            guard !Task.isCancelled, attempt == generation else { return }
            guard let decoded = UIImage(data: result.data) else {
                loadError = .unexpectedResponse
                return
            }
            image = decoded
            capturedAt = metadata.capturedAt ?? result.capturedAt
            loadedWidth = width
            loadError = nil
        } catch {
            guard !Task.isCancelled, attempt == generation else { return }
            if error == .unauthenticated || error == .forbidden || error == .notFound { clear() }
            loadError = error
        }
    }

    /// Asks the Player for a new still image, then reads the projection
    /// until a newer image arrives, the Player reports a failure, or about
    /// twenty seconds pass. Cancelling stops the reads at once.
    func capture(screenID: String, service: any OperationsService, reload: @escaping () async -> ScreenPreview?) {
        captureTask?.cancel()
        captureTask = Task {
            requestingCapture = true
            captureError = nil
            defer { requestingCapture = false }
            let previous = capturedAt
            do {
                try await service.renewPreview(screenID: screenID, forceCapture: true)
            } catch {
                guard !Task.isCancelled else { return }
                captureError = OperationsError(thrown: error)
                return
            }
            for _ in 0..<7 {
                try? await Task.sleep(for: .seconds(3))
                guard !Task.isCancelled else { return }
                let metadata = await reload()
                guard !Task.isCancelled else { return }
                if capturedAt != previous { return }
                if let failure = metadata?.failureStatus, metadata?.capturedAt == previous {
                    failureStatus = failure
                    return
                }
            }
        }
    }

    func cancelCapture() {
        captureTask?.cancel()
        captureTask = nil
        requestingCapture = false
    }
}

/// What the Server says about a screenshot that is not shown.
func previewFailureText(_ metadata: ScreenPreview?, failure: String?) -> LocalizedStringResource? {
    if metadata?.protected == true || failure?.hasPrefix("sensitive_") == true { return "The screen shows protected content, so no screenshot is shown." }
    switch failure {
    case "capture_not_authorized": return "Screenshots are turned off on this Player."
    case "capture_unsupported", "renderer_capture_unavailable": return "This Player can't take screenshots."
    case "capture_unavailable", "capture_error": return "The Player couldn't take a screenshot."
    default: break
    }
    switch metadata?.status {
    case "capture_error": return "The Player couldn't take a screenshot."
    case "loading": return "Waiting for the first screenshot."
    default: return nil
    }
}

/// The screenshot in the screen detail: its real shape, its age, and the
/// capture control when the Server says a capture can reach the Player.
struct PreviewCard: View {
    let state: PreviewState
    let metadata: ScreenPreview?
    let capture: () -> Void
    let open: () -> Void

    /// A screenshot can show private content, so it is hidden when the Watch
    /// dims in Always On.
    @Environment(\.isLuminanceReduced) private var isLuminanceReduced

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Button(action: open) {
                ZStack {
                    RoundedRectangle(cornerRadius: 8).fill(.quaternary)
                    if let image = state.image, !isLuminanceReduced {
                        Image(uiImage: image)
                            .resizable()
                            .scaledToFit()
                            .clipShape(RoundedRectangle(cornerRadius: 8))
                            .privacySensitive()
                    } else if state.loading {
                        ProgressView()
                    } else {
                        Image(systemName: placeholderSymbol)
                            .symbolRenderingMode(.hierarchical)
                            .foregroundStyle(.secondary)
                    }
                }
                .aspectRatio(state.aspectRatio(metadata), contentMode: .fit)
            }
            .buttonStyle(.plain)
            .disabled(state.image == nil || isLuminanceReduced)
            .accessibilityLabel(Text(state.image == nil ? "No screenshot" : isLuminanceReduced ? "Screenshot hidden" : "Screenshot of the screen"))
            .accessibilityHint(Text("Opens the screenshot"))

            if let capturedAt = state.capturedAt {
                AgeLabel(date: capturedAt, prefix: "Screenshot")
            }
            if let text = previewFailureText(metadata, failure: state.failureStatus) {
                Text(text).font(.footnote).foregroundStyle(.secondary)
            } else if state.image == nil, !state.loading {
                Text("No screenshot yet.").font(.footnote).foregroundStyle(.secondary)
            }
            if let error = state.captureError ?? state.loadError {
                ErrorRow(error: error)
            }
            captureControl
        }
    }

    @ViewBuilder
    private var captureControl: some View {
        if metadata?.captureAvailable == true {
            Button(action: capture) {
                if state.requestingCapture {
                    ProgressView()
                } else {
                    Label("New Screenshot", systemImage: "camera")
                }
            }
            .disabled(state.requestingCapture)
        } else if let reason = metadata?.captureReason, metadata?.protected != true {
            Text(reasonText(reason)).font(.footnote).foregroundStyle(.secondary)
        }
    }

    private var placeholderSymbol: String {
        if isLuminanceReduced { return "eye.slash" }
        if metadata?.protected == true { return "lock.fill" }
        return "photo"
    }
}

/// The screenshot on the whole display. Turn the Digital Crown to zoom,
/// drag to pan, and double-tap to fit again. The image is the largest the
/// Server keeps. The lease is renewed only while this view is on screen
/// and the wrist is raised, and the image is hidden when the Watch dims.
struct ScreenshotViewer: View {
    let screenID: String
    let state: PreviewState
    let metadata: ScreenPreview?
    let reload: () async -> ScreenPreview?

    @Environment(WatchModel.self) private var model
    @Environment(\.isLuminanceReduced) private var isLuminanceReduced
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var zoom = 1.0
    @State private var offset = CGSize.zero
    @State private var dragStart = CGSize.zero

    var body: some View {
        GeometryReader { geometry in
            ZStack {
                if let image = state.image, !isLuminanceReduced {
                    Image(uiImage: image)
                        .resizable()
                        .aspectRatio(state.aspectRatio(metadata), contentMode: .fit)
                        .privacySensitive()
                        .scaleEffect(zoom)
                        .offset(offset)
                        .gesture(pan(in: geometry.size))
                        .onTapGesture(count: 2) { reset() }
                        .accessibilityLabel(Text("Screenshot of the screen"))
                        .accessibilityValue(Text("Zoom \(zoom, format: .number.precision(.fractionLength(1)))x"))
                } else {
                    Image(systemName: "eye.slash")
                        .font(.title2)
                        .foregroundStyle(.secondary)
                        .accessibilityLabel(Text("Screenshot hidden"))
                }
            }
            .frame(width: geometry.size.width, height: geometry.size.height)
            .clipped()
        }
        .focusable()
        .digitalCrownRotation($zoom, from: 1, through: 4, by: 0.25, sensitivity: .low, isContinuous: false, isHapticFeedbackEnabled: true)
        .onChange(of: zoom) { _, value in if value <= 1 { offset = .zero } }
        .overlay(alignment: .bottom) {
            if let capturedAt = state.capturedAt, !isLuminanceReduced {
                AgeLabel(date: capturedAt, prefix: "Screenshot")
                    .padding(.horizontal, 8)
                    .padding(.vertical, 2)
                    .glassEffect()
            }
        }
        .ignoresSafeArea(edges: .bottom)
        .task(id: scenePhase == .active && !isLuminanceReduced) {
            guard scenePhase == .active, !isLuminanceReduced, let service = model.service else { return }
            await state.update(from: metadata, screenID: screenID, width: PreviewState.fullWidth, service: service)
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(30))
                guard !Task.isCancelled else { return }
                try? await service.renewPreview(screenID: screenID, forceCapture: false)
                let latest = await reload()
                guard !Task.isCancelled else { return }
                await state.update(from: latest, screenID: screenID, width: PreviewState.fullWidth, service: service)
            }
        }
    }

    private func pan(in size: CGSize) -> some Gesture {
        DragGesture()
            .onChanged { value in
                guard zoom > 1 else { return }
                let limit = CGSize(width: size.width * (zoom - 1) / 2, height: size.height * (zoom - 1) / 2)
                offset = CGSize(width: min(max(dragStart.width + value.translation.width, -limit.width), limit.width),
                                height: min(max(dragStart.height + value.translation.height, -limit.height), limit.height))
            }
            .onEnded { _ in dragStart = offset }
    }

    private func reset() {
        withAnimation(reduceMotion ? nil : .default) {
            zoom = 1
            offset = .zero
            dragStart = .zero
        }
    }
}
