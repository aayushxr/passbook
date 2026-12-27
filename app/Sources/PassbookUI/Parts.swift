import PassbookKit
import SwiftUI

struct Badge: View {
    let text: LocalizedStringResource
    var color: Color = .secondary

    var body: some View {
        Text(text).font(.caption).foregroundStyle(color)
            .padding(.horizontal, 7).padding(.vertical, 2)
            .background(color.opacity(0.12), in: .capsule)
    }
}

/// Two lines of text, and something at the end.
struct TwoLines<Trailing: View>: View {
    let title: Text
    let detail: Text
    @ViewBuilder var trailing: Trailing

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                title
                detail.font(.callout).foregroundStyle(.secondary)
            }
            Spacer()
            trailing
        }
        .padding(.vertical, 2)
    }
}

struct TransactionRow: View {
    @Environment(AppModel.self) private var model
    let row: Transaction
    var compact = false

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: row.symbol).foregroundStyle(.secondary).frame(width: 20)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(row.title).lineLimit(1)
                if !compact {
                    Text(detail).font(.callout).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            Spacer(minLength: 8)
            if let note = row.note, !compact {
                Badge(text: note, color: row.isVoid || row.possibleDuplicate ? .orange : .secondary)
            }
            Text(model.money(row.signedAmount, row.currency, signed: row.isMoneyIn))
                .monospacedDigit()
                .foregroundStyle(row.isMoneyIn ? AnyShapeStyle(.tint) : AnyShapeStyle(.primary))
                .strikethrough(row.isVoid)
        }
        .padding(.vertical, compact ? 0 : 3)
        .accessibilityElement(children: .combine)
    }

    private var detail: String {
        var parts: [String] = []
        let kind = String(localized: kindName(row.kind))
        if kind != row.title { parts.append(kind) }
        if let account = model.accountName(row.accountId) { parts.append(account) }
        if row.hasTime {
            var style = Date.FormatStyle(timeZone: model.timezone)
            style = style.hour().minute()
            parts.append(row.occurredAt.formatted(style))
        }
        return parts.joined(separator: " · ")
    }
}

struct AccountRow: View {
    @Environment(AppModel.self) private var model
    let group: AccountGroup

    var body: some View {
        let account = group.first
        HStack(spacing: 12) {
            Image(systemName: account.isCard ? "creditcard" : "building.columns")
                .foregroundStyle(.tint).frame(width: 24).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(group.name)
                Text(detail).font(.callout).foregroundStyle(.secondary)
            }
            Spacer()
            VStack(alignment: .trailing, spacing: 2) {
                Text(amount(account)).font(.title3).monospacedDigit()
                Text(caption(account)).font(.callout).foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }

    private var detail: String {
        let bank = bankName(group.first.bank, in: model.overview)
        if group.accounts.count > 1 { return String(localized: "\(bank), one shared limit") }
        return group.first.nickname == nil ? bank : "\(bank) \(group.first.label)"
    }

    private func amount(_ account: Account) -> String {
        let value = account.isCard ? account.availableCredit : account.balance
        return value == nil ? String(localized: "Not known yet") : model.money(value, account.currency)
    }

    private func caption(_ account: Account) -> String {
        if account.isCard {
            if let outstanding = account.outstanding {
                return String(localized: "Available, \(model.money(outstanding, account.currency)) owed")
            }
            return String(localized: "Available credit")
        }
        return account.balanceAt?.formatted(.relative(presentation: .named)) ?? ""
    }
}

/// Copies something, and says so for a moment.
struct CopyButton: View {
    var title: LocalizedStringResource = "Copy"
    let value: () async -> String?
    @State private var copied = false

    var body: some View {
        Button {
            Task {
                guard let text = await value() else { return }
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(text, forType: .string)
                copied = true
                try? await Task.sleep(for: .seconds(2))
                copied = false
            }
        } label: {
            Text(copied ? "Copied" : title)
        }
    }
}
