import ActivityKit
import SwiftUI
import TilecastOperations
import WidgetKit

@main
struct TilecastWidgets: WidgetBundle {
    var body: some Widget {
        PlayerUpdateLiveActivity()
    }
}

/// A Player update deployment on the Lock Screen, in the Dynamic Island,
/// and in the paired Watch's Smart Stack. It shows the Server's target
/// counts and never a computed percentage. The extension holds no
/// credential: the app updates the activity.
struct PlayerUpdateLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: PlayerUpdateActivityAttributes.self) { context in
            LockScreenView(attributes: context.attributes, state: context.state, isStale: context.isStale)
                .padding()
                .activityBackgroundTint(nil)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Label { Text(context.attributes.versionName) } icon: { OutcomeIcon(state: context.state, isStale: context.isStale) }
                        .font(.caption)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    if context.isStale {
                        Text(context.state.checkedAt, style: .relative).font(.caption)
                    } else {
                        Text("\(context.state.completed)/\(context.state.targets)").font(.title3.monospacedDigit())
                    }
                }
                DynamicIslandExpandedRegion(.bottom) {
                    CountsView(state: context.state, isStale: context.isStale)
                }
            } compactLeading: {
                OutcomeIcon(state: context.state, isStale: context.isStale)
            } compactTrailing: {
                if context.isStale {
                    Text(context.state.checkedAt, style: .relative).font(.caption2)
                } else {
                    Text("\(context.state.completed)/\(context.state.targets)").monospacedDigit()
                }
            } minimal: {
                OutcomeIcon(state: context.state, isStale: context.isStale)
            }
        }
        .supplementalActivityFamilies([.small])
    }
}

struct LockScreenView: View {
    let attributes: PlayerUpdateActivityAttributes
    let state: PlayerUpdateProgress
    let isStale: Bool
    @Environment(\.activityFamily) private var family

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                OutcomeIcon(state: state, isStale: isStale)
                Text(attributes.deploymentName).font(.headline).lineLimit(1)
            }
            if isStale {
                Text("Last checked \(Text(state.checkedAt, style: .time))").font(.subheadline)
            } else {
                Text(outcomeText).font(.subheadline)
            }
            if family == .medium {
                CountsView(state: state, isStale: isStale)
            } else if !isStale {
                Text("\(state.completed) of \(state.targets) updated").font(.footnote)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var outcomeText: LocalizedStringResource {
        switch state.outcome {
        case .running: "Updating to \(attributes.versionName)"
        case .completed: "Update finished"
        case .completedWithFailures: "Update finished with problems"
        case .cancelled: "Update cancelled"
        }
    }
}

struct CountsView: View {
    let state: PlayerUpdateProgress
    let isStale: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("\(state.completed) of \(state.targets) updated, \(state.inProgress) in progress")
            if state.failed > 0 || state.blocked > 0 {
                Text("\(state.failed) failed, \(state.blocked) blocked").foregroundStyle(.orange)
            }
            if isStale {
                Text("Last checked \(Text(state.checkedAt, style: .time))").foregroundStyle(.secondary)
            }
        }
        .font(.footnote)
    }
}

struct OutcomeIcon: View {
    let state: PlayerUpdateProgress
    let isStale: Bool

    var body: some View {
        if isStale {
            Image(systemName: "clock.badge.exclamationmark")
                .foregroundStyle(.secondary)
                .accessibilityLabel(Text("Last checked \(Text(state.checkedAt, style: .time))"))
        } else {
            switch state.outcome {
        case .running: Image(systemName: "arrow.triangle.2.circlepath").accessibilityLabel(Text("Updating"))
        case .completed: Image(systemName: "checkmark.circle.fill").foregroundStyle(.green).accessibilityLabel(Text("Finished"))
        case .completedWithFailures: Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange).accessibilityLabel(Text("Finished with problems"))
        case .cancelled: Image(systemName: "xmark.circle").accessibilityLabel(Text("Cancelled"))
            }
        }
    }
}
