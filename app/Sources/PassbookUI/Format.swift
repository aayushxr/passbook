import Foundation
import PassbookKit

/// SwiftUI has a type of this name too. In this module it is always the bank's.
typealias Transaction = PassbookKit.Transaction

extension Decimal {
    /// `QAR 1,204.50`. `signed` puts a plus before money in as well.
    func money(_ currency: String, signed: Bool = false) -> String {
        formatted(
            .currency(code: currency).presentation(.isoCode)
                .sign(strategy: signed ? .always() : .automatic))
    }
}

/// `YYYY-MM-DD` or `YYYY-MM` as a date, for formatting in UTC.
func day(_ text: String) -> Date {
    let parts = text.split(separator: "-").compactMap { Int($0) }
    guard parts.count >= 2 else { return .distantPast }
    return utc.date(
        from: DateComponents(year: parts[0], month: parts[1], day: parts.count > 2 ? parts[2] : 1)) ?? .distantPast
}

private let utc: Calendar = {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .gmt
    return calendar
}()

func dayText(_ text: String) -> String {
    day(text).formatted(Date.FormatStyle(timeZone: .gmt).day().month(.wide).year())
}

func monthText(_ text: String, year: Bool = false) -> String {
    let style = Date.FormatStyle(timeZone: .gmt).month(.wide)
    return day(text).formatted(year ? style.year() : style)
}

func periodText(_ start: String, _ end: String) -> String {
    let style = Date.IntervalFormatStyle(timeZone: .gmt).day().month(.wide).year()
    return start == end ? dayText(start) : (day(start)..<day(end)).formatted(style)
}

/// A count with its noun in the right form.
func counted(_ text: LocalizedStringResource) -> String {
    String(AttributedString(localized: text).characters)
}

func kindName(_ kind: String) -> LocalizedStringResource {
    switch kind {
    case "purchase": "Purchase"
    case "cash_withdrawal": "Cash withdrawal"
    case "transfer_out": "Transfer out"
    case "transfer_in": "Transfer in"
    case "salary": "Salary"
    case "refund": "Refund"
    case "fee": "Fee"
    case "card_payment": "Card payment"
    case "gap": "Gap"
    case "credit": "Money in"
    default: "Money out"
    }
}

func bankName(_ id: String, in overview: Overview?) -> String {
    id == "qnb" ? "QNB" : overview?.status.packs.first { $0.id == id }?.name ?? id
}

extension Transaction {
    var title: String {
        merchant ?? counterparty ?? statementName ?? String(localized: kindName(kind))
    }

    var symbol: String {
        switch kind {
        case "purchase": "bag"
        case "cash_withdrawal": "banknote"
        case "card_payment": "creditcard"
        case "gap": "questionmark.circle"
        case "fee": "percent"
        case "refund": "arrow.uturn.backward"
        default: isMoneyIn ? "arrow.down.left" : "arrow.up.right"
        }
    }

    var note: LocalizedStringResource? {
        if possibleDuplicate { return "Maybe twice" }
        return switch status {
        case "pending": "Pending"
        case "declined": "Declined"
        case "not_on_statement": "Never charged"
        default: nil
        }
    }

    /// Money that did not move after all.
    var isVoid: Bool { status == "declined" || status == "not_on_statement" }
    /// A statement line with no time is kept at the start of its day.
    var hasTime: Bool { source != "statement" && kind != "gap" }
}

extension AccountGroup {
    var name: String { accounts.map(\.name).formatted(.list(type: .and)) }
}
