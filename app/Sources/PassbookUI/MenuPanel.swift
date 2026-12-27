import PassbookKit
import SwiftUI

public struct MenuPanel: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openWindow) private var openWindow

    public init() {}

    public var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if model.isLocked {
                HStack {
                    Label("passbook is locked", systemImage: "lock")
                    Spacer()
                    Button("Unlock") { Task { await model.unlock() } }
                }
            } else if let overview = model.overview {
                content(overview)
            } else {
                Text(model.loadError ?? String(localized: "passbook is not set up yet")).foregroundStyle(.secondary)
            }
            Divider()
            HStack {
                Button("Open passbook") { open() }
                Spacer()
                if let run = model.overview?.status.lastRun {
                    Text("Checked \(run.startedAt.formatted(.relative(presentation: .named)))")
                        .font(.callout).foregroundStyle(.secondary)
                }
                Button("Quit", systemImage: "power") { NSApp.terminate(nil) }
                    .labelStyle(.iconOnly).buttonStyle(.borderless).help("Quit passbook")
            }
        }
        .padding(16).frame(width: 340)
        .task { await model.refresh() }
    }

    @ViewBuilder private func content(_ overview: Overview) -> some View {
        if let problem = model.problem {
            Label { Text(problem.title) } icon: { Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.orange) }
            Divider()
        }
        ForEach(AccountGroup.groups(of: overview.accounts)) { group in
            let account = group.first
            line(
                Text(group.name),
                (account.isCard ? account.availableCredit : account.balance).map { model.money($0, account.currency) } ?? "–")
        }
        Divider()
        ForEach(overview.spending, id: \.currency) { spending in
            line(Text("Spent in \(monthText(overview.today))"), model.money(spending.total, spending.currency))
                .fontWeight(.semibold)
        }
        if !overview.spending.isEmpty { Divider() }
        ForEach(overview.recent) { TransactionRow(row: $0, compact: true) }
    }

    private func line(_ title: Text, _ amount: String) -> some View {
        HStack {
            title.lineLimit(1)
            Spacer()
            Text(amount).monospacedDigit()
        }
    }

    private func open() {
        NSApp.setActivationPolicy(.regular)
        openWindow(id: "main")
        NSApp.activate()
    }
}

/// The book, with a dot when something is wrong. No amounts: others can see the menu bar.
public struct MenuIcon: View {
    @Environment(AppModel.self) private var model

    public init() {}

    public var body: some View {
        Image(systemName: model.problem == nil ? "book.closed" : "book.closed.fill")
            .accessibilityLabel(model.problem.map { Text($0.title) } ?? Text(verbatim: "passbook"))
        if model.problem != nil { Text(verbatim: "!") }
    }
}
