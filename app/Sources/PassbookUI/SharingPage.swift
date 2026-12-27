import PassbookKit
import SwiftUI

struct SharingPage: View {
    @Environment(AppModel.self) private var model
    @State private var choice = SharingMode.off
    @State private var host = ""
    @State private var isWorking = false
    @State private var isConfirming = false
    @State private var isReplacing = false
    @State private var notYet = false

    private var current: Installed.Sharing? { model.installed?.sharing }
    private var mode: SharingMode { current?.mode ?? .off }
    private var changed: Bool { choice != mode || (choice == .cloudflare && host != currentHost) }
    private var currentHost: String {
        mode == .cloudflare ? URL(string: current?.url ?? "")?.host() ?? "" : ""
    }

    var body: some View {
        Form {
            Section("Claude on this Mac") {
                LabeledContent("Claude Code") { claude }
                LabeledContent {
                    CopyButton(title: "Copy setup") { setupText }
                } label: {
                    Text("Another app")
                    Text("For any app that can start an MCP server")
                }
            }
            Section {
                Picker("Who can reach passbook", selection: $choice) {
                    Text("Only this Mac").tag(SharingMode.off)
                    Text("My Tailscale devices").tag(SharingMode.tailscale)
                    Text("Anyone with the token, at my own domain").tag(SharingMode.cloudflare)
                    Text("Anyone with the token, through Tailscale").tag(SharingMode.funnel)
                }
                .pickerStyle(.radioGroup)
                if choice == .cloudflare {
                    TextField("Name on your domain", text: $host, prompt: Text(verbatim: "passbook.example.com"))
                        .autocorrectionDisabled()
                }
                if changed || isWorking {
                    HStack {
                        if isWorking {
                            ProgressView().controlSize(.small)
                            Text("This can take a minute").foregroundStyle(.secondary)
                        }
                        Spacer()
                        Button("Cancel") { reset() }
                        Button(choice == .off ? "Stop sharing" : "Share") {
                            if choice == .off { apply() } else { isConfirming = true }
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(choice == .cloudflare && host.isEmpty)
                    }
                    .disabled(isWorking)
                } else if let current {
                    LabeledContent("Address") {
                        HStack {
                            Text(verbatim: "\(current.url)/mcp").textSelection(.enabled)
                            CopyButton { "\(current.url)/mcp" }
                        }
                    }
                    if current.mode != .tailscale {
                        LabeledContent("Token") {
                            HStack {
                                Text(verbatim: "••••••••••••").accessibilityHidden(true)
                                CopyButton { await token() }
                                Button("Replace…") { isReplacing = true }
                            }
                        }
                    }
                    if notYet {
                        Text("The address does not answer yet. A new one can take a few minutes.")
                            .foregroundStyle(.secondary)
                    }
                }
            } header: {
                Text("Other devices")
            } footer: {
                Text(footer)
            }
        }
        .formStyle(.grouped)
        .onAppear { reset() }
        .onChange(of: current) { if !isWorking { reset() } }
        .confirmationDialog(
            choice == .tailscale ? "Share with your Tailscale devices?" : "Share on the internet?",
            isPresented: $isConfirming
        ) {
            Button("Share") { apply() }
        } message: {
            Text(choice == .tailscale
                ? "Devices signed in to Tailscale as you can read your balances and transactions."
                : "Anyone who has the token can read your balances and transactions from anywhere.")
        }
        .confirmationDialog("Replace the token?", isPresented: $isReplacing) {
            Button("Replace", role: .destructive) {
                work { try await model.client.run("token.new") }
            }
        } message: {
            Text("Every app that uses the old one stops working until you give it the new one.")
        }
    }

    @ViewBuilder private var claude: some View {
        if let state = model.installed?.claudeCode {
            if state.ours || (state.connected && model.installed?.collector.ours == false) {
                Text("Connected").foregroundStyle(.tint)
            } else if !state.installed {
                Text("Not installed").foregroundStyle(.secondary)
            } else {
                Button(state.connected ? "Use this app" : "Connect") {
                    work { try await model.client.run("claude.connect") }
                }
                .disabled(isWorking)
            }
        }
    }

    private var footer: LocalizedStringKey {
        switch choice {
        case .off: "Other devices cannot reach passbook."
        case .tailscale: "Only devices signed in to Tailscale as you. The original texts are never sent, and nobody can change anything."
        case .funnel, .cloudflare: "Whoever has the token can read your balances and transactions. The original texts are never sent, and nobody can change anything."
        }
    }

    private var setupText: String {
        let binary = model.installed?.collector.ours == true
            ? model.installed?.collector.program : Bundle.main.bundleURL.appending(path: "Contents/Helpers/passbook").path
        let value = ["mcpServers": ["passbook": ["command": binary ?? "", "args": ["mcp"]] as [String: Any]]]
        let data = try? JSONSerialization.data(withJSONObject: value, options: [.prettyPrinted, .withoutEscapingSlashes, .sortedKeys])
        return data.map { String(decoding: $0, as: UTF8.self) } ?? ""
    }

    private func reset() {
        choice = mode
        host = currentHost
    }

    private func token() async -> String? {
        var token: String?
        await model.attempt { token = try await model.client.call("token", as: Token.self).token }
        return token
    }

    private func apply() {
        var params: [String: JSONValue] = ["mode": .string(choice.rawValue)]
        if choice == .cloudflare { params["host"] = .string(host.trimmingCharacters(in: .whitespaces)) }
        let isOn = choice != .off
        work {
            let result: SharingResult = try await model.client.call("sharing.set", params)
            notYet = isOn && !result.reachable
        }
    }

    private func work(_ action: @escaping () async throws -> Void) {
        isWorking = true
        Task {
            await model.attempt(action)
            await model.refresh()
            isWorking = false
            reset()
        }
    }
}
