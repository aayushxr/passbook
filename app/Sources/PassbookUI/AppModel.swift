import AppKit
import LocalAuthentication
import PassbookKit
import SwiftUI

enum Page: String, CaseIterable, Identifiable {
    case overview, transactions, statements, sharing, health
    var id: Self { self }

    var title: LocalizedStringResource {
        switch self {
        case .overview: "Overview"
        case .transactions: "Transactions"
        case .statements: "Statements"
        case .sharing: "Sharing"
        case .health: "Health"
        }
    }

    var symbol: String {
        switch self {
        case .overview: "rectangle.grid.1x2"
        case .transactions: "list.bullet"
        case .statements: "doc.text"
        case .sharing: "antenna.radiowaves.left.and.right"
        case .health: "heart.text.square"
        }
    }
}

/// Something that keeps passbook from reading new texts.
enum Problem: Equatable {
    case notInstalled, noPermission, noMessages, late, failed

    var title: LocalizedStringResource {
        switch self {
        case .notInstalled: "passbook is not reading new texts"
        case .noPermission: "passbook may not read Messages"
        case .noMessages: "Messages is not set up on this Mac"
        case .late: "passbook has not checked for new texts lately"
        case .failed: "The last check for new texts failed"
        }
    }
}

/// Everything the windows share: what passbook last said, and the user's choices about the app.
@Observable
public final class AppModel {
    enum Phase { case loading, setup, ready }

    @ObservationIgnored let client: PassbookClient
    @ObservationIgnored let defaults: UserDefaults
    @ObservationIgnored private var watcher: Task<Void, Never>?
    @ObservationIgnored private var ledgerWatcher: Task<Void, Never>?
    @ObservationIgnored private var lastWake = Date.now
    @ObservationIgnored private var toldAbout: Problem?
    @ObservationIgnored var notify: (Problem) -> Void = { _ in }

    private(set) var installed: Installed?
    private(set) var overview: Overview?
    private(set) var settings: LedgerSettings?
    private(set) var categories: [Category] = []
    private(set) var rules: [CategoryList.Rule] = []
    /// Nil until the sharing page has loaded them.
    private(set) var devices: [Device]?
    /// Why the last load failed, in words for the user.
    private(set) var loadError: String?
    /// Goes up when the ledger may have changed, for views that load their own rows.
    private(set) var revision = 0
    private(set) var isChecking = false

    var page: Page? = .overview
    var filter = TransactionFilter()
    var search = ""
    /// The transaction whose details are open.
    var picked: String?
    let importer: ImportModel
    /// The setup sheet, for someone who has a ledger from the command line already.
    var isTakingOver = false
    /// Keeps the first setup on screen until the user leaves it: the ledger exists before it ends.
    var isSettingUp = false
    /// The error of something the user just did.
    var alert: String?

    var hideAmounts: Bool { didSet { defaults.set(hideAmounts, forKey: "hideAmounts") } }
    private(set) var usesLock: Bool
    private(set) var isLocked: Bool
    var checksForUpdates: Bool { didSet { defaults.set(checksForUpdates, forKey: "checksForUpdates") } }
    var update = UpdateState.unknown

    public init(client: PassbookClient, defaults: UserDefaults = .standard) {
        self.client = client
        self.defaults = defaults
        hideAmounts = defaults.bool(forKey: "hideAmounts")
        checksForUpdates = defaults.bool(forKey: "checksForUpdates")
        usesLock = defaults.bool(forKey: "usesLock")
        isLocked = defaults.bool(forKey: "usesLock")
        importer = ImportModel(client: client)
        importer.didChange = { [weak self] in await self?.refresh() }
    }

    var phase: Phase {
        guard let installed else { return .loading }
        return installed.ledger && !isSettingUp ? .ready : .setup
    }

    // MARK: Loading

    /// Loads everything now, when the ledger changes, and each minute for as long as the app runs.
    func start() {
        guard watcher == nil else { return }
        let center = NSWorkspace.shared.notificationCenter
        center.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.lastWake = .now }
        }
        // The menu bar's menu shows what is true when it opens.
        NotificationCenter.default.addObserver(
            forName: NSMenu.didBeginTrackingNotification, object: nil, queue: .main
        ) { [weak self] _ in
            Task { await self?.refreshInstalled() }
        }
        let sleeping = [NSWorkspace.willSleepNotification, NSWorkspace.sessionDidResignActiveNotification]
        for name in sleeping {
            center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.lock() }
            }
        }
        DistributedNotificationCenter.default().addObserver(
            forName: .init("com.apple.screenIsLocked"), object: nil, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.lock() }
        }
        watcher = Task { [weak self] in
            while !Task.isCancelled {
                await self?.refresh()
                self?.watchLedger()
                await self?.checkForUpdateIfDue()
                try? await Task.sleep(for: .seconds(60))
            }
        }
    }

    /// Shows what the collector, an assistant or a device wrote as soon as it is in the ledger.
    func watchLedger() {
        guard ledgerWatcher == nil, let installed, installed.ledger else { return }
        let changes = LedgerWatch.changes(of: URL(filePath: installed.ledgerFile))
        ledgerWatcher = Task { [weak self] in
            for await _ in changes { await self?.refreshRows() }
        }
    }

    /// Only what is installed, for the setup while it waits.
    func refreshInstalled() async {
        if let installed: Installed = try? await client.call("state"), installed != self.installed {
            self.installed = installed
        }
    }

    func refresh() async {
        do {
            let installed: Installed = try await client.call("state")
            if installed != self.installed { self.installed = installed }
            if installed.ledger {
                let overview: Overview = try await client.call("overview")
                if overview != self.overview {
                    self.overview = overview
                    revision += 1
                }
                let settings: LedgerSettings = try await client.call("settings")
                if settings != self.settings { self.settings = settings }
                let list: CategoryList = try await client.call("categories")
                if list.categories != categories { categories = list.categories }
                if list.rules != rules { rules = list.rules }
            }
            loadError = nil
        } catch {
            loadError = error.localizedDescription
        }
        tellAboutProblem()
    }

    /// Has passbook look for new texts now.
    func checkNow() async {
        guard !isChecking else { return }
        isChecking = true
        defer { isChecking = false }
        await attempt {
            let run: RunResult = try await self.client.call("collect")
            if !run.ok { self.alert = run.problem }
        }
        await refresh()
    }

    /// Runs what the user asked for and shows the error if it fails. True when it worked.
    @discardableResult
    func attempt(_ work: () async throws -> Void) async -> Bool {
        do {
            try await work()
            return true
        } catch {
            alert = error.localizedDescription
            return false
        }
    }

    func change(_ name: String, _ params: [String: JSONValue]) async {
        await attempt {
            let run: RunResult = try await self.client.call(
                "settings.set", params.merging(["name": .string(name)]) { a, _ in a })
            if !run.ok { self.alert = run.problem }
        }
        await refresh()
    }

    // MARK: Banks and accounts

    /// A bank's id, or an account's.
    func removeFromLedger(_ id: String) async {
        let removed = await attempt { try await self.client.run("ledger.remove", ["id": .string(id)]) }
        // A filter on an account that is gone would show nothing, and why would not be clear.
        if removed {
            filter.accountId = nil
            picked = nil
        }
        await refreshRows()
    }

    func putBack(_ id: String) async {
        await attempt {
            let run: RunResult = try await self.client.call("ledger.restore", ["id": .string(id)])
            if !run.ok { self.alert = run.problem }
        }
        await refreshRows()
    }

    // MARK: Gaps

    func nameGap(_ gap: Transaction, kind: String, name: String, date: Date) async {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let day = date.formatted(Date.ISO8601FormatStyle(timeZone: timezone).year().month().day())
        await attempt {
            try await self.client.run("gap.name", [
                "id": .string(gap.id), "kind": .string(kind),
                "name": name.isEmpty ? nil : .string(name), "date": .string(day),
            ])
        }
        await refreshRows()
    }

    /// The gap's own row goes, so the purchase is shown in its place.
    func addGap(_ gap: Transaction, to purchase: Transaction) async {
        let saved = await attempt {
            try await self.client.run("gap.add", ["id": .string(gap.id), "purchase_id": .string(purchase.id)])
        }
        if saved, picked == gap.id { picked = purchase.id }
        await refreshRows()
    }

    /// Makes a named row a gap again, or takes the added gaps out of a purchase.
    func forgetGap(_ row: Transaction) async {
        await attempt { try await self.client.run("gap.forget", ["id": .string(row.id)]) }
        await refreshRows()
    }

    // MARK: Categories and notes

    func categoryName(_ id: String?) -> String? {
        guard let id else { return nil }
        return categories.first { $0.id == id }?.name
    }

    /// With `match`, everything that fits it goes along, now and later. Without, this one alone.
    func categorise(_ row: Transaction, as category: String?, match: String?) async {
        await changeRows("transaction.categorise", [
            "id": .string(row.id), "category": category.map(JSONValue.string) ?? .null,
            "match": match.map(JSONValue.string) ?? .null,
        ])
    }

    /// Forgets what was said about this one alone.
    func uncategorise(_ row: Transaction) async {
        await changeRows("transaction.uncategorise", ["id": .string(row.id)])
    }

    func setNote(_ row: Transaction, _ note: String) async {
        await changeRows("transaction.note", ["id": .string(row.id), "note": note.isEmpty ? .null : .string(note)])
    }

    /// Adds a category when `id` is nil.
    func saveCategory(_ id: String?, name: String, hidden: Bool = false) async {
        await changeRows("category.save", [
            "id": id.map(JSONValue.string) ?? .null, "name": .string(name), "hidden": .bool(hidden),
        ])
    }

    func deleteCategory(_ category: Category) async {
        if filter.category == category.id { filter.category = nil }
        await changeRows("category.delete", ["id": .string(category.id)])
    }

    func deleteRule(_ rule: CategoryList.Rule) async {
        await changeRows("rule.delete", ["match": .string(rule.match)])
    }

    private func changeRows(_ method: String, _ params: [String: JSONValue]) async {
        await attempt { try await self.client.run(method, params) }
        await refreshRows()
    }

    /// A row from an earlier month can change and leave the overview as it was.
    private func refreshRows() async {
        await refresh()
        revision += 1
    }

    // MARK: Devices

    // A token and a pairing address go to the caller and are not kept here.

    @discardableResult
    func loadDevices() async throws -> [Device] {
        let list: DeviceList = try await client.call("devices")
        if list.devices != devices { devices = list.devices }
        return list.devices
    }

    func addDevice(name: String, mayChange: Bool) async throws -> AddedDevice {
        let added: AddedDevice = try await client.call(
            "device.add", ["name": .string(name), "may_change": .bool(mayChange)])
        // The token must be shown, whatever happens to the list.
        _ = try? await loadDevices()
        return added
    }

    func pairDevice(name: String, mayChange: Bool) async throws -> Pairing {
        try await client.call("device.pair", ["name": .string(name), "may_change": .bool(mayChange)])
    }

    /// The device that a code has added, once it is there.
    func newDevice(named name: String, besides known: Set<String>) async -> Device? {
        try? await loadDevices().first { $0.name == name && !known.contains($0.id) }
    }

    func allowDevice(_ device: Device, _ mayChange: Bool) async {
        await attempt {
            try await self.client.run("device.allow", ["id": .string(device.id), "may_change": .bool(mayChange)])
        }
        _ = try? await loadDevices()
    }

    func removeDevice(_ device: Device) async {
        await attempt { try await self.client.run("device.remove", ["id": .string(device.id)]) }
        _ = try? await loadDevices()
    }

    // MARK: What answers

    /// The server on this Mac, which has both the API and an MCP endpoint.
    var apiIsActive: Bool { installed?.server.running ?? false }
    /// Claude Code starts an MCP server of its own when it needs one.
    var mcpIsActive: Bool { apiIsActive || installed?.claudeCode.connected ?? false }

    // MARK: Health

    var problem: Problem? {
        guard let installed, installed.ledger else { return nil }
        if installed.collector.program == nil { return .notInstalled }
        // An older passbook has a permission of its own, so only its runs say how it does.
        if installed.collector.ours {
            if installed.messages == .denied { return .noPermission }
            if installed.messages == .missing { return .noMessages }
        }
        guard let run = overview?.status.lastRun else { return nil }
        if !run.ok { return run.error == "MessagesPermissionError" ? .noPermission : .failed }
        // It checks every 15 minutes while the Mac is awake.
        let quiet = Date.now.addingTimeInterval(-3600)
        if run.startedAt < quiet, lastWake < quiet { return .late }
        return nil
    }

    private func tellAboutProblem() {
        guard let problem else {
            toldAbout = nil
            return
        }
        guard problem != toldAbout else { return }
        toldAbout = problem
        notify(problem)
    }

    // MARK: Names and amounts

    func accountName(_ id: String?) -> String? {
        guard let id else { return nil }
        return overview?.accounts.first { $0.id == id }?.name ?? id.split(separator: ":").last.map(String.init)
    }

    var timezone: TimeZone {
        overview.flatMap { TimeZone(identifier: $0.status.timezone) } ?? .current
    }

    func money(_ amount: Decimal?, _ currency: String, signed: Bool = false) -> String {
        if hideAmounts { return "\(currency) ••••" }
        guard let amount else { return String(localized: "No amount") }
        return amount.money(currency, signed: signed)
    }

    /// The figure alone, for columns.
    func digits(_ amount: Decimal?, _ currency: String) -> String {
        if hideAmounts { return "••••" }
        guard let amount else { return "–" }
        return amount.formatted(.number.precision(.fractionLength(minorDigits(currency))))
    }

    /// What a figure is in when nothing else is said.
    var mainCurrency: String {
        let counts = Dictionary(grouping: overview?.accounts ?? [], by: \.currency).mapValues(\.count)
        return counts.max { ($0.value, $1.key) < ($1.value, $0.key) }?.key ?? "QAR"
    }

    /// The accounts in use, and those with nothing new for a year.
    var accountGroups: (current: [AccountGroup], older: [AccountGroup]) {
        let groups = AccountGroup.groups(of: overview?.accounts ?? [])
        let yearAgo = Date.now.addingTimeInterval(-365 * 86_400)
        let current = groups.filter { $0.accounts.contains { $0.lastActivityAt > yearAgo } }
        if current.isEmpty { return (groups, []) }
        return (current, groups.filter { !current.contains($0) })
    }

    /// Opens the transactions with only these on the page.
    func showTransactions(_ filter: TransactionFilter = .init(), search: String = "", picked: String? = nil) {
        self.filter = filter
        self.search = search
        self.picked = picked
        page = .transactions
    }

    // MARK: Lock

    func lock() {
        if usesLock { isLocked = true }
    }

    func unlock() async {
        if await confirmOwner(String(localized: "unlock passbook")) { isLocked = false }
    }

    /// Turning the lock on or off takes the same proof as opening it.
    func setLock(_ on: Bool) async {
        guard await confirmOwner(String(localized: "change the lock")) else { return }
        usesLock = on
        isLocked = false
        defaults.set(on, forKey: "usesLock")
    }

    private func confirmOwner(_ reason: String) async -> Bool {
        do {
            return try await LAContext().evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)
        } catch let error as LAError where [.userCancel, .appCancel, .systemCancel].contains(error.code) {
            return false
        } catch {
            alert = error.localizedDescription
            return false
        }
    }

    // MARK: Updates

    enum UpdateState: Equatable {
        case unknown, checking, current
        case available(String, URL)
        case failed(String)
    }

    func checkForUpdate() async {
        update = .checking
        defaults.set(Date.now, forKey: "checkedForUpdate")
        do {
            let release = try await Release.latest()
            if let release, let installed, release.isNewer(than: installed.version) {
                update = .available(release.tagName, release.htmlUrl)
            } else {
                update = .current
            }
        } catch {
            update = .failed(error.localizedDescription)
        }
    }

    private func checkForUpdateIfDue() async {
        guard checksForUpdates, installed != nil else { return }
        let last = defaults.object(forKey: "checkedForUpdate") as? Date ?? .distantPast
        if last < .now.addingTimeInterval(-86_400) { await checkForUpdate() }
    }
}

struct TransactionFilter: Equatable {
    enum Show: Hashable { case all, spending, moneyIn, gaps, declined }
    var show = Show.all
    var accountId: String?
    var category: String?
    var isActive: Bool { show != .all || accountId != nil || category != nil }

    /// Asks for the rows without one.
    static let noCategory = "none"

    var params: [String: JSONValue] {
        var params: [String: JSONValue] = [:]
        switch show {
        case .all: break
        case .spending: params["spending_only"] = true
        case .moneyIn: params["type"] = "credit"
        case .gaps: params["kinds"] = .list(["gap"])
        case .declined: params["statuses"] = .list(["declined"])
        }
        if let accountId { params["account_ids"] = .list([accountId]) }
        if let category { params["categories"] = .list([category]) }
        return params
    }
}
