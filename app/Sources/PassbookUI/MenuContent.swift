import PassbookKit
import SwiftUI

/// What the menu bar icon opens: whether passbook answers, and a way to quit. No amounts, since
/// others can see it.
public struct MenuContent: View {
    @Environment(AppModel.self) private var model

    public init() {}

    public var body: some View {
        status("API", isActive: model.apiIsActive)
        status("MCP", isActive: model.mcpIsActive)
        Divider()
        Button("Quit passbook") { NSApp.terminate(nil) }.keyboardShortcut("q")
    }

    private func status(_ name: String, isActive: Bool) -> some View {
        Label {
            Text(isActive ? "\(name) active" : "\(name) off")
        } icon: {
            Image(systemName: isActive ? "checkmark.circle.fill" : "circle")
        }
        .labelStyle(.titleAndIcon)
    }
}

/// The mark, with a dot when something is wrong.
public struct MenuIcon: View {
    @Environment(AppModel.self) private var model

    public init() {}

    public var body: some View {
        Image(nsImage: BookMark.menuImage(dot: model.problem != nil))
            .accessibilityLabel(model.problem.map { Text($0.title) } ?? Text(verbatim: "passbook"))
    }
}
