import SwiftUI
import TilecastOperations
import WatchKit

/// Picks approved, ready content from the Server's list.
struct ContentPicker: View {
    @Binding var selection: ContentItem?

    @Environment(WatchModel.self) private var model
    @State private var items: [ContentItem] = []
    @State private var search = ""
    @State private var error: OperationsError?
    @State private var loading = false

    var body: some View {
        List {
            if loading && items.isEmpty { ProgressView().frame(maxWidth: .infinity) }
            if let error { Text(error.message).foregroundStyle(.orange) }
            ForEach(items, id: \.id) { item in
                Button {
                    selection = item
                } label: {
                    HStack {
                        Image(systemName: item._type == "layout" ? "rectangle.split.3x1" : "list.bullet.rectangle")
                            .accessibilityHidden(true)
                        VStack(alignment: .leading) {
                            Text(item.name).lineLimit(2)
                            if !item.ready {
                                Text("Not ready").font(.footnote).foregroundStyle(.secondary)
                            }
                        }
                        Spacer()
                        if selection?.id == item.id {
                            Image(systemName: "checkmark").foregroundStyle(.tint)
                        }
                    }
                }
                .disabled(!item.ready)
                .accessibilityAddTraits(selection?.id == item.id ? .isSelected : [])
            }
        }
        .searchable(text: $search)
        .task(id: search) {
            try? await Task.sleep(for: .milliseconds(300))
            await load()
        }
    }

    private func load() async {
        guard let service = model.service else {
            error = .relayUnreachable
            return
        }
        loading = true
        defer { loading = false }
        do {
            items = try await service.content(search: search)
            error = nil
        } catch {
            self.error = error
        }
    }
}

/// Starts a Quick Present. The Server applies the same rules as Studio:
/// a Takeover still wins, and the screen resumes its schedule when the
/// presentation ends.
struct ShowNowView: View {
    let target: ShowNowRequest.Target
    let targetID: String
    let targetName: String
    let onFinished: () async -> Void

    @Environment(WatchModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var content: ContentItem?
    @State private var duration = 15
    @State private var error: OperationsError?
    @State private var working = false
    @State private var started = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    NavigationLink {
                        ContentPicker(selection: $content).navigationTitle("Content")
                    } label: {
                        StackedValue(label: "Content", value: content?.name ?? String(localized: "Choose"))
                    }
                    Picker("Duration", selection: $duration) {
                        ForEach(ShowNowRequest.durations, id: \.self) { minutes in
                            Text(durationText(minutes)).tag(minutes)
                        }
                    }
                }
                if let content {
                    Section {
                        Text("\(content.name) shows on \(targetName) \(Text(durationText(duration))).")
                            .font(.footnote)
                        Text("Then the screen goes back to its schedule. A Takeover still has priority.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }
                if let error {
                    Text(error.message).foregroundStyle(.orange).font(.footnote)
                }
                if started {
                    Label("Started. Check the screen detail for what it shows.", systemImage: "checkmark.circle")
                        .font(.footnote)
                    Button("Done") { dismiss() }
                } else {
                    Button {
                        Task { await start() }
                    } label: {
                        if working { ProgressView() } else { Text("Show Now") }
                    }
                    .disabled(content == nil || working || model.service == nil)
                }
            }
            .navigationTitle("Show Now")
        }
    }

    private func durationText(_ minutes: Int) -> LocalizedStringResource {
        minutes == 0 ? "until it is ended" : "for \(minutes) min"
    }

    private func start() async {
        guard let service = model.service, let content, let type = ShowNowRequest.ContentType(rawValue: content._type) else { return }
        working = true
        defer { working = false }
        do {
            try await service.showNow(ShowNowRequest(target: target, targetID: targetID, contentType: type, contentID: content.id, durationMinutes: duration))
            error = nil
            started = true
            WKInterfaceDevice.current().play(.success)
            await onFinished()
        } catch {
            self.error = error
            WKInterfaceDevice.current().play(.failure)
        }
    }
}

/// Changes what a screen plays when no schedule, Show Now, or Takeover
/// applies. It is permanent until changed again.
struct DefaultContentView: View {
    let screenID: String
    let screenName: String
    let current: String?
    let onFinished: () async -> Void

    @Environment(WatchModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var content: ContentItem?
    @State private var confirming = false
    @State private var error: OperationsError?
    @State private var working = false
    @State private var done = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text("Default content plays when no schedule, Show Now, or Takeover applies. The change stays until someone changes it again.")
                        .font(.footnote)
                    if let current {
                        StackedValue(label: "Now", value: current)
                    }
                    NavigationLink {
                        ContentPicker(selection: $content).navigationTitle("Content")
                    } label: {
                        StackedValue(label: "New", value: content?.name ?? String(localized: "Choose"))
                    }
                }
                if let error {
                    Text(error.message).foregroundStyle(.orange).font(.footnote)
                }
                if done {
                    Label("Default content changed.", systemImage: "checkmark.circle").font(.footnote)
                    Button("Done") { dismiss() }
                } else {
                    Button {
                        confirming = true
                    } label: {
                        if working { ProgressView() } else { Text("Change") }
                    }
                    .disabled(content == nil || working || model.service == nil)
                }
            }
            .navigationTitle("Default Content")
            .confirmationDialog(Text("Change the default content of \(screenName)?"), isPresented: $confirming) {
                Button("Change") { Task { await change() } }
            }
        }
    }

    private func change() async {
        guard let service = model.service, let content, let type = ShowNowRequest.ContentType(rawValue: content._type) else { return }
        working = true
        defer { working = false }
        do {
            try await service.setDefaultContent(DefaultContentRequest(screenID: screenID, contentType: type, contentID: content.id))
            error = nil
            done = true
            WKInterfaceDevice.current().play(.success)
            await onFinished()
        } catch {
            self.error = error
            WKInterfaceDevice.current().play(.failure)
        }
    }
}
