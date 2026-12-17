import Charts
import SwiftUI
import TilecastOperations

/// Fleet availability over the chosen window. A sentence states the result
/// first, as Weather states the forecast; the chart below shows how each
/// period divides into available, impaired playback, down and unreported
/// time. The axis is fixed at 0–100 percent because the parts are shares of
/// the whole. Permission, failure, no screens, and no reports each read as
/// themselves, never as an empty chart.
struct AvailabilityCard: View {
    let read: SectionRead<AvailabilitySummary>?
    let window: UptimeWindow
    let select: @MainActor @Sendable (UptimeWindow) -> Void
    let retry: () -> Void

    var body: some View {
        OverviewCard {
            VStack(alignment: .leading, spacing: 14) {
                if read?.isForbidden != true {
                    Picker(selection: Binding(get: { window }, set: select)) {
                        ForEach(UptimeWindow.allCases) { Text($0.shortLabel).tag($0) }
                    } label: {
                        Text("Period")
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("overview.availability.window")
                }
                content
            }
            .padding(16)
        }
    }

    @ViewBuilder private var content: some View {
        if let summary = read?.value {
            measured(summary)
        } else if read?.isForbidden == true {
            message("Your account can’t view Activity, which measures availability.", symbol: "lock")
        } else if let error = read?.error {
            VStack(alignment: .leading, spacing: 8) {
                message(error.message, symbol: "exclamationmark.triangle", tone: .degraded)
                Button("Try Again", action: retry).font(.subheadline.weight(.semibold))
            }
        } else {
            // Space for the chart while the report loads, with no marks
            // that could be read as data.
            ProgressView()
                .frame(maxWidth: .infinity, minHeight: 190)
                .accessibilityLabel(Text("Loading availability"))
        }
    }

    @ViewBuilder private func measured(_ summary: AvailabilitySummary) -> some View {
        switch summary.state {
        case .noScreens:
            message("No screen was tracked in this period.", symbol: "tv")
        case .notMeasured:
            message("No Player reported in this period, so availability isn’t known.", symbol: "questionmark.circle")
        case .measured(let uptime, let unmeasured):
            VStack(alignment: .leading, spacing: 12) {
                headline(uptime: uptime, summary: summary)
                AvailabilityChart(summary: summary)
                    .frame(height: 170)
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("overview.availability.chart")
                if unmeasured > 0 {
                    Text("Screens that didn’t report: \(unmeasured). They aren’t counted.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
        }
    }

    private func headline(uptime: Double, summary: AvailabilitySummary) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text((uptime / 100).formatted(.percent.precision(.fractionLength(0...1))))
                    .font(.largeTitle.weight(.semibold))
                    .monospacedDigit()
                Text("available")
                    .font(.headline)
                    .foregroundStyle(.secondary)
            }
            changeText(summary)
                .font(.subheadline)
                .foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .combine)
    }

    private func changeText(_ summary: AvailabilitySummary) -> Text {
        guard let change = summary.change else { return Text("No earlier period to compare.") }
        let magnitude = abs(change).formatted(.number.precision(.fractionLength(0...1)))
        if abs(change) < 0.05 { return Text("The same as the previous period.") }
        return change > 0
            ? Text("Up \(magnitude) points from the previous period.")
            : Text("Down \(magnitude) points from the previous period.")
    }

    private func message(_ text: LocalizedStringResource, symbol: String, tone: Tone = .neutral) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: symbol).foregroundStyle(tone.color).accessibilityHidden(true)
            Text(text).font(.subheadline).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, minHeight: 80, alignment: .leading)
    }
}

/// Stacked bars of each period's shares. Colors pair with the legend and
/// the Audio Graph, so color is never the only signal.
struct AvailabilityChart: View {
    let summary: AvailabilitySummary

    private var unit: Calendar.Component { summary.bucketSeconds >= 86_400 ? .day : .hour }

    var body: some View {
        Chart(summary.points) { point in
            BarMark(
                x: .value("Period", point.start, unit: unit),
                y: .value("Share of time", point.percent)
            )
            .foregroundStyle(by: .value("Availability", String(localized: point.series.label)))
        }
        .chartForegroundStyleScale(
            domain: AvailabilitySummary.Point.Series.allCases.map { String(localized: $0.label) },
            range: AvailabilitySummary.Point.Series.allCases.map(\.color)
        )
        .chartYScale(domain: 0...100)
        .chartYAxis {
            AxisMarks(position: .trailing, values: [0, 50, 100]) { value in
                AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5))
                AxisValueLabel {
                    if let percent = value.as(Double.self) {
                        Text((percent / 100).formatted(.percent))
                    }
                }
            }
        }
        .chartXAxis {
            AxisMarks(values: .automatic(desiredCount: summary.window == .day ? 4 : 5)) { _ in
                AxisValueLabel(format: unit == .day ? .dateTime.month(.abbreviated).day() : .dateTime.hour())
            }
        }
        .chartLegend(position: .bottom, alignment: .leading, spacing: 10)
        .accessibilityChartDescriptor(self)
    }
}

extension AvailabilityChart: AXChartDescriptorRepresentable {
    func makeChartDescriptor() -> AXChartDescriptor {
        let starts = Array(Set(summary.points.map(\.start))).sorted()
        let format: Date.FormatStyle = unit == .day ? .dateTime.month().day() : .dateTime.month().day().hour()
        let xAxis = AXCategoricalDataAxisDescriptor(
            title: String(localized: "Period"),
            categoryOrder: starts.map { $0.formatted(format) }
        )
        let yAxis = AXNumericDataAxisDescriptor(
            title: String(localized: "Share of time"),
            range: 0...100,
            gridlinePositions: [0, 50, 100]
        ) { value in (value / 100).formatted(.percent) }
        let series = AvailabilitySummary.Point.Series.allCases.map { state in
            AXDataSeriesDescriptor(
                name: String(localized: state.label),
                isContinuous: false,
                dataPoints: summary.points.filter { $0.series == state }.map {
                    AXDataPoint(x: $0.start.formatted(format), y: $0.percent)
                }
            )
        }
        var lowest: String?
        if let low = summary.lowestBucket {
            lowest = String(localized: "Lowest availability: \((low.up / 100).formatted(.percent)) on \(low.start.formatted(format)).")
        }
        return AXChartDescriptor(
            title: String(localized: "Fleet availability, \(String(localized: summary.window.label))"),
            summary: lowest,
            xAxis: xAxis,
            yAxis: yAxis,
            additionalAxes: [],
            series: series
        )
    }
}
