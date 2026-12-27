import PassbookKit
import SwiftUI

struct OverviewPage: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var model = model
        ScrollView {
            VStack(spacing: 20) {
                if let overview = model.overview {
                    Notice(overview: overview)
                    OpenBook {
                        AccountsPage(overview: overview)
                    } right: {
                        MonthPage(overview: overview)
                    }
                } else if let error = model.loadError {
                    Label(error, systemImage: "exclamationmark.triangle")
                }
            }
            .padding(24).frame(maxWidth: 1060).frame(maxWidth: .infinity)
        }
        .background(Color(nsColor: .windowBackgroundColor))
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
        .padding(.horizontal, 28)
    }
}

private struct PageHeading: View {
    let title: Text

    var body: some View {
        title.font(.headline).padding(.bottom, 14).accessibilityAddTraits(.isHeader)
    }
}

// MARK: Left page

private struct AccountsPage: View {
    @Environment(AppModel.self) private var model
    let overview: Overview

    var body: some View {
        PageHeading(title: Text("Accounts"))
        if overview.accounts.isEmpty {
            Text("No account yet. passbook finds them in your bank's texts.").foregroundStyle(.secondary)
        }
        VStack(alignment: .leading, spacing: 22) {
            ForEach(AccountGroup.groups(of: overview.accounts)) { group in
                Button {
                    let one = group.accounts.count == 1
                    model.showTransactions(TransactionFilter(accountId: one ? group.id : nil))
                } label: {
                    AccountEntry(group: group)
                }
                .buttonStyle(LineButtonStyle())
            }
        }
        if !overview.recent.isEmpty {
            PageHeading(title: Text("Latest")).padding(.top, 30)
            ForEach(overview.recent) { row in
                Divider()
                Button {
                    model.showTransactions(picked: row.id)
                } label: {
                    ShortLine(row: row).padding(.vertical, 8)
                }
                .buttonStyle(LineButtonStyle())
            }
        }
    }
}

private struct AccountEntry: View {
    @Environment(AppModel.self) private var model
    let group: AccountGroup

    var body: some View {
        let account = group.first
        VStack(alignment: .leading, spacing: 3) {
            Text(group.name).foregroundStyle(.secondary)
            if let value = account.isCard ? account.availableCredit : account.balance {
                Figure(amount: value, currency: account.currency)
            } else {
                Text("Not known yet").font(.title2)
            }
            if let limit = account.creditLimit, let owed = account.outstanding, limit > 0, !model.hideAmounts {
                LimitBar(used: min(1, max(0, NSDecimalNumber(decimal: owed / limit).doubleValue)))
                    .padding(.vertical, 4)
            }
            Text(caption(account)).font(.callout).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    private func caption(_ account: Account) -> String {
        if account.isCard {
            let shared = group.accounts.count > 1
            guard let owed = account.outstanding else {
                return shared ? String(localized: "Available on one shared limit") : String(localized: "Available")
            }
            let amount = model.money(owed, account.currency)
            return shared
                ? String(localized: "Available on one shared limit, \(amount) owed")
                : String(localized: "Available, \(amount) owed")
        }
        guard let at = account.balanceAt else { return "" }
        return String(localized: "Balance as of \(at.formatted(.relative(presentation: .named)))")
    }
}

/// How much of a card's limit is used.
private struct LimitBar: View {
    let used: Double

    var body: some View {
        Capsule().fill(.primary.opacity(0.09)).frame(height: 5)
            .overlay {
                GeometryReader { space in
                    Capsule().fill(.tint).frame(width: max(5, space.size.width * used))
                }
            }
            .accessibilityHidden(true)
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
                if row.isMoneyIn { Text(verbatim: "+").font(.system(.body, design: .monospaced)) }
                Printed(amount: row.amount, currency: row.currency).fixedSize()
            }
            .strikethrough(row.isVoid)
            .foregroundStyle(row.isMoneyIn ? AnyShapeStyle(.tint) : AnyShapeStyle(.primary))
        }
        .accessibilityElement(children: .combine)
    }
}

// MARK: Right page

private struct MonthPage: View {
    @Environment(AppModel.self) private var model
    let overview: Overview

    var body: some View {
        PageHeading(title: Text("Spent in \(monthText(overview.today))"))
        if overview.spending.isEmpty {
            Text("Nothing yet this month").foregroundStyle(.secondary)
        }
        VStack(alignment: .leading, spacing: 30) {
            ForEach(overview.spending, id: \.currency) { spending in
                VStack(alignment: .leading, spacing: 0) {
                    Figure(amount: spending.total, currency: spending.currency)
                    if let comparison = comparison(spending) {
                        Text(comparison).font(.callout).foregroundStyle(.secondary).padding(.top, 3)
                    }
                    VStack(spacing: 0) {
                        ForEach(spending.groups.prefix(8), id: \.key) { group in
                            Divider()
                            line(group, spending.currency)
                        }
                    }
                    .padding(.top, 18)
                }
            }
        }
    }

    private func line(_ group: Overview.Spending.Group, _ currency: String) -> some View {
        Button {
            model.showTransactions(TransactionFilter(show: .spending), search: group.key ?? "")
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(group.key.map(readable) ?? String(localized: "No name")).lineLimit(1)
                if group.count > 1 {
                    Text(verbatim: "×\(group.count)").font(.callout).foregroundStyle(.secondary)
                        .accessibilityLabel(Text("^[\(group.count) payment](inflect: true)"))
                }
                Spacer(minLength: 8)
                Printed(amount: group.amount, currency: currency).fixedSize()
            }
            .padding(.vertical, 8)
            .accessibilityElement(children: .combine)
        }
        .buttonStyle(LineButtonStyle())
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

func previousMonth(_ today: String) -> String {
    let parts = today.split(separator: "-").compactMap { Int($0) }
    guard parts.count == 3 else { return today }
    return parts[1] == 1 ? "\(parts[0] - 1)-12" : "\(parts[0])-\(parts[1] - 1)"
}
