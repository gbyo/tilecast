// This provider belongs to the iOS app, not the standalone Swift package.
#if os(iOS) && !SWIFT_PACKAGE
import Foundation
import Testing
import UIKit
@testable import Tilecast
@testable import TilecastCore
@testable import TilecastClient

@MainActor
@Suite(.serialized, .timeLimit(.minutes(1))) struct FullPageScreenshotProviderTests {
    @Test func presentationBlocksCaptureUntilDismissed() async throws {
        let scene = try #require(UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .first { $0.windows.contains(where: { $0.isKeyWindow }) })
        let previousKeyWindow = scene.windows.first { $0.isKeyWindow }
        let window = UIWindow(windowScene: scene)
        let root = UIViewController()
        window.rootViewController = root
        window.makeKeyAndVisible()
        defer {
            window.isHidden = true
            previousKeyWindow?.makeKey()
        }
        try #require(window.isKeyWindow)

        let host = StudioHost(
            directory: ServerDirectory(storage: InMemoryServerDirectoryStorage()),
            dataStores: FakeDataStores(),
            identityClient: FakeIdentityClient(),
            credentials: InMemoryCredentialStore(),
            serverNavigation: { _ in .unsupported }, applicationName: "TilecastTests"
        )
        let pdf = pdfData(width: 393, pageHeights: [2000])
        let rect = CGRect(x: 0, y: 1148, width: 393, height: 852)
        let document = FullPageDocument(pdf: pdf, pageIndex: 0, visibleRect: rect)
        var captureCount = 0
        let provider = FullPageScreenshotProvider(host: host) { _ in
            captureCount += 1
            return document
        }

        let modal = UIViewController()
        modal.modalPresentationStyle = .overFullScreen
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            root.present(modal, animated: false) { continuation.resume() }
        }
        try #require(root.presentedViewController === modal)

        let blocked = await screenshot(provider, in: scene)
        #expect(blocked.0 == nil)
        #expect(blocked.1 == 0)
        #expect(blocked.2 == .zero)
        #expect(captureCount == 0)

        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            root.dismiss(animated: false) { continuation.resume() }
        }
        try #require(root.presentedViewController == nil)

        let available = await screenshot(provider, in: scene)
        #expect(available.0 == pdf)
        #expect(available.1 == document.pageIndex)
        #expect(available.2 == rect)
        #expect(captureCount == 1)
    }

    private func screenshot(
        _ provider: FullPageScreenshotProvider,
        in scene: UIWindowScene
    ) async -> (Data?, Int, CGRect) {
        await withCheckedContinuation { continuation in
            provider.generatePDF(in: scene) { pdf, pageIndex, rect in
                continuation.resume(returning: (pdf, pageIndex, rect))
            }
        }
    }
}
#endif
