import PassbookKit
import SwiftUI

struct OverviewPage: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var model = model
        Form {
            if let overview = model.overview {
                NoticeSection(overview: overview)
                Section("Accounts") {
                    if overview.accounts.isEmpty {
                        Text("No account yet. passbook finds them in your bank's texts.")
                            .foregroundStyle(.secondary)
                    }
                    ForEach(AccountGroup.groups(of: overview.accounts)) { AccountRow(group: $0) }
                }
                Section {
                    if overview.spending.isEmpty {
                        Text("Nothing yet this month").foregroundStyle(.secondary)
                    }
                    ForEach(overview.spending, id: \.currency) { spending in
                        SpendingRows(spending: spending, overview: overview)
                    }
                } header: {
                    Text("Spent in \(monthText(overview.today))")
                }
            } else if let error = model.loadError {
                Label(error, systemImage: "exclamationmark.triangle")
            }
        }
        .formStyle(.grouped)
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
struct NoticeSection: View {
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
                Text("Import the \(monthText(month.month)) statement to close them.")
            ) {
                Button("Import…") { model.page = .statements }
            }
        }
    }

    private func notice(_ title: Text, _ detail: Text, @ViewBuilder button: () -> some View) -> some View {
        Section {
            HStack(spacing: 12) {
                Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.orange)
                    .accessibilityHidden(true)
                TwoLines(title: title, detail: detail, trailing: button)
            }
        }
    }
}

struct SpendingRows: View {
    @Environment(AppModel.self) private var model
    let spending: Overview.Spending
    let overview: Overview

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(model.money(spending.total, spending.currency))
                .font(.system(.largeTitle, weight: .semibold)).monospacedDigit()
            if let comparison { Text(comparison).foregroundStyle(.secondary) }
        }
        .padding(.vertical, 4)
        ForEach(spending.groups.prefix(5), id: \.key) { group in
            LabeledContent {
                Text(model.money(group.amount, spending.currency)).monospacedDigit().foregroundStyle(.primary)
            } label: {
                Text(group.key ?? String(localized: "No name"))
                Text("^[\(group.count) payment](inflect: true)")
            }
        }
    }

    private var comparison: String? {
        guard !model.hideAmounts,
            let before = overview.previous.first(where: { $0.currency == spending.currency })?.total
        else { return nil }
        let month = monthText(previousMonth(overview.today))
        let difference = spending.total - before
        if difference == 0 { return String(localized: "The same as by this day in \(month)") }
        let amount = abs(difference).money(spending.currency)
        return difference < 0
            ? String(localized: "\(amount) less than by this day in \(month)")
            : String(localized: "\(amount) more than by this day in \(month)")
    }
}

func previousMonth(_ today: String) -> String {
    let parts = today.split(separator: "-").compactMap { Int($0) }
    guard parts.count == 3 else { return today }
    return parts[1] == 1 ? "\(parts[0] - 1)-12" : "\(parts[0])-\(parts[1] - 1)"
}
