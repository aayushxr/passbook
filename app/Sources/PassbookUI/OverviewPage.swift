import PassbookKit
import SwiftUI

struct OverviewPage: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var model = model
        ScrollView {
            VStack(alignment: .leading, spacing: 36) {
                if let overview = model.overview {
                    Notice(overview: overview)
                    Spent(overview: overview)
                    Accounts()
                    Latest(rows: overview.recent.withFeesOnTransfers)
                } else if let error = model.loadError {
                    Label(error, systemImage: "exclamationmark.triangle")
                }
            }
            .padding(32).frame(maxWidth: 624).frame(maxWidth: .infinity)
        }
        .toolbar {
            ToolbarItem {
                Toggle(isOn: $model.hideAmounts) {
                    Label("Hide amounts", systemImage: model.hideAmounts ? "eye.slash" : "eye")
                }
                .help("Hide amounts")
            }
            ToolbarItem {
                Button {
                    Task { await model.checkNow() }
                } label: {
                    Label("Check for new texts", systemImage: "arrow.clockwise")
                }
                .disabled(model.isChecking).help("Check for new texts")
            }
        }
    }
}

/// The one thing most worth doing, if there is one.
private struct Notice: View {
    @Environment(AppModel.self) private var model
    let overview: Overview

    var body: some View {
        if let problem = model.problem {
            notice(Text(problem.title), Text("See Health for what to do.")) {
                Button("Open Health") { model.page = .health }
            }
        } else if let installed = model.installed, !installed.collector.ours {
            notice(
                Text("An older passbook is reading your texts"),
                Text("Let this app do it, so that there is only one to keep up to date.")
            ) {
                Button("Take over…") { model.isTakingOver = true }
            }
        } else if let month = overview.missing.first {
            let name = model.accountName(month.accountId) ?? month.accountId
            notice(
                Text(counted("^[\(month.gaps) gap](inflect: true) in \(name) in \(monthText(month.month))")),
                Text("Import the \(monthText(month.month)) statement to see where the money went.")
            ) {
                Button("Import…") { model.page = .statements }
            }
        }
    }

    private func notice(_ title: Text, _ detail: Text, @ViewBuilder button: () -> some View) -> some View {
        HStack(spacing: 12) {
            Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.orange).accessibilityHidden(true)
            TwoLines(title: title, detail: detail, trailing: button)
        }
    }
}

/// The month in one figure. The transactions behind it are a click away.
private struct Spent: View {
    @Environment(AppModel.self) private var model
    let overview: Overview

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Spent in \(monthText(overview.today))").foregroundStyle(.secondary)
            if let main {
                Figure(amount: main.total, currency: main.currency)
                if let comparison = comparison(main) {
                    Text(comparison).font(.callout).foregroundStyle(.secondary)
                }
                ForEach(overview.spending.filter { $0 != main }, id: \.currency) { other in
                    Text("And \(model.money(other.total, other.currency))")
                        .font(.callout).foregroundStyle(.secondary).monospacedDigit()
                }
            } else {
                Text("Nothing yet").font(.title2)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private var main: Overview.Spending? {
        overview.spending.first { $0.currency == model.mainCurrency } ?? overview.spending.first
    }

    private func comparison(_ spending: Overview.Spending) -> String? {
        guard !model.hideAmounts,
            let before = overview.previous.first(where: { $0.currency == spending.currency })?.total
        else { return nil }
        let month = monthText(previousMonth(overview.today))
        let difference = spending.total - before
        if difference == 0 { return String(localized: "The same as at this point in \(month)") }
        let amount = abs(difference).money(spending.currency)
        return difference < 0
            ? String(localized: "\(amount) less than at this point in \(month)")
            : String(localized: "\(amount) more than at this point in \(month)")
    }
}

/// A heading and lines with a rule between them.
private struct Lines<Rows: RandomAccessCollection, Line: View>: View where Rows.Element: Identifiable {
    let rows: Rows
    let open: (Rows.Element) -> Void
    @ViewBuilder let line: (Rows.Element) -> Line

    var body: some View {
        VStack(spacing: 0) {
            ForEach(rows) { row in
                Divider()
                Button { open(row) } label: { line(row).padding(.vertical, 9) }.buttonStyle(LineButtonStyle())
            }
        }
    }
}

private struct Accounts: View {
    @Environment(AppModel.self) private var model
    @State private var showsOlder = false

    var body: some View {
        let groups = model.accountGroups
        VStack(alignment: .leading, spacing: 10) {
            Text("Accounts").font(.headline).accessibilityAddTraits(.isHeader)
            if groups.current.isEmpty {
                Text("No account yet. passbook finds them in your bank's texts.").foregroundStyle(.secondary)
            }
            Lines(rows: showsOlder ? groups.current + groups.older : groups.current) { group in
                model.showTransactions(
                    TransactionFilter(accountId: group.accounts.count == 1 ? group.id : nil))
            } line: {
                AccountLine(group: $0)
            }
            if !groups.older.isEmpty {
                Button(showsOlder ? "Hide unused accounts" : "Show unused accounts") {
                    withAnimation(.smooth(duration: 0.3)) { showsOlder.toggle() }
                }
                .buttonStyle(.link).font(.callout)
            }
        }
    }
}

private struct AccountLine: View {
    let group: AccountGroup

    var body: some View {
        let account = group.first
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(group.name).lineLimit(1)
            Text(note(account)).font(.callout).foregroundStyle(.secondary).lineLimit(1)
            Spacer(minLength: 8)
            if let value = account.isCard ? account.availableCredit : account.balance {
                Printed(amount: value, currency: account.currency).fixedSize()
            } else {
                Text("Not known yet").foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
    }

    /// What the figure is, or how old it is once that matters.
    private func note(_ account: Account) -> String {
        if account.isCard { return String(localized: "available") }
        guard let at = account.balanceAt, at < .now.addingTimeInterval(-7 * 86_400) else { return "" }
        return at.formatted(.relative(presentation: .named))
    }
}

private struct Latest: View {
    @Environment(AppModel.self) private var model
    let rows: [Transaction]

    var body: some View {
        if !rows.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Text("Latest").font(.headline).accessibilityAddTraits(.isHeader)
                    Spacer()
                    Button("Show all") { model.showTransactions() }.buttonStyle(.link)
                }
                Lines(rows: rows) { model.showTransactions(picked: $0.id) } line: { ShortLine(row: $0) }
            }
        }
    }
}

/// A transaction in one line, for places that show only a few.
struct ShortLine: View {
    let row: Transaction

    var body: some View {
        HStack(spacing: 12) {
            Text(row.title).lineLimit(1).strikethrough(row.isVoid)
            Spacer(minLength: 8)
            HStack(spacing: 1) {
                if row.isMoneyIn { Text(verbatim: "+") }
                Printed(amount: row.amount, currency: row.currency).fixedSize()
            }
            .strikethrough(row.isVoid)
            .foregroundStyle(row.isMoneyIn ? AnyShapeStyle(.tint) : AnyShapeStyle(.primary))
        }
        .accessibilityElement(children: .combine)
    }
}

func previousMonth(_ today: String) -> String {
    let parts = today.split(separator: "-").compactMap { Int($0) }
    guard parts.count == 3 else { return today }
    return parts[1] == 1 ? "\(parts[0] - 1)-12" : "\(parts[0])-\(parts[1] - 1)"
}
