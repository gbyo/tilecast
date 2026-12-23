import Testing
@testable import TilecastCore

@MainActor
@Suite struct FindOnPageTests {
    let find = FindOnPage()

    @Test func showsOnOneSurfaceAtATime() {
        find.present(on: .main)
        #expect(find.isPresented(on: .main))
        find.present(on: .presentation("p-1"))
        #expect(!find.isPresented(on: .main), "the main page is behind the sheet")
        #expect(find.isPresented(on: .presentation("p-1")))
    }

    @Test func endsWhenTheMainPageNavigates() {
        find.mainPageNavigated(to: "/screens/s1")
        find.present(on: .main)
        // Studio acknowledges the same location again: the search stays.
        find.mainPageNavigated(to: "/screens/s1")
        #expect(find.isPresented(on: .main))
        find.mainPageNavigated(to: "/screens/s2")
        #expect(find.surface == nil)
    }

    @Test func aMainPageNavigationLeavesAPresentationSearch() {
        find.mainPageNavigated(to: "/screens")
        find.present(on: .presentation("p-1"))
        find.mainPageNavigated(to: "/screens/s1")
        #expect(find.isPresented(on: .presentation("p-1")))
    }

    @Test func endsWhenItsPresentationEndsOrChanges() {
        find.present(on: .presentation("p-1"))
        find.presentationChanged(to: "p-1")
        #expect(find.isPresented(on: .presentation("p-1")))
        find.presentationChanged(to: "p-2")
        #expect(find.surface == nil)

        find.present(on: .presentation("p-2"))
        find.presentationChanged(to: nil)
        #expect(find.surface == nil)
    }

    @Test func aPresentationChangeLeavesAMainPageSearch() {
        find.present(on: .main)
        find.presentationChanged(to: nil)
        #expect(find.isPresented(on: .main))
    }

    @Test func closingTheNavigatorOnAnotherSurfaceChangesNothing() {
        find.present(on: .presentation("p-1"))
        find.dismiss(on: .main)
        #expect(find.isPresented(on: .presentation("p-1")))
        find.dismiss(on: .presentation("p-1"))
        #expect(find.surface == nil)
    }
}
