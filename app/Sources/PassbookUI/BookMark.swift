import AppKit
import PassbookKit
import SwiftUI

/// The passbook mark: an open bank book that is also a speech bubble. The same outline is in
/// `Resources/AppIcon.icon` and `docs/images`.
nonisolated struct BookMark: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        func point(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x, y: y) }
        path.move(to: point(494, 356))
        path.addCurve(to: point(260, 310), control1: point(434, 310), control2: point(340, 298))
        path.addQuadCurve(to: point(230, 346), control: point(230, 315))
        path.addLine(to: point(230, 736))
        path.addQuadCurve(to: point(254, 750), control: point(230, 768))
        path.addLine(to: point(362, 662))
        path.addCurve(to: point(494, 704), control1: point(420, 665), control2: point(465, 680))
        path.closeSubpath()
        path.move(to: point(530, 356))
        path.addCurve(to: point(764, 310), control1: point(590, 310), control2: point(684, 298))
        path.addQuadCurve(to: point(794, 346), control: point(794, 315))
        path.addLine(to: point(794, 628))
        path.addQuadCurve(to: point(764, 656), control: point(794, 658))
        path.addCurve(to: point(530, 704), control1: point(686, 649), control2: point(590, 658))
        path.closeSubpath()
        let box = path.boundingRect
        let scale = min(rect.width / box.width, rect.height / box.height)
        return path.applying(
            CGAffineTransform(translationX: rect.midX, y: rect.midY).scaledBy(x: scale, y: scale)
                .translatedBy(x: -box.midX, y: -box.midY))
    }

    /// For the menu bar, which colours it to suit. The dot means that something is wrong.
    static func menuImage(dot: Bool) -> NSImage {
        let image = NSImage(size: NSSize(width: dot ? 23 : 18, height: 16), flipped: true) { _ in
            NSColor.black.setFill()
            let mark = BookMark().path(in: CGRect(x: 0.5, y: 1, width: 17, height: 14))
            NSBezierPath(cgPath: mark.cgPath).fill()
            if dot { NSBezierPath(ovalIn: NSRect(x: 18.5, y: 1, width: 4.5, height: 4.5)).fill() }
            return true
        }
        image.isTemplate = true
        return image
    }
}

extension ShapeStyle where Self == LinearGradient {
    /// The colour of the cover. Only the mark has it: controls keep the user's accent colour.
    static var oxblood: LinearGradient {
        LinearGradient(
            colors: [Color(red: 0.651, green: 0.137, blue: 0.298), Color(red: 0.42, green: 0.059, blue: 0.18)],
            startPoint: .top, endPoint: .bottom)
    }
}

/// The app's icon, for the screens that greet the user.
struct Cover: View {
    var body: some View {
        RoundedRectangle(cornerRadius: 17, style: .continuous).fill(.oxblood)
            .overlay { BookMark().fill(.white).padding(14) }
            .frame(width: 76, height: 76)
            .accessibilityHidden(true)
    }
}
