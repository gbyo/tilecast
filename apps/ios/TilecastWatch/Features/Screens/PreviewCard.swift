import SwiftUI
import TilecastOperations

/// The latest still image of a screen and its capture time. Images are
/// requested at Watch size and replaced in memory; none is written to disk.
@MainActor
@Observable
final class PreviewState {
    private(set) var image: Image?
    private(set) var capturedAt: Date?
    var requestingCapture = false

    /// Twice the widest Watch screen in points, within the Server's bounds.
    static let maxWidth = 420

    func update(from metadata: ScreenPreview?, screenID: String, service: any OperationsService) async {
        guard let metadata, metadata.imageAvailable else {
            if metadata?.imageAvailable == false { image = nil; capturedAt = nil }
            return
        }
        guard image == nil || metadata.capturedAt != capturedAt else { return }
        guard let result = try? await service.previewImage(screenID: screenID, maxWidth: Self.maxWidth),
              let decoded = UIImage(data: result.data) else { return }
        image = Image(uiImage: decoded)
        capturedAt = metadata.capturedAt
    }
}

struct PreviewCard: View {
    let state: PreviewState
    let metadata: ScreenPreview?
    let status: String
    let capture: () -> Void

    /// A screenshot can show private content, so it is hidden when the Watch
    /// dims in Always On.
    @Environment(\.isLuminanceReduced) private var isLuminanceReduced

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ZStack {
                RoundedRectangle(cornerRadius: 8).fill(.quaternary)
                if let image = state.image, !isLuminanceReduced {
                    image
                        .resizable()
                        .scaledToFit()
                        .clipShape(RoundedRectangle(cornerRadius: 8))
                        .accessibilityLabel(Text("Screenshot of the screen"))
                } else {
                    Image(systemName: isLuminanceReduced ? "eye.slash" : "photo")
                        .foregroundStyle(.secondary)
                        .accessibilityLabel(Text(isLuminanceReduced ? "Screenshot hidden" : "No screenshot"))
                }
            }
            .aspectRatio(16 / 9, contentMode: .fit)

            if let capturedAt = state.capturedAt {
                AgeLabel(date: capturedAt, prefix: "Screenshot")
            } else {
                Text(placeholder)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }

            if canCapture {
                Button(action: capture) {
                    if state.requestingCapture {
                        ProgressView()
                    } else {
                        Label("New Screenshot", systemImage: "camera")
                    }
                }
                .disabled(state.requestingCapture)
            }
        }
    }

    private var canCapture: Bool {
        status == "online" || status == "recent"
    }

    private var placeholder: LocalizedStringResource {
        switch metadata?.status {
        case "capture_error": "The Player couldn't take a screenshot."
        case "loading": "Waiting for the first screenshot."
        default: canCapture ? "No screenshot yet." : "Screenshots need an online Player."
        }
    }
}
