import PassbookKit
import SwiftUI

// The look of a printed bank book: pages with a spine, ruled lines, figures in columns.

/// One figure. The currency is small, because on most screens it is the same for all of them.
struct Figure: View {
    @Environment(AppModel.self) private var model
    let amount: Decimal?
    let currency: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(verbatim: currency).font(.callout.weight(.medium)).foregroundStyle(.secondary)
            Text(model.digits(amount, currency))
                .font(.system(size: 32, weight: .semibold)).tracking(-0.6).monospacedDigit()
                .contentTransition(.numericText())
        }
        .lineLimit(1).minimumScaleFactor(0.6)
        .animation(.smooth(duration: 0.35), value: amount)
        .animation(.smooth(duration: 0.35), value: model.hideAmounts)
        .accessibilityElement(children: .combine)
    }
}

/// A figure in a column, as the bank's printer sets it.
struct Printed: View {
    @Environment(AppModel.self) private var model
    let amount: Decimal?
    let currency: String

    var body: some View {
        Text(text).font(.system(.body, design: .monospaced)).lineLimit(1).minimumScaleFactor(0.7)
    }

    private var text: String {
        let digits = model.digits(amount, currency)
        return currency == model.mainCurrency ? digits : "\(currency) \(digits)"
    }
}

/// Two pages side by side with a spine between them, or one below the other in a narrow window.
struct OpenBook<Left: View, Right: View>: View {
    @Environment(\.colorScheme) private var scheme
    @ViewBuilder var left: Left
    @ViewBuilder var right: Right

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .top, spacing: 0) {
                page(left).frame(minWidth: 320, maxWidth: .infinity)
                page(right).frame(minWidth: 320, maxWidth: .infinity)
            }
            .fixedSize(horizontal: false, vertical: true)
            .overlay { spine }
            VStack(spacing: 0) {
                page(left)
                Divider()
                page(right)
            }
        }
        .background(Color(nsColor: .textBackgroundColor))
        .clipShape(.rect(cornerRadius: 14))
        .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(.separator) }
        .shadow(color: .black.opacity(scheme == .dark ? 0.4 : 0.08), radius: 14, y: 5)
    }

    private func page(_ content: some View) -> some View {
        VStack(alignment: .leading, spacing: 0) { content }
            .padding(28).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    /// The pages curve into the fold.
    private var spine: some View {
        let ink = Color.black.opacity(scheme == .dark ? 0.45 : 0.1)
        return HStack(spacing: 0) {
            LinearGradient(colors: [.clear, ink], startPoint: .leading, endPoint: .trailing)
            LinearGradient(colors: [ink.opacity(0.6), .clear], startPoint: .leading, endPoint: .trailing)
        }
        .frame(width: 44).allowsHitTesting(false).accessibilityHidden(true)
    }
}

/// A ruled line of the book that leads somewhere. It answers the press itself, not the release.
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
