import SwiftUI
import TilecastOperations

/// Where a Show Now plays.
struct ShowNowTarget: Hashable {
    let kind: ShowNowRequest.Target
    let id: String
    let name: String
    let screenCount: Int
}

/// Shows content now on a screen or a Display Group, for a time or until
/// someone ends it: target, content, duration, then a confirmation. The
/// Server applies the same rules as Studio, and a Takeover still has
/// priority. After the request the flow follows what the Server and the
/// Player report; acceptance alone is not shown as playing.
struct ShowNowFlow: View {
    /// Nil starts with the choice of a screen or group.
    let target: ShowNowTarget?

    @Environment(WatchModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var chosenTarget: ShowNowTarget?
    @State private var content: ContentItem?
    @State private var duration = 15
    @State private var operationID: UUID?
    @State private var choosingContent = false

    var body: some View {
        NavigationStack {
            Group {
                if let id = operationID, let operation = model.operations.operation(id) {
                    progress(operation)
                } else if let target = chosenTarget ?? target {
                    form(target)
                } else {
                    TargetPicker { chosenTarget = $0 }
                }
            }
            .navigationTitle("Show Now")
            .navigationDestination(isPresented: $choosingContent) {
                ContentPicker { item in
                    content = item
                    choosingContent = false
                }
                .navigationTitle("Content")
            }
        }
    }

    private func form(_ target: ShowNowTarget) -> some View {
        Form {
            Section {
                if self.target == nil {
                    Button { chosenTarget = nil } label: {
                        StackedValue(label: target.kind == .group ? "Display Group" : "Screen", value: target.name)
                    }
                } else {
                    StackedValue(label: target.kind == .group ? "Display Group" : "Screen", value: target.name)
                }
                Button { choosingContent = true } label: {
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
                    Text(summary(content, target))
                        .font(.footnote)
                    Text("Then it goes back to its schedule or default content. A Takeover still has priority. This doesn't change the default content.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
                Button {
                    start(content, target)
                } label: {
                    Label("Show Now", systemImage: "play.fill")
                }
                .buttonStyle(.glassProminent)
                .listRowBackground(Color.clear)
                .disabled(!model.canReach)
                if !model.canReach {
                    Text(OperationsError.relayUnreachable.message).font(.footnote).foregroundStyle(.secondary)
                }
            }
        }
    }

    private func progress(_ operation: TrackedOperation) -> some View {
        List {
            OperationSummaryRow(operation: operation)
            if case .showNow(.preparing) = operation.phase {
                Text("The Server selected it. The Player is getting it ready.").font(.footnote).foregroundStyle(.secondary)
            } else if case .showNow(.blockedByTakeover) = operation.phase {
                Text("It plays when the Takeover ends, if it hasn't expired.").font(.footnote).foregroundStyle(.secondary)
            }
            Button("Done") { dismiss() }
            if !operation.phase.isFinal {
                Text("You can close this. Your Actions keeps following it.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
    }

    private func summary(_ content: ContentItem, _ target: ShowNowTarget) -> LocalizedStringResource {
        if target.kind == .group {
            return "\(content.name) shows on \(target.screenCount) screens of \(target.name) \(durationText(duration))."
        }
        return "\(content.name) shows on \(target.name) \(durationText(duration))."
    }

    private func durationText(_ minutes: Int) -> LocalizedStringResource {
        minutes == 0 ? "until it is ended" : "for \(minutes) min"
    }

    private func start(_ content: ContentItem, _ target: ShowNowTarget) {
        guard let type = ShowNowRequest.ContentType(rawValue: content._type) else { return }
        let request = ShowNowRequest(target: target.kind, targetID: target.id, contentType: type, contentID: content.id, durationMinutes: duration)
        operationID = model.showNow(request, content: content, targetName: target.name)
    }
}

/// Picks the screen or Display Group for a Show Now started from the fleet.
struct TargetPicker: View {
    let choose: (ShowNowTarget) -> Void

    @Environment(WatchModel.self) private var model
    @State private var search = ""

    var body: some View {
        List {
            if let screens = model.screens?.value {
                let groups = screens.groups.filter { matches($0.name) }
                if !groups.isEmpty {
                    Section("Display Groups") {
                        ForEach(groups, id: \.id) { group in
                            Button {
                                choose(ShowNowTarget(kind: .group, id: group.id, name: group.name, screenCount: group.screenIds.count))
                            } label: {
                                Label(group.name, systemImage: "rectangle.3.group")
                            }
                        }
                    }
                }
                let favorites = model.currentFavorites?.screens ?? []
                let rows = screens.items.filter { matches($0.name) }
                    .sorted { (favorites.firstIndex(of: $0.id) ?? .max) < (favorites.firstIndex(of: $1.id) ?? .max) }
                Section("Screens") {
                    ForEach(rows, id: \.id) { row in
                        Button {
                            choose(ShowNowTarget(kind: .screen, id: row.id, name: row.name, screenCount: 1))
                        } label: {
                            ScreenRowView(row: row, favorite: favorites.contains(row.id))
                        }
                    }
                }
            } else if let error = model.screensError {
                ErrorRow(error: error) { await model.refresh(force: true) }
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .searchable(text: $search)
    }

    private func matches(_ name: String) -> Bool {
        let query = search.trimmingCharacters(in: .whitespaces)
        return query.isEmpty || name.localizedStandardContains(query)
    }
}

/// Picks approved content: recent choices first, then the Server's list or
/// search results. A choice returns at once. A slower, older search never
/// replaces the results of a newer one.
struct ContentPicker: View {
    let choose: (ContentItem) -> Void

    @Environment(WatchModel.self) private var model
    @State private var items: [ContentItem] = []
    @State private var search = ""
    @State private var error: OperationsError?
    @State private var loading = false
    @State private var latest = 0

    var body: some View {
        List {
            let recent = model.currentRecentContent
            if search.isEmpty, !recent.isEmpty {
                Section("Recent") {
                    ForEach(recent, id: \.id) { row($0) }
                }
            }
            Section(search.isEmpty ? "All content" : "Results") {
                if loading && items.isEmpty { ProgressView().frame(maxWidth: .infinity) }
                if let error { ErrorRow(error: error) { await load(search) } }
                if !loading, error == nil, items.isEmpty {
                    Text(search.isEmpty ? "No content" : "No matching content").foregroundStyle(.secondary)
                }
                ForEach(items, id: \.id) { row($0) }
            }
        }
        .searchable(text: $search)
        .task(id: search) {
            if !search.isEmpty { try? await Task.sleep(for: .milliseconds(300)) }
            guard !Task.isCancelled else { return }
            await load(search)
        }
    }

    private func row(_ item: ContentItem) -> some View {
        Button { choose(item) } label: {
            HStack {
                Image(systemName: item._type == "layout" ? "rectangle.split.3x1" : "list.bullet.rectangle")
                    .symbolRenderingMode(.hierarchical)
                    .foregroundStyle(.tint)
                    .accessibilityHidden(true)
                VStack(alignment: .leading) {
                    Text(item.name).lineLimit(2)
                    Text(item._type == "layout" ? "Layout" : "Playlist")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    if !item.ready {
                        ToneLabel(text: "Not ready", symbol: "exclamationmark.circle", tone: .neutral).font(.footnote)
                    }
                }
            }
        }
        .disabled(!item.ready)
        .accessibilityHint(item.ready ? Text(verbatim: "") : Text("This content has nothing to play yet."))
    }

    private func load(_ query: String) async {
        guard let service = model.service else {
            error = .relayUnreachable
            return
        }
        latest += 1
        let request = latest
        loading = true
        defer { if request == latest { loading = false } }
        do {
            let result = try await service.content(search: query.isEmpty ? nil : query)
            guard request == latest, !Task.isCancelled else { return }
            items = result
            error = nil
        } catch {
            guard request == latest, !Task.isCancelled else { return }
            self.error = error
        }
    }
}

/// Changes what a screen plays when no schedule, Show Now, or Takeover
/// applies. It is permanent until changed again, so it always asks first.
struct DefaultContentView: View {
    let screenID: String
    let screenName: String
    let current: String?
    let onFinished: () async -> Void

    @Environment(WatchModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var content: ContentItem?
    @State private var confirming = false
    @State private var choosing = false
    @State private var error: OperationsError?
    @State private var working = false
    @State private var done: Bool?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text("Default content plays when no schedule, Show Now, or Takeover applies. It stays until someone changes it again.")
                        .font(.footnote)
                    if let current {
                        StackedValue(label: "Now", value: current)
                    }
                    Button { choosing = true } label: {
                        StackedValue(label: "New", value: content?.name ?? String(localized: "Choose"))
                    }
                }
                if let error {
                    ErrorRow(error: error)
                }
                if done == true {
                    ToneLabel(text: "Default content changed.", symbol: "checkmark.circle.fill", tone: .healthy).font(.footnote)
                    Button("Done") { dismiss() }
                } else {
                    Button {
                        confirming = true
                    } label: {
                        if working { ProgressView() } else { Text("Change") }
                    }
                    .disabled(content == nil || working || !model.canReach)
                }
            }
            .navigationTitle("Default Content")
            .navigationDestination(isPresented: $choosing) {
                ContentPicker { item in
                    content = item
                    choosing = false
                }
                .navigationTitle("Content")
            }
            .confirmationDialog(Text("Change the default content of \(screenName)?"), isPresented: $confirming) {
                Button("Change") { Task { await change() } }
            }
            .sensoryFeedback(trigger: done) { _, new in new.map { $0 ? .success : .error } }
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
            await onFinished()
        } catch {
            self.error = error
            done = false
        }
    }
}
