import PassbookKit
import SwiftUI

struct TransactionsPage: View {
    @Environment(AppModel.self) private var model
    @State private var rows: [Transaction] = []
    @State private var next: String?
    @State private var error: String?
    @State private var hasLoaded = false
    @State private var width: CGFloat = 0

    /// Loads again when any of these change.
    private struct Query: Equatable {
        let search: String
        let filter: TransactionFilter
        let revision: Int
    }
    private var query: Query {
        Query(search: model.search, filter: model.filter, revision: model.revision)
    }

    var body: some View {
        @Bindable var model = model
        let columns = LedgerColumns(width: width)
        List(selection: $model.picked) {
            ForEach(months, id: \.month) { month in
                Section {
                    ForEach(month.entries, id: \.row.id) { entry in
                        LedgerRow(row: entry.row, date: entry.date, columns: columns).tag(entry.row.id)
                            .task { if entry.row.id == lastShown { await loadMore() } }
                    }
                } header: {
                    LedgerHeader(month: month.month, columns: columns)
                }
            }
        }
        .listStyle(.inset)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .overlay {
            if let error {
                ContentUnavailableView("Could not load", systemImage: "exclamationmark.triangle", description: Text(error))
            } else if hasLoaded, rows.isEmpty {
                ContentUnavailableView {
                    Label("Nothing here", systemImage: "tray")
                } description: {
                    Text("No transaction fits.")
                } actions: {
                    if model.filter.isActive || !model.search.isEmpty {
                        Button("Show everything") { model.showTransactions() }
                    }
                }
            }
        }
        .searchable(text: $model.search, prompt: Text("Shop, person or note"))
        .toolbar { ToolbarItem { FilterMenu() } }
        .inspector(isPresented: Binding { model.picked != nil } set: { if !$0 { model.picked = nil } }) {
            Group {
                if let picked = model.picked { TransactionDetail(id: picked).id(picked) }
            }
            .inspectorColumnWidth(min: 240, ideal: 280, max: 360)
        }
        .onKeyPress(.escape) {
            guard model.picked != nil else { return .ignored }
            model.picked = nil
            return .handled
        }
        .task(id: query) {
            // Wait for a pause in the typing.
            if hasLoaded, !model.search.isEmpty { try? await Task.sleep(for: .milliseconds(250)) }
            if !Task.isCancelled { await load() }
        }
    }

    private func params(cursor: String?) -> [String: JSONValue] {
        var params = model.filter.params
        params["limit"] = 100
        let text = model.search.trimmingCharacters(in: .whitespaces)
        if !text.isEmpty { params["query"] = .string(text) }
        if let cursor { params["cursor"] = .string(cursor) }
        return params
    }

    private func load() async {
        do {
            let page: TransactionPage = try await model.client.call("transactions", params(cursor: nil))
            guard !Task.isCancelled else { return }
            rows = page.transactions
            next = page.nextCursor
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
        hasLoaded = true
    }

    private func loadMore() async {
        guard let cursor = next else { return }
        next = nil
        let asked = query
        guard let page: TransactionPage = try? await model.client.call("transactions", params(cursor: cursor)),
            asked == query
        else { return }
        rows += page.transactions
        next = page.nextCursor
    }

    private var lastShown: String? { rows.withFeesOnTransfers.last?.id }

    private struct Entry {
        let row: Transaction
        /// Only on the first line of a day, as in a bank book.
        let date: Date?
    }

    private var months: [(month: Date, entries: [Entry])] {
        var calendar = Calendar.current
        calendar.timeZone = model.timezone
        var months: [(month: Date, entries: [Entry])] = []
        var lastDay: Date?
        for row in rows.withFeesOnTransfers {
            let day = calendar.startOfDay(for: row.occurredAt)
            let month = calendar.dateInterval(of: .month, for: day)?.start ?? day
            if months.last?.month != month { months.append((month, [])) }
            months[months.count - 1].entries.append(Entry(row: row, date: day == lastDay ? nil : day))
            lastDay = day
        }
        return months
    }
}

/// The widths that the heading and every line share.
struct LedgerColumns {
    let width: CGFloat
    var showsBalance: Bool { width >= 640 }
    let date: CGFloat = 52
    let amount: CGFloat = 104
}

private struct LedgerHeader: View {
    @Environment(AppModel.self) private var model
    let month: Date
    let columns: LedgerColumns

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(month.formatted(Date.FormatStyle(timeZone: model.timezone).month(.wide).year()))
                .font(.headline).foregroundStyle(.primary)
            Spacer()
            Text("Out").frame(width: columns.amount, alignment: .trailing)
            Text("In").frame(width: columns.amount, alignment: .trailing)
            if columns.showsBalance { Text("Balance").frame(width: columns.amount, alignment: .trailing) }
        }
        .font(.callout).foregroundStyle(.secondary).padding(.vertical, 4)
    }
}

private struct LedgerRow: View {
    @Environment(AppModel.self) private var model
    let row: Transaction
    let date: Date?
    let columns: LedgerColumns

    private var isGap: Bool { row.kind == "gap" }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(date.map(dayText) ?? "")
                .font(.system(.body, design: .monospaced)).foregroundStyle(.secondary)
                .frame(width: columns.date, alignment: .leading)
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 8) {
                    Text(isGap ? String(localized: "No text for this") : row.title).lineLimit(1)
                        .strikethrough(row.isVoid)
                    if let remark = row.remark {
                        Badge(text: remark, color: row.isVoid || row.possibleDuplicate ? .orange : .secondary)
                            .fixedSize()
                    }
                }
                Text(detail).font(.callout).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer(minLength: 0)
            column(row.isMoneyIn ? nil : row.amount, row.currency).strikethrough(row.isVoid)
            column(row.isMoneyIn ? row.amount : nil, row.currency).strikethrough(row.isVoid).foregroundStyle(.tint)
            if columns.showsBalance {
                column(isGap ? nil : row.balance, row.balanceCurrency ?? row.currency).foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, isGap ? 9 : 4)
        .background {
            if isGap {
                Hatching().clipShape(.rect(cornerRadius: 6))
                    .overlay {
                        RoundedRectangle(cornerRadius: 6)
                            .strokeBorder(.orange.opacity(0.6), style: StrokeStyle(lineWidth: 1, dash: [4, 3]))
                    }
                    .padding(.leading, columns.date + 4).padding(.trailing, -8).padding(.vertical, 2)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(spoken)
    }

    /// Holds its place when it is empty, or the next column would slide into it.
    private func column(_ value: Decimal?, _ currency: String) -> some View {
        HStack(spacing: 0) {
            Spacer(minLength: 0)
            if let value { Printed(amount: value, currency: currency).fontDesign(.monospaced) }
        }
        .frame(width: columns.amount)
    }

    private func dayText(_ day: Date) -> String {
        day.formatted(Date.FormatStyle(timeZone: model.timezone).day(.twoDigits).month(.abbreviated))
    }

    private var detail: String {
        var parts: [String] = []
        let kind = String(localized: kindName(row.kind))
        // Most lines are purchases, so only the others say what they are.
        if !["purchase", "gap"].contains(row.kind), kind != row.title { parts.append(kind) }
        // A category that follows from the kind says the same thing twice.
        if row.categorySource != "kind", let category = model.categoryName(row.category) { parts.append(category) }
        if let account = model.accountName(row.accountId) { parts.append(account) }
        if row.hasTime {
            parts.append(row.occurredAt.formatted(Date.FormatStyle(timeZone: model.timezone).hour().minute()))
        }
        if let fee = row.feeAmount { parts.append(String(localized: "\(model.money(fee, row.currency)) fee")) }
        return parts.joined(separator: " · ")
    }

    /// The columns say in or out by their place, which a voice has to say in words.
    private var spoken: String {
        let amount = model.money(row.amount, row.currency)
        let money = row.isMoneyIn ? String(localized: "\(amount) in") : String(localized: "\(amount) out")
        let title = isGap ? String(localized: "No text for this") : row.title
        let note = row.remark.map { String(localized: $0) }
        return [dayText(row.occurredAt), title, money, note, detail].compactMap(\.self).joined(separator: ", ")
    }
}

struct FilterMenu: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var model = model
        Menu {
            Picker("Show", selection: $model.filter.show) {
                Text("Everything").tag(TransactionFilter.Show.all)
                Text("Spending").tag(TransactionFilter.Show.spending)
                Text("Money in").tag(TransactionFilter.Show.moneyIn)
                Text("Gaps").tag(TransactionFilter.Show.gaps)
                Text("Declined").tag(TransactionFilter.Show.declined)
            }
            .pickerStyle(.inline)
            Picker("Account", selection: $model.filter.accountId) {
                Text("All accounts").tag(String?.none)
                ForEach(model.overview?.accounts ?? []) { Text($0.name).tag(String?.some($0.id)) }
            }
            .pickerStyle(.inline)
            Picker("Category", selection: $model.filter.category) {
                Text("All categories").tag(String?.none)
                ForEach(model.categories.filter { !$0.hidden }) { Text($0.name).tag(String?.some($0.id)) }
                Divider()
                Text("No category").tag(String?.some(TransactionFilter.noCategory))
            }
            .pickerStyle(.menu)
        } label: {
            Label("Filter", systemImage: model.filter.isActive
                ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease")
        }
        .help("Filter")
    }
}

struct TransactionDetail: View {
    @Environment(AppModel.self) private var model
    let id: String
    @State private var row: Transaction?
    @State private var corrects = false
    @State private var error: String?

    var body: some View {
        Form {
            if let row {
                Section {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(row.title).font(.headline)
                        Text(model.money(row.signedAmount, row.currency, signed: row.isMoneyIn))
                            .font(.title).monospacedDigit().strikethrough(row.isVoid)
                        Text(summary(row)).font(.callout).foregroundStyle(.secondary)
                    }
                    .textSelection(.enabled)
                }
                if row.canHaveCategory { CategorySection(row: row) }
                Section("Note") {
                    SavingField(title: "Note", saved: row.note ?? "", prompt: String(localized: "What it was for")) {
                        await model.setNote(row, $0)
                    }
                    .labelsHidden()
                }
                if row.status == "inferred" || row.source == "manual" { gap(row) } else { facts(row) }
                if let text = row.messageText, !model.hideAmounts {
                    Section {
                        DisclosureGroup("Original text") {
                            Text(text).font(.callout).textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                }
            } else if let error {
                Text(error)
            }
        }
        .formStyle(.grouped)
        .task(id: model.revision) {
            do {
                row = try await model.client.call("transaction", ["id": .string(id)])
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    @ViewBuilder private func gap(_ row: Transaction) -> some View {
        Section {
            if row.source == "manual" {
                LabeledContent("Day", value: row.occurredAt.formatted(
                    Date.FormatStyle(timeZone: model.timezone).day().month(.abbreviated).year()))
                if let account = model.accountName(row.accountId) { LabeledContent("Account", value: account) }
            } else {
                if let start = row.windowStart { LabeledContent("After", value: time(start)) }
                LabeledContent("Before", value: time(row.occurredAt))
            }
            Text(explanation(row)).font(.callout).foregroundStyle(.secondary)
            if row.source == "manual" {
                Button("Make it a gap again") { Task { await model.forgetGap(row) } }
            } else if row.kind == "card_payment", !corrects {
                Button("It was something else") { corrects = true }
            }
        }
        if row.status == "inferred", row.kind == "gap" || corrects { GapForm(gap: row) }
    }

    private func explanation(_ row: Transaction) -> LocalizedStringResource {
        if row.source == "manual" { return "No text told of this. You said what it was." }
        if row.kind == "card_payment" {
            return "No text said so, but the same amount left your account and reached your credit card."
        }
        return "Money moved between these two texts and no text said why."
    }

    @ViewBuilder private func facts(_ row: Transaction) -> some View {
        if row.source != "statement" {
            Section("From the text") {
                LabeledContent("Amount", value: textAmount(row))
                LabeledContent("Time", value: time(row.occurredAt))
                if let account = model.accountName(row.accountId) { LabeledContent("Account", value: account) }
                if let card = row.cardId { LabeledContent("Card", value: String(card.split(separator: ":").last ?? "")) }
                if let balance = row.balance, let currency = row.balanceCurrency {
                    LabeledContent("Balance after", value: model.money(balance, currency))
                }
                if row.source == "text", let reference = row.reference {
                    LabeledContent("Reference") { Text(reference).textSelection(.enabled) }
                }
            }
        }
        if let fee = row.feeAmount, let id = row.feeId {
            Section("Fee") {
                LabeledContent("Charged apart", value: model.money(fee, row.currency))
                LabeledContent("With the fee", value: model.money(row.amount.map { $0 + fee }, row.currency))
                Button("Show the fee") { model.picked = id }
            }
        }
        if let transfer = row.feeOf {
            Section("Fee") {
                Text("Your bank charged this for a transfer.").foregroundStyle(.secondary)
                Button("Show the transfer") { model.picked = transfer }
            }
        }
        if let added = row.addedAmount {
            Section("Added by you") {
                LabeledContent("From a gap", value: model.money(added, row.currency, signed: true))
                LabeledContent("Amount now", value: model.money(row.amount, row.currency))
                Button("Take it out again") { Task { await model.forgetGap(row) } }
            }
        }
        if row.source != "text" {
            Section("From the statement") {
                LabeledContent("Final amount", value: model.money(row.amount, row.currency))
                if let amount = row.foreignAmount, let currency = row.foreignCurrency {
                    LabeledContent("Paid in", value: model.money(amount, currency))
                }
                if let posted = row.postedOn { LabeledContent("Posted", value: dayText(posted)) }
                if row.source == "statement", let account = model.accountName(row.accountId) {
                    LabeledContent("Account", value: account)
                }
                if let name = row.statementName { LabeledContent("Name", value: name) }
                if let reference = row.reference {
                    LabeledContent("Reference") { Text(reference).textSelection(.enabled) }
                }
            }
        }
    }

    private func textAmount(_ row: Transaction) -> String {
        if let currency = row.textCurrency { return model.money(row.textAmount, currency) }
        return model.money(row.amount.map { $0 - (row.addedAmount ?? 0) }, row.currency)
    }

    private func summary(_ row: Transaction) -> String {
        let kind = String(localized: kindName(row.kind))
        if let remark = row.remark, row.isVoid {
            return "\(kind), \(String(localized: remark).lowercased())"
        }
        if row.approximate { return String(localized: "\(kind), the final amount can differ") }
        return row.spending ? String(localized: "\(kind), counted as spending") : kind
    }

    private func time(_ date: Date) -> String {
        date.formatted(Date.FormatStyle(timeZone: model.timezone).day().month(.abbreviated).year().hour().minute())
    }
}
