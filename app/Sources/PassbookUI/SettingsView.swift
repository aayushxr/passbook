import PassbookKit
import ServiceManagement
import SwiftUI

public struct SettingsView: View {
    @Environment(AppModel.self) private var model

    public init() {}

    public var body: some View {
        Group {
            if model.isLocked {
                LockView()
            } else {
                TabView {
                    Tab("General", systemImage: "gearshape") { GeneralSettings() }
                    Tab("Accounts", systemImage: "building.columns") { AccountSettings() }
                    Tab("Categories", systemImage: "tag") { CategorySettings() }
                    Tab("Privacy", systemImage: "lock") { PrivacySettings() }
                    Tab("Updates", systemImage: "arrow.down.circle") { UpdateSettings() }
                }
            }
        }
        .frame(width: 540, height: 460)
    }
}

struct GeneralSettings: View {
    @Environment(AppModel.self) private var model
    @State private var opensAtLogin = SMAppService.mainApp.status == .enabled
    @State private var isRemoving = false

    var body: some View {
        Form {
            Section {
                Toggle("Open at login", isOn: $opensAtLogin)
                    .onChange(of: opensAtLogin) { _, on in
                        do {
                            if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
                        } catch {
                            model.alert = error.localizedDescription
                            opensAtLogin = SMAppService.mainApp.status == .enabled
                        }
                    }
            } footer: {
                Text("Puts passbook in the menu bar. Your texts are read either way.")
            }
            if model.installed?.collector.ours == true {
                Section { ExtrasRows() }
                Section {
                    LabeledContent {
                        Button("Remove…") { isRemoving = true }
                    } label: {
                        Text("Background jobs")
                        Text("Do this before you delete the app")
                    }
                }
            }
        }
        .formStyle(.grouped)
        .confirmationDialog("Stop reading bank texts?", isPresented: $isRemoving) {
            Button("Remove the background jobs", role: .destructive) {
                Task {
                    await model.attempt { try await model.client.run("uninstall") }
                    await model.refresh()
                }
            }
        } message: {
            Text("This also stops sharing with other devices. Your ledger and settings stay on this Mac.")
        }
    }
}

struct AccountSettings: View {
    @Environment(AppModel.self) private var model
    @State private var removing: Removal?

    /// A bank, or one account or card.
    private struct Removal {
        let id: String
        let name: String
        var isBank: Bool { !id.contains(":") }
    }

    private var accounts: [Account] { model.overview?.accounts ?? [] }
    private var banks: [String] {
        accounts.map(\.bank).reduce(into: []) { if !$0.contains($1) { $0.append($1) } }
    }

    var body: some View {
        Form {
            ForEach(accounts) { account in
                Section {
                    NameField(account: account)
                    if account.isCard { CardFields(account: account) } else { DefaultToggle(account: account) }
                    Button(account.isCard ? "Remove this card…" : "Remove this account…", role: .destructive) {
                        removing = Removal(id: account.id, name: name(account.id))
                    }
                } header: {
                    Text(verbatim: name(account.id))
                }
            }
            if !banks.isEmpty {
                Section("Banks") {
                    ForEach(banks, id: \.self) { bank in
                        LabeledContent(name(bank)) {
                            Button("Remove…", role: .destructive) { removing = Removal(id: bank, name: name(bank)) }
                        }
                    }
                }
            }
            if let removed = model.settings?.removed, !removed.isEmpty {
                Section {
                    ForEach(removed, id: \.self) { id in
                        LabeledContent(name(id)) {
                            Button("Add back") { Task { await model.putBack(id) } }
                        }
                    }
                } header: {
                    Text("Removed")
                } footer: {
                    Text("New transactions on these are not shown either.")
                }
            }
        }
        .formStyle(.grouped)
        .confirmationDialog(
            "Remove \(removing?.name ?? "")?",
            isPresented: Binding { removing != nil } set: { if !$0 { removing = nil } }, presenting: removing
        ) { item in
            Button("Remove", role: .destructive) { Task { await model.removeFromLedger(item.id) } }
        } message: { item in
            if item.isBank {
                Text("This deletes its texts, statements, notes and transactions from passbook. If you add it back, only texts that are still in Messages return.")
            } else {
                Text("Its transactions disappear from passbook and from every connected app. You can add it back. Its texts stay in the ledger file, because your other balances are worked out with them.")
            }
        }
    }

    private func name(_ id: String) -> String {
        let parts = id.split(separator: ":", maxSplits: 1).map(String.init)
        return ([bankName(parts[0], in: model.overview)] + parts.dropFirst()).joined(separator: " ")
    }
}

private struct NameField: View {
    @Environment(AppModel.self) private var model
    let account: Account

    var body: some View {
        SavingField(title: "Name", saved: account.nickname ?? "", prompt: account.label) { name in
            await model.change(
                "nickname", ["account_id": .string(account.id), "value": name.isEmpty ? .null : .string(name)])
        }
    }
}

private struct DefaultToggle: View {
    @Environment(AppModel.self) private var model
    let account: Account

    var body: some View {
        Toggle("Use when a text names no account", isOn: Binding {
            model.settings?.defaultAccounts[account.bank] == account.label
        } set: { on in
            Task {
                await model.change(
                    "default_account", ["bank": .string(account.bank), "value": on ? .string(account.label) : .null])
            }
        })
    }
}

private struct CardFields: View {
    @Environment(AppModel.self) private var model
    let account: Account

    private var saved: LedgerSettings.AccountSettings? { model.settings?.accounts[account.id] }
    /// The cards that could hold the limit: same bank, and not sharing one themselves.
    private var others: [Account] {
        (model.overview?.accounts ?? []).filter {
            $0.isCard && $0.bank == account.bank && $0.id != account.id
                && model.settings?.accounts[$0.id]?.sharesLimitWith == nil
        }
    }
    /// Another card names this one, so this one holds the limit.
    private var holdsForOthers: Bool {
        model.settings?.accounts.values.contains { $0.sharesLimitWith == account.id } ?? false
    }

    var body: some View {
        if saved?.sharesLimitWith == nil {
            SavingField(
                title: "Credit limit", saved: saved?.creditLimit.map { "\($0)" } ?? "",
                prompt: String(localized: "Not set")
            ) { text in
                let digits = text.replacingOccurrences(of: ",", with: "")
                guard digits.isEmpty || Decimal(string: digits, locale: .init(identifier: "en")) != nil else {
                    model.alert = String(localized: "The credit limit has to be a number, like 20000.")
                    return
                }
                let limit = Decimal(string: digits, locale: .init(identifier: "en"))
                await model.change(
                    "credit_limit", ["account_id": .string(account.id), "value": limit.map(JSONValue.number) ?? .null])
            }
        }
        if !holdsForOthers, !others.isEmpty {
            Picker("Shares its limit with", selection: Binding {
                saved?.sharesLimitWith
            } set: { id in
                Task {
                    // Only the card that holds the limit may have one.
                    if id != nil, saved?.creditLimit != nil {
                        await model.change("credit_limit", ["account_id": .string(account.id), "value": .null])
                    }
                    await model.change(
                        "shares_limit_with",
                        ["account_id": .string(account.id), "value": id.map(JSONValue.string) ?? .null])
                }
            }) {
                Text("No other card").tag(String?.none)
                ForEach(others) { Text($0.name).tag(String?.some($0.id)) }
            }
        }
    }
}

struct PrivacySettings: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var model = model
        Form {
            Section {
                Toggle("Hide amounts", isOn: $model.hideAmounts)
                Toggle("Lock with Touch ID or password", isOn: Binding {
                    model.usesLock
                } set: { on in
                    Task { await model.setLock(on) }
                })
            } footer: {
                Text("The lock covers this app's windows. The ledger file itself is not encrypted.")
            }
            Section {
                Toggle("Assistants can read original texts", isOn: Binding {
                    model.settings?.includeMessageText ?? true
                } set: { on in
                    Task { await model.change("include_message_text", ["value": .bool(on)]) }
                })
            } footer: {
                Text("Applies to assistants on this Mac. Other devices never get the original texts.")
            }
        }
        .formStyle(.grouped)
    }
}

struct UpdateSettings: View {
    @Environment(AppModel.self) private var model
    private var usesHomebrew: Bool {
        ["/opt/homebrew", "/usr/local"].contains { FileManager.default.fileExists(atPath: "\($0)/Caskroom/passbook") }
    }

    var body: some View {
        @Bindable var model = model
        Form {
            Section {
                LabeledContent("Version", value: model.installed?.version ?? "")
                HStack {
                    status
                    Spacer()
                    Button("Check for updates") { Task { await model.checkForUpdate() } }
                        .disabled(model.update == .checking)
                }
                Toggle("Check once a day", isOn: $model.checksForUpdates)
            } footer: {
                Text("Checking asks GitHub for the newest version and sends nothing about you.")
            }
        }
        .formStyle(.grouped)
    }

    @ViewBuilder private var status: some View {
        switch model.update {
        case .unknown: EmptyView()
        case .checking: ProgressView().controlSize(.small)
        case .current: Text("You have the newest version").foregroundStyle(.secondary)
        case .failed(let message): Text(message).foregroundStyle(.secondary)
        case .available(let version, let page):
            if usesHomebrew {
                Text("\(version) is out. Run `brew upgrade passbook`")
            } else {
                Link("Get \(version)", destination: page)
            }
        }
    }
}
