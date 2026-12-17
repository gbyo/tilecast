import SwiftUI

// The Overview's building blocks. Hierarchy comes from type and grouping:
// sections are titled groups of opaque cards on the grouped background,
// like a grouped list. Cards carry no material, shadow, or tint; Liquid
// Glass stays with the navigation and controls above the content.

enum OverviewMetrics {
    /// The corner radius of a card. Content inside uses concentric corners.
    static let cardRadius: CGFloat = 26
    static let rowLeadingInset: CGFloat = 56
}

/// A titled section: a header, then its content.
struct OverviewBlock<Content: View, Accessory: View>: View {
    let title: LocalizedStringResource
    var count: Int?
    @ViewBuilder var accessory: () -> Accessory
    @ViewBuilder var content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(title)
                    if let count {
                        Text(count, format: .number).foregroundStyle(.secondary)
                    }
                }
                .accessibilityElement(children: .combine)
                .font(.title3.weight(.semibold))
                .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 8)
                accessory()
                    .font(.subheadline)
            }
            .padding(.horizontal, 4)
            content()
        }
        .accessibilityElement(children: .contain)
    }
}

extension OverviewBlock where Accessory == EmptyView {
    init(title: LocalizedStringResource, count: Int? = nil, @ViewBuilder content: @escaping () -> Content) {
        self.init(title: title, count: count, accessory: { EmptyView() }, content: content)
    }
}

/// An opaque card on the grouped background.
struct OverviewCard<Content: View>: View {
    var padding: CGFloat = 0
    @ViewBuilder var content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: 0) { content() }
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color(uiColor: .secondarySystemGroupedBackground), in: .rect(cornerRadius: OverviewMetrics.cardRadius))
            .containerShape(.rect(cornerRadius: OverviewMetrics.cardRadius))
    }
}

/// Rows in a card, separated the way a grouped list separates them.
struct OverviewRows<Item, ID: Hashable, Row: View>: View {
    let items: [Item]
    let id: KeyPath<Item, ID>
    @ViewBuilder var row: (Item) -> Row

    var body: some View {
        ForEach(Array(items.enumerated()), id: \.offset) { index, item in
            if index > 0 {
                Divider().padding(.leading, OverviewMetrics.rowLeadingInset)
            }
            row(item)
        }
    }
}

/// The label of one row: a symbol in its tone, a title, and up to two
/// lines of detail.
struct OverviewRowLabel: View {
    let symbol: String
    var tone: Tone = .neutral
    let title: Text
    var subtitle: Text?
    var footnote: Text?
    var trailing: Text?
    var chevron = false

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        HStack(alignment: typeSize.isAccessibilitySize ? .top : .center, spacing: 12) {
            Image(systemName: symbol)
                .font(.title3)
                .symbolRenderingMode(.hierarchical)
                .foregroundStyle(tone.color)
                .frame(width: 30)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                title.font(.body.weight(.medium)).foregroundStyle(.primary)
                if let subtitle { subtitle.font(.subheadline).foregroundStyle(.secondary) }
                if let footnote { footnote.font(.footnote).foregroundStyle(.secondary) }
                if typeSize.isAccessibilitySize, let trailing {
                    trailing.font(.subheadline).foregroundStyle(.secondary)
                }
            }
            .multilineTextAlignment(.leading)
            Spacer(minLength: 8)
            if !typeSize.isAccessibilitySize, let trailing {
                trailing.font(.subheadline).monospacedDigit().foregroundStyle(.secondary)
            }
            if chevron {
                Image(systemName: "chevron.forward")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.tertiary)
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(.rect)
    }
}

/// A row that opens something: it highlights while pressed, as a list row
/// does.
struct OverviewRowButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(configuration.isPressed ? Color(uiColor: .systemFill) : .clear)
    }
}

/// A message inside a card, for an empty, refused, or failed section.
struct OverviewNote: View {
    let text: Text
    var symbol: String = "info.circle"
    var tone: Tone = .neutral
    var action: (label: LocalizedStringResource, run: () -> Void)?

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Image(systemName: symbol)
                .symbolRenderingMode(.hierarchical)
                .foregroundStyle(tone.color)
                .frame(width: 30)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 8) {
                text.font(.subheadline).foregroundStyle(.secondary)
                if let action {
                    Button(action.label, action: action.run)
                        .font(.subheadline.weight(.semibold))
                        .buttonStyle(.borderless)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
        .accessibilityElement(children: .combine)
    }
}
