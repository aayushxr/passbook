import Foundation

// What `passbook app` answers. The names are those of SPEC 12 and 19.2.

public struct Installed: Decodable, Sendable, Equatable {
    public enum Access: String, Decodable, Sendable { case ok, denied, missing }
    public struct Program: Decodable, Sendable, Equatable {
        public let program: String?
        public let ours: Bool
    }
    public struct Server: Decodable, Sendable, Equatable {
        public let program: String?
        public let ours: Bool
        public let running: Bool
        public let port: Int
    }
    public struct Sharing: Decodable, Sendable, Equatable {
        public let mode: SharingMode
        public let url: String
    }
    public struct Command: Decodable, Sendable, Equatable {
        public let path: String
        public let exists: Bool
        public let ours: Bool
    }
    public struct ClaudeCode: Decodable, Sendable, Equatable {
        public let installed: Bool
        public let connected: Bool
        public let ours: Bool
    }

    public let version: String
    public let ledger: Bool
    public let ledgerFile: String
    public let messages: Access
    public let collector: Program
    public let server: Server
    public let sharing: Sharing?
    public let command: Command
    public let claudeCode: ClaudeCode
}

public enum SharingMode: String, Decodable, Sendable, CaseIterable {
    case off, tailscale, funnel, cloudflare
}

public struct Money: Decodable, Sendable, Equatable {
    public let currency: String
    public let amount: Decimal
}

public struct Account: Decodable, Sendable, Equatable, Identifiable {
    public let id: String
    public let bank: String
    public let label: String
    public let kind: String
    public let nickname: String?
    public let currency: String
    public let balance: Decimal?
    public let balanceAt: Date?
    public let lastActivityAt: Date
    public let availableCredit: Decimal?
    public let creditLimit: Decimal?
    public let outstanding: Decimal?
    public let sharesLimitWith: [String]?

    public var isCard: Bool { kind == "credit_card" }
    public var name: String { nickname ?? label }
}

/// One row of the account list: an account, or the credit cards that share a limit.
public struct AccountGroup: Identifiable, Sendable, Equatable {
    public let accounts: [Account]
    public var id: String { accounts[0].id }
    public var first: Account { accounts[0] }

    /// Cards that share a limit become one row, because their available credit is the same money.
    public static func groups(of accounts: [Account]) -> [AccountGroup] {
        var used = Set<String>()
        return accounts.compactMap { account in
            guard !used.contains(account.id) else { return nil }
            let ids = Set([account.id] + (account.sharesLimitWith ?? []))
            // The one that holds the limit comes first, since its name and figures count.
            let members = accounts.filter { ids.contains($0.id) }
                .sorted { ($0.creditLimit != nil ? 0 : 1, $0.id) < ($1.creditLimit != nil ? 0 : 1, $1.id) }
            used.formUnion(members.map(\.id))
            return AccountGroup(accounts: members)
        }
    }
}

public struct Transaction: Decodable, Sendable, Equatable, Identifiable {
    public let id: String
    public let accountId: String?
    public let cardId: String?
    public let kind: String
    public let direction: String?
    public let status: String
    public let amount: Decimal?
    public let currency: String
    public let approximate: Bool
    public let merchant: String?
    public let counterparty: String?
    public let balance: Decimal?
    public let balanceCurrency: String?
    public let occurredAt: Date
    public let windowStart: Date?
    public let spending: Bool
    public let reference: String?
    /// `text`, `statement`, `both`, or `manual` for a gap the user named.
    public let source: String
    public let postedOn: String?
    public let statementName: String?
    public let possibleDuplicate: Bool
    /// The part of `amount` that came from gaps the user added.
    public let addedAmount: Decimal?
    /// On a transfer whose fee has a row of its own. `amount` does not include it.
    public let feeAmount: Decimal?
    public let feeId: String?
    /// On such a fee, the transfer it was for.
    public let feeOf: String?
    public let textAmount: Decimal?
    public let textCurrency: String?
    public let foreignAmount: Decimal?
    public let foreignCurrency: String?
    public let messageText: String?
    /// Between two of the user's own accounts.
    public let `internal`: Bool
    public let category: String?
    /// What decided the category: `user`, `rule`, `list` or `kind`.
    public let categorySource: String?
    /// One name for every branch of a well-known shop.
    public let shop: String?
    /// What the user wrote.
    public let note: String?

    /// Below zero for money out.
    public var signedAmount: Decimal? { amount.map { direction == "debit" ? -$0 : $0 } }
    public var isMoneyIn: Bool { direction == "credit" }
}

extension Collection<Transaction> {
    /// Without the fees whose transfer is here too, since its line says the fee.
    public var withFeesOnTransfers: [Transaction] {
        let ids = Set(map(\.id))
        return filter { row in row.feeOf.map { !ids.contains($0) } ?? true }
    }
}

public struct Category: Decodable, Sendable, Equatable, Identifiable {
    public let id: String
    public let name: String
    public let hidden: Bool
    public let builtin: Bool
}

public struct CategoryList: Decodable, Sendable, Equatable {
    /// What the user said about a shop or a person.
    public struct Rule: Decodable, Sendable, Equatable, Identifiable {
        public let match: String
        public let category: String?
        public var id: String { match }
    }
    public let categories: [Category]
    public let rules: [Rule]
}

/// What a rule would reach.
public struct RulePreview: Decodable, Sendable, Equatable {
    /// Null when the bank gave no name.
    public let match: String?
    public let fits: Bool
    public let count: Int

    public init(match: String?, fits: Bool, count: Int) {
        self.match = match
        self.fits = fits
        self.count = count
    }
}

/// The purchases a gap could be part of.
public struct GapPurchases: Decodable, Sendable {
    public let purchases: [Transaction]
}

public struct TransactionPage: Decodable, Sendable {
    public let transactions: [Transaction]
    public let nextCursor: String?
}

public struct Status: Decodable, Sendable, Equatable {
    public struct Run: Decodable, Sendable, Equatable {
        public let startedAt: Date
        public let finishedAt: Date?
        public let ok: Bool
        public let error: String?
    }
    public struct Counts: Decodable, Sendable, Equatable {
        public let matched: Int
        public let ignored: Int
        public let unmatched: Int
        public let rejected: Int
    }
    public struct Pack: Decodable, Sendable, Equatable, Identifiable {
        public let id: String
        public let name: String
    }
    public struct SkippedPack: Decodable, Sendable, Equatable {
        public let dir: String
        public let error: String
    }

    public let timezone: String
    public let lastMessageAt: Date?
    public let lastRun: Run?
    public let messages: Counts
    public let gaps: Int
    public let packs: [Pack]
    public let skippedPacks: [SkippedPack]
}

public struct Overview: Decodable, Sendable, Equatable {
    public struct Spending: Decodable, Sendable, Equatable {
        public struct Group: Decodable, Sendable, Equatable {
            public let key: String?
            public let amount: Decimal
            public let count: Int
        }
        public let currency: String
        public let total: Decimal
        public let count: Int
        public let groups: [Group]
    }
    public struct Total: Decodable, Sendable, Equatable {
        public let currency: String
        public let total: Decimal
    }

    /// The day in the ledger's time zone, `YYYY-MM-DD`.
    public let today: String
    public let status: Status
    public let accounts: [Account]
    public let spending: [Spending]
    public let previous: [Total]
    public let recent: [Transaction]
    public let missing: [MissingMonth]
}

public struct MissingMonth: Decodable, Sendable, Equatable, Identifiable {
    /// `YYYY-MM`.
    public let month: String
    public let accountId: String
    public let gaps: Int
    public var id: String { "\(month) \(accountId)" }
}

public struct StatementList: Decodable, Sendable, Equatable {
    public struct Item: Decodable, Sendable, Equatable, Identifiable {
        public let id: String
        public let accountId: String
        public let startsOn: String
        public let endsOn: String
        public let lines: Int
        public let fileName: String
    }
    public let statements: [Item]
    public let missing: [MissingMonth]
}

/// What `import.open` says about a file.
public enum OpenedStatement: Decodable, Sendable {
    public struct Candidate: Decodable, Sendable, Identifiable {
        public let id: String
        public let name: String
        public let matched: Int
    }
    public struct Details: Decodable, Sendable {
        public let id: String
        public let fileName: String
        public let last4: String
        public let currency: String
        public let startsOn: String
        public let endsOn: String
        public let lines: Int
        public let accountId: String?
        public let accounts: [Candidate]
    }
    case locked(wrongPassword: Bool)
    case open(Details)

    private enum Keys: String, CodingKey { case locked, wrongPassword }

    public init(from decoder: Decoder) throws {
        let box = try decoder.container(keyedBy: Keys.self)
        if try box.decode(Bool.self, forKey: .locked) {
            self = .locked(wrongPassword: try box.decode(Bool.self, forKey: .wrongPassword))
        } else {
            self = .open(try Details(from: decoder))
        }
    }
}

public struct ImportPreview: Decodable, Sendable {
    public struct Choice: Decodable, Sendable, Identifiable {
        public let position: Int
        public let postedOn: String
        public let amount: Decimal
        public let currency: String
        public let name: String?
        public let kind: String
        public let options: [Transaction]
        public var id: Int { position }
    }
    public let alreadyImported: Int
    public let matched: Int
    public let settled: [Transaction]
    public let added: [Transaction]
    public let missing: [Transaction]
    public let gapsClosed: Int
    public let undecided: Int
    public let spendingBefore: [Money]
    public let spendingAfter: [Money]
    public let choices: [Choice]
}

public struct LedgerSettings: Decodable, Sendable, Equatable {
    public struct AccountSettings: Decodable, Sendable, Equatable {
        public let nickname: String?
        public let creditLimit: Decimal?
        public let sharesLimitWith: String?
    }
    public let includeMessageText: Bool
    public let configFile: String
    public let defaultAccounts: [String: String]
    public let accounts: [String: AccountSettings]
    /// Ids of banks, and of accounts, which have a colon in them.
    public let removed: [String]
}

public struct UnmatchedList: Decodable, Sendable {
    public struct Message: Decodable, Sendable, Hashable {
        public let receivedAt: Date
        public let text: String
    }
    public struct Sender: Decodable, Sendable, Identifiable {
        public let sender: String
        public let count: Int
        public let messages: [Message]
        public var id: String { sender }
    }
    public let senders: [Sender]
}

public struct RunResult: Decodable, Sendable {
    public let ok: Bool
    public let problem: String?
}

public struct SetupResult: Decodable, Sendable {
    public let ok: Bool
    public let reason: String?
}

public struct SharingResult: Decodable, Sendable { public let reachable: Bool }
public struct Token: Decodable, Sendable { public let token: String? }

public struct Device: Decodable, Sendable, Equatable, Identifiable {
    public let id: String
    public let name: String
    public let mayChange: Bool
    public let createdAt: Date?
    public let lastSeenAt: Date?

    /// The token from before there were devices.
    public var isFirst: Bool { id == "first" }

    public init(id: String, name: String, mayChange: Bool, createdAt: Date?, lastSeenAt: Date?) {
        self.id = id
        self.name = name
        self.mayChange = mayChange
        self.createdAt = createdAt
        self.lastSeenAt = lastSeenAt
    }
}

public struct DeviceList: Decodable, Sendable { public let devices: [Device] }

/// The token is in this answer and in no other.
public struct AddedDevice: Decodable, Sendable {
    public let token: String
    public let device: Device
}

/// What the QR code holds, and when it stops working.
public struct Pairing: Decodable, Sendable, Equatable {
    public let address: String
    public let expiresAt: Date

    public init(address: String, expiresAt: Date) {
        self.address = address
        self.expiresAt = expiresAt
    }
}
