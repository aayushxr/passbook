import PassbookKit
import SwiftUI

/// Asks what a gap was: something of its own, or part of a purchase.
struct GapForm: View {
    @Environment(AppModel.self) private var model
    let gap: Transaction
    @State private var kind: String
    @State private var name = ""
    @State private var date: Date
    @State private var purchases: [Transaction] = []
    @State private var showsAll = false
    @State private var isSaving = false

    init(gap: Transaction) {
        self.gap = gap
        _kind = State(initialValue: gap.isMoneyIn ? "refund" : "purchase")
        _date = State(initialValue: gap.occurredAt)
    }

    private var kinds: [String] {
        gap.isMoneyIn
            ? ["refund", "transfer_in", "salary", "credit", "card_payment"]
            : ["purchase", "cash_withdrawal", "transfer_out", "fee", "card_payment"]
    }
    private var window: ClosedRange<Date> { min(gap.windowStart ?? gap.occurredAt, gap.occurredAt)...gap.occurredAt }
    private var calendar: Calendar {
        var calendar = Calendar.current
        calendar.timeZone = model.timezone
        return calendar
    }

    var body: some View {
        Section("What was it?") {
            Picker("Kind", selection: $kind) {
                ForEach(kinds, id: \.self) { Text(kindName($0)).tag($0) }
            }
            .task(id: gap.id) {
                let found: GapPurchases? = try? await model.client.call("gap.purchases", ["id": .string(gap.id)])
                purchases = found?.purchases ?? []
            }
            TextField("Name", text: $name, prompt: Text("Shop or person"))
            if !calendar.isDate(window.lowerBound, inSameDayAs: window.upperBound) {
                DatePicker("Day", selection: $date, in: window, displayedComponents: .date)
                    .environment(\.timeZone, model.timezone).environment(\.calendar, calendar)
            }
            Button("Save") {
                Task { await save { await model.nameGap(gap, kind: kind, name: name, date: date) } }
            }
            .disabled(isSaving)
        }
        if !purchases.isEmpty {
            Section {
                ForEach(showsAll ? purchases : Array(purchases.prefix(5))) { purchase in
                    Button {
                        Task { await save { await model.addGap(gap, to: purchase) } }
                    } label: {
                        HStack(alignment: .firstTextBaseline) {
                            VStack(alignment: .leading, spacing: 1) {
                                Text(purchase.title).lineLimit(1)
                                Text(time(purchase.occurredAt)).font(.callout).foregroundStyle(.secondary)
                            }
                            Spacer(minLength: 8)
                            Text(model.money(purchase.amount, purchase.currency)).monospacedDigit()
                                .foregroundStyle(.secondary)
                        }
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .disabled(isSaving)
                }
                if !showsAll, purchases.count > 5 { Button("Show more") { showsAll = true } }
            } header: {
                Text("Or add it to a purchase")
            } footer: {
                Text(gap.isMoneyIn
                    ? "The purchase gets smaller by this amount, as when part of it was given back."
                    : "The purchase gets larger by this amount, as with a tip or a final price.")
            }
        }
    }

    private func save(_ work: () async -> Void) async {
        isSaving = true
        await work()
        isSaving = false
    }

    private func time(_ date: Date) -> String {
        date.formatted(Date.FormatStyle(timeZone: model.timezone).day().month(.abbreviated).hour().minute())
    }
}
