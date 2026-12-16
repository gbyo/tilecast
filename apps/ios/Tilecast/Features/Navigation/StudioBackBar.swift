import SwiftUI
import TilecastCore

/// The native navigation bar for a page Studio says is a drill-in: a back
/// button named for the page it leads to, and the page's title. Both come
/// from Studio's `navigation/chrome`. Studio's top-level pages get no bar,
/// so the tab bar and Studio's own page header stay as they were. The back
/// button only tells Studio; its router decides where to go. Compact pages
/// retain a minimal toolbar so Find is also available without a keyboard.
struct StudioBackBar: ViewModifier {
    let navigation: NativeNavigationModel
    @Environment(StudioHost.self) private var host
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass

    private var showsFindBar: Bool {
        navigation.chrome.showsBackBar || UIDevice.current.userInterfaceIdiom == .phone || horizontalSizeClass == .compact
    }

    func body(content: Content) -> some View {
        let chrome = navigation.chrome
        content
            .navigationTitle(chrome.title ?? "")
            // The title drags out, and shares, as the page's browser address.
            .navigationDocument(StudioPageLink(url: pageURL))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar(showsFindBar ? .visible : .hidden, for: .navigationBar)
            .toolbar {
                if let label = chrome.backLabel {
                    ToolbarItem(placement: .topBarLeading) {
                        Button {
                            navigation.goBack()
                        } label: {
                            Label {
                                Text(verbatim: label)
                            } icon: {
                                Image(systemName: "chevron.backward")
                            }
                        }
                        .accessibilityIdentifier("native.back")
                    }
                }
                if showsFindBar {
                    ToolbarItem(placement: .topBarTrailing) {
                        HStack {
                            ScreenPreviewButton()
                            FindOnPageButton()
                        }
                        .labelStyle(.iconOnly)
                    }
                }
            }
    }
}

extension StudioBackBar {
    /// The page's address on the verified server, from the resource
    /// context Studio reported. It carries no credential.
    private var pageURL: URL? {
        guard let page = host.page, let context = host.resourceContext else { return nil }
        return context.webpageURL(on: page.address)
    }
}

/// A Studio page's browser address, for dragging and sharing the title.
/// Only a URL on the verified server origin, and nothing when the page has
/// none: no credential, cookie, or page content is ever in it.
struct StudioPageLink: Transferable {
    let url: URL?

    static var transferRepresentation: some TransferRepresentation {
        ProxyRepresentation { link in
            guard let url = link.url else { throw CocoaError(.featureUnsupported) }
            return url
        }
    }
}

extension View {
    func studioBackBar(_ navigation: NativeNavigationModel) -> some View {
        modifier(StudioBackBar(navigation: navigation))
    }
}
