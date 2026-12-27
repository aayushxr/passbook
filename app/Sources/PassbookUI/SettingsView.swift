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

    var body: some View {
        Form {
            ForEach(model.overview?.accounts ?? []) { account in
                Section {
                    NameField(account: account)
                    if account.isCard { CardFields(account: account) } else { DefaultToggle(account: account) }
                } header: {
                    Text(verbatim: "\(bankName(account.bank, in: model.overview)) \(account.label)")
                }
            }
        }
        .formStyle(.grouped)
    }
}

/// A text field that saves on Return and when the user leaves it.
private struct SavingField: View {
    let title: LocalizedStringKey
    let saved: String
    let prompt: String
    let save: (String) async -> Void
    @State private var text = ""
    @FocusState private var isFocused: Bool

    var body: some View {
        TextField(title, text: $text, prompt: Text(verbatim: prompt))
            .focused($isFocused)
            .onAppear { text = saved }
            .onChange(of: saved) { text = saved }
            .onSubmit(commit)
            .onChange(of: isFocused) { if !isFocused { commit() } }
    }

    private func commit() {
        let new = text.trimmingCharacters(in: .whitespaces)
        guard new != saved else { return }
        Task {
            await save(new)
            // After a value that was refused.
            text = saved
        }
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
