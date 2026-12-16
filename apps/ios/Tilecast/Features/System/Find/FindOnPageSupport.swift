import SwiftUI
import TilecastCore

extension FindOnPage {
    /// The navigator's presentation for one surface. WebKit closes it with
    /// Done or Escape, and the binding records that.
    func binding(for surface: Surface) -> Binding<Bool> {
        Binding(
            get: { self.isPresented(on: surface) },
            set: { $0 ? self.present(on: surface) : self.dismiss(on: surface) }
        )
    }
}

/// Find on Page in the app's menus and the hardware keyboard: ⌘F shows
/// WebKit's find navigator on the Studio surface on screen. Studio's own
/// search keeps ⌘K, and no Studio editor uses ⌘F.
struct FindOnPageCommands: Commands {
    let host: StudioHost

    var body: some Commands {
        CommandGroup(after: .textEditing) {
            Button("Find on Page…") { host.presentFind() }
                .keyboardShortcut("f", modifiers: .command)
                .disabled(host.findSurface == nil)
        }
    }
}

/// A menu or toolbar button for Find on Page.
struct FindOnPageButton: View {
    @Environment(StudioHost.self) private var host

    var body: some View {
        Button("Find on Page", systemImage: "text.magnifyingglass") { host.presentFind() }
            .disabled(host.findSurface == nil)
            .accessibilityIdentifier("native.findOnPage")
    }
}
