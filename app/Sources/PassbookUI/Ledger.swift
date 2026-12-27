import PassbookKit
import SwiftUI

// Figures, and the lines they stand on.

/// One figure. The currency is small, because on most screens it is the same for all of them.
struct Figure: View {
    @Environment(AppModel.self) private var model
    let amount: Decimal?
    let currency: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(verbatim: currency).font(.callout.weight(.medium)).foregroundStyle(.secondary)
            Text(model.digits(amount, currency))
                .font(.system(size: 40, weight: .semibold)).tracking(-0.9).monospacedDigit()
                .contentTransition(.numericText())
        }
        .lineLimit(1).minimumScaleFactor(0.6)
        .animation(.smooth(duration: 0.35), value: amount)
        .animation(.smooth(duration: 0.35), value: model.hideAmounts)
        .accessibilityElement(children: .combine)
    }
}

/// A figure at the end of a line.
struct Printed: View {
    @Environment(AppModel.self) private var model
    let amount: Decimal?
    let currency: String

    var body: some View {
        Text(text).monospacedDigit().lineLimit(1).minimumScaleFactor(0.7)
    }

    private var text: String {
        let digits = model.digits(amount, currency)
        return currency == model.mainCurrency ? digits : "\(currency) \(digits)"
    }
}

/// A line that leads somewhere. It answers the press itself, not the release.
struct LineButtonStyle: ButtonStyle {
    @State private var isHovering = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .contentShape(.rect)
            .background {
                RoundedRectangle(cornerRadius: 6)
                    .fill(.primary.opacity(configuration.isPressed ? 0.1 : isHovering ? 0.05 : 0))
                    .padding(.horizontal, -8)
            }
            .onHover { isHovering = $0 }
    }
}

/// The part of the page the bank left out.
struct Hatching: View {
    var body: some View {
        Canvas { context, size in
            var lines = Path()
            for x in stride(from: -size.height, to: size.width, by: 7) {
                lines.move(to: CGPoint(x: x, y: size.height))
                lines.addLine(to: CGPoint(x: x + size.height, y: 0))
            }
            context.stroke(lines, with: .color(.orange.opacity(0.28)), lineWidth: 1)
        }
        .accessibilityHidden(true)
    }
}
