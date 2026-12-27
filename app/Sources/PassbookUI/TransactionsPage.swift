import PassbookKit
import SwiftUI

struct TransactionsPage: View {
    @Environment(AppModel.self) private var model
    @State private var rows: [Transaction] = []
    @State private var next: String?
    @State private var search = ""
    @State private var picked: String?
    @State private var error: String?
    @State private var hasLoaded = false

    /// Loads again when any of these change.
    private struct Query: Equatable {
        let search: String
        let filter: TransactionFilter
        let revision: Int
    }
    private var query: Query {
        Query(search: search, filter: model.filter, revision: model.revision)
    }

    var body: some View {
        List(selection: $picked) {
            ForEach(days, id: \.day) { day in
                Section {
                    ForEach(day.rows) { row in
                        TransactionRow(row: row).tag(row.id)
                            .task { if row.id == rows.last?.id { await loadMore() } }
                    }
                } header: {
                    Text(heading(day.day))
                }
            }
        }
        .listStyle(.inset)
        .overlay {
            if let error {
                ContentUnavailableView("Could not load", systemImage: "exclamationmark.triangle", description: Text(error))
            } else if hasLoaded, rows.isEmpty {
                ContentUnavailableView("Nothing here", systemImage: "tray", description: Text("No transaction fits."))
            }
        }
        .searchable(text: $search, prompt: Text("Shop or person"))
        .toolbar { ToolbarItem { FilterMenu() } }
        .inspector(isPresented: .constant(true)) {
            Group {
                if let picked {
                    TransactionDetail(id: picked).id(picked)
                } else {
                    Text("Choose a transaction").foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .inspectorColumnWidth(min: 240, ideal: 280, max: 360)
        }
        .task(id: query) {
            // Wait for a pause in the typing.
            if hasLoaded, !search.isEmpty { try? await Task.sleep(for: .milliseconds(250)) }
            if !Task.isCancelled { await load() }
        }
    }

    private func params(cursor: String?) -> [String: JSONValue] {
        var params = model.filter.params
        params["limit"] = 100
        let text = search.trimmingCharacters(in: .whitespaces)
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

    private var days: [(day: Date, rows: [Transaction])] {
        var calendar = Calendar.current
        calendar.timeZone = model.timezone
        var days: [(day: Date, rows: [Transaction])] = []
        for row in rows {
            let day = calendar.startOfDay(for: row.occurredAt)
            if days.last?.day == day { days[days.count - 1].rows.append(row) } else { days.append((day, [row])) }
        }
        return days
    }

    private func heading(_ day: Date) -> String {
        var calendar = Calendar.current
        calendar.timeZone = model.timezone
        if calendar.isDateInToday(day) { return String(localized: "Today") }
        if calendar.isDateInYesterday(day) { return String(localized: "Yesterday") }
        let style = Date.FormatStyle(timeZone: model.timezone).day().month(.wide)
        let sameYear = calendar.isDate(day, equalTo: .now, toGranularity: .year)
        return day.formatted(sameYear ? style : style.year())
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
                if row.kind == "gap" { gap(row) } else { facts(row) }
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

    private func gap(_ row: Transaction) -> some View {
        Section {
            if let start = row.windowStart { LabeledContent("After", value: time(start)) }
            LabeledContent("Before", value: time(row.occurredAt))
            Text("Money moved between these two texts and no text said why. A statement would.")
                .font(.callout).foregroundStyle(.secondary)
        }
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
        return model.money(row.amount, row.currency)
    }

    private func summary(_ row: Transaction) -> String {
        let kind = String(localized: kindName(row.kind))
        if let note = row.note, row.isVoid { return "\(kind), \(String(localized: note).lowercased())" }
        if row.approximate { return String(localized: "\(kind), the final amount can differ") }
        return row.spending ? String(localized: "\(kind), counted as spending") : kind
    }

    private func time(_ date: Date) -> String {
        date.formatted(Date.FormatStyle(timeZone: model.timezone).day().month(.abbreviated).year().hour().minute())
    }
}
