import Foundation
import PassbookKit

/// SwiftUI has a type of this name too. In this module it is always the bank's.
typealias Transaction = PassbookKit.Transaction
typealias Category = PassbookKit.Category

extension Decimal {
    /// `QAR 1,204.50`. `signed` puts a plus before money in as well.
    func money(_ currency: String, signed: Bool = false) -> String {
        formatted(
            .currency(code: currency).presentation(.isoCode)
                .sign(strategy: signed ? .always() : .automatic))
    }
}

/// How many digits a currency has after the point: two for QAR, three for KWD.
func minorDigits(_ currency: String) -> Int {
    let formatter = NumberFormatter()
    formatter.numberStyle = .currency
    formatter.currencyCode = currency
    return formatter.maximumFractionDigits
}

/// Banks print names in capitals. This sets them as a person would, and leaves alone a name that
/// has small letters already, and initials.
func readable(_ name: String) -> String {
    guard name == name.uppercased() else { return name }
    let initials = ["ATM", "POS", "USA", "UAE", "UK"]
    func set(_ word: Substring) -> String {
        // An address has a point inside, an abbreviation at its end.
        let plain = word.hasSuffix(".") ? word.dropLast() : word
        let isInitials = initials.contains(String(plain)) || !plain.contains { "AEIOUY".contains($0) }
        guard plain.allSatisfy({ $0.isLetter || $0 == "'" }), !isInitials else { return String(word) }
        return word.prefix(1) + word.dropFirst().lowercased()
    }
    let words = name.split(separator: " ").enumerated().map { place, word in
        if place > 0, ["OF", "AND", "FOR", "THE"].contains(word) { return word.lowercased() }
        return word.split(separator: "-", omittingEmptySubsequences: false).map(set).joined(separator: "-")
    }
    return words.joined(separator: " ")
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
        (merchant ?? counterparty ?? statementName).map(readable) ?? String(localized: kindName(kind))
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

    /// What is unusual about it.
    var remark: LocalizedStringResource? {
        if possibleDuplicate { return "Maybe twice" }
        if source == "manual" { return "Named by you" }
        return switch status {
        case "pending": "Pending"
        case "declined": "Declined"
        case "not_on_statement": "Never charged"
        case "inferred" where kind != "gap": "No text"
        default: nil
        }
    }

    /// Nobody knows what a gap was, and money that stays with the user was spent on nothing.
    var canHaveCategory: Bool {
        status != "inferred" && status != "declined" && !self.internal && kind != "card_payment"
    }

    /// Money that did not move after all.
    var isVoid: Bool { status == "declined" || status == "not_on_statement" }
    /// A statement line with no time is kept at the start of its day.
    var hasTime: Bool { source != "statement" && source != "manual" && status != "inferred" }
}

extension AccountGroup {
    var name: String { accounts.map(\.name).formatted(.list(type: .and)) }
}
