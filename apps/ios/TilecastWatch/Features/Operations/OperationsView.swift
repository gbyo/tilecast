import SwiftUI
import TilecastOperations

/// The actions the person took on this server, newest first, and each
/// screen they reached. They stay here after the view that started them
/// closes.
struct OperationsView: View {
    @Environment(WatchModel.self) private var model

    var body: some View {
        List {
            let operations = model.currentOperations
            if operations.isEmpty {
                ContentUnavailableView("No actions", systemImage: "clock.arrow.circlepath",
                                       description: Text("Commands and Show Now requests you send appear here."))
            }
            ForEach(operations) { operation in
                Section {
                    OperationSummaryRow(operation: operation)
                    if operation.members.count > 1 || operation.members.contains(where: { $0.reason != nil }) {
                        ForEach(operation.members) { member in
                            MemberRow(member: member)
                        }
                    }
                } footer: {
                    Text(operation.startedAt, format: .relative(presentation: .named))
                }
            }
            if operations.contains(where: \.phase.isFinal) {
                Button("Clear Finished") { model.operations.clearFinished() }
            }
        }
        .navigationTitle("Your Actions")
    }
}

/// One screen's part of an action.
struct MemberRow: View {
    let member: TrackedOperation.Member

    var body: some View {
        let text = CommandPhaseText(member.phase)
        HStack(alignment: .top) {
            Image(systemName: text.symbol)
                .symbolRenderingMode(.hierarchical)
                .foregroundStyle(text.tone.color)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(member.name).lineLimit(2)
                Text(text.label).font(.footnote).foregroundStyle(.secondary)
                if let reason = member.reason {
                    Text(reasonText(reason)).font(.footnote).foregroundStyle(.secondary)
                }
            }
        }
        .accessibilityElement(children: .combine)
    }
}
