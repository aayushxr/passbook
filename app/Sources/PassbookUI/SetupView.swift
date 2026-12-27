import PassbookKit
import SwiftUI

/// Gets permission, installs the background job and offers the two extras. As a sheet it takes
/// over from a passbook that was set up on the command line.
struct SetupView: View {
    enum Step { case permission, installing, done }

    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    var isSheet = false
    @State var step = Step.permission
    @State private var error: String?

    var body: some View {
        VStack(spacing: 22) {
            Image(systemName: step == .done ? "checkmark.circle.fill" : "book.closed.fill")
                .font(.system(size: 46)).foregroundStyle(.tint).accessibilityHidden(true)
            switch step {
            case .permission: permission
            case .installing: installing
            case .done: done
            }
            if !isSheet, step == .done {
                Button("Open passbook") { model.isSettingUp = false }
                    .buttonStyle(.borderedProminent).controlSize(.extraLarge).keyboardShortcut(.defaultAction)
            }
            if isSheet, step != .installing {
                Button(step == .done ? "Done" : "Not now") { dismiss() }
                    .keyboardShortcut(step == .done ? .defaultAction : .cancelAction)
            }
        }
        .padding(40).frame(maxWidth: .infinity, maxHeight: .infinity)
        .task(id: step) {
            if step == .permission { await waitForPermission() }
            if step == .installing { await install() }
        }
    }

    // MARK: Permission

    private var isMissingMessages: Bool { model.installed?.messages == .missing }

    @ViewBuilder private var permission: some View {
        if isMissingMessages {
            heading(
                "Turn on Messages first",
                "passbook reads your bank's texts from the Messages app on this Mac.")
            VStack(alignment: .leading, spacing: 14) {
                Label("Open Messages and sign in", systemImage: "1.circle")
                Label("On your iPhone, open Settings, Apps, Messages", systemImage: "2.circle")
                Label("Under Text Message Forwarding, switch on this Mac", systemImage: "3.circle")
            }
            .font(.title3)
            Button("Open Messages") { openMessages() }.buttonStyle(.borderedProminent).controlSize(.extraLarge)
        } else {
            heading(
                "Let passbook read your bank texts",
                "macOS keeps Messages locked. passbook reads only the texts from your bank. They stay on this Mac unless you connect an assistant or share them.")
            VStack(alignment: .leading, spacing: 14) {
                Label("Open Full Disk Access in System Settings", systemImage: "1.circle")
                Label("Switch on passbook", systemImage: "2.circle")
                Label("Come back here. passbook carries on by itself", systemImage: "3.circle")
            }
            .font(.title3)
            Button("Open System Settings") {
                NSWorkspace.shared.open(
                    URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles")!)
            }
            .buttonStyle(.borderedProminent).controlSize(.extraLarge)
        }
        HStack(spacing: 8) {
            ProgressView().controlSize(.small)
            Text(isMissingMessages ? "Waiting for Messages" : "Waiting for permission").foregroundStyle(.secondary)
        }
        if let error { Text(error).foregroundStyle(.red).multilineTextAlignment(.center) }
        if !isMissingMessages {
            Button("I switched it on and nothing happens") { reopen() }.buttonStyle(.link)
        }
    }

    private func waitForPermission() async {
        while !Task.isCancelled {
            await model.refreshInstalled()
            if model.installed?.messages == .ok {
                step = .installing
                return
            }
            try? await Task.sleep(for: .seconds(2))
        }
    }

    /// Some versions of macOS give the permission only to a program that starts after it.
    private func reopen() {
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.createsNewApplicationInstance = true
        NSWorkspace.shared.openApplication(at: Bundle.main.bundleURL, configuration: configuration) { _, _ in
            Task { @MainActor in NSApp.terminate(nil) }
        }
    }

    // MARK: Installing

    @ViewBuilder private var installing: some View {
        heading("Reading your bank texts", "The first time can take a minute, because it reads all of them.")
        if let error {
            Text(error).foregroundStyle(.red).multilineTextAlignment(.center).textSelection(.enabled)
            HStack {
                if isSheet { Button("Close") { dismiss() } }
                Button("Try again") { Task { await install() } }.buttonStyle(.borderedProminent)
            }
        } else {
            ProgressView()
        }
    }

    private func install() async {
        error = nil
        if !isSheet { model.isSettingUp = true }
        do {
            let result: SetupResult = try await model.client.call("setup")
            if result.ok {
                step = .done
            } else if result.reason == "MessagesPermissionError" {
                error = String(localized: "The background job may not read Messages yet. Switch passbook off and on again in Full Disk Access.")
            } else {
                error = String(localized: "The first check failed (\(result.reason ?? "no reason given")).")
            }
        } catch {
            self.error = error.localizedDescription
        }
        await model.refresh()
    }

    // MARK: Done

    @ViewBuilder private var done: some View {
        heading("passbook is ready", "It checks for new texts by itself, even when this app is closed.")
        Form { ExtrasRows() }.formStyle(.grouped).scrollDisabled(true).frame(maxWidth: 460, maxHeight: 190)
    }

    private func heading(_ title: LocalizedStringKey, _ detail: LocalizedStringKey) -> some View {
        VStack(spacing: 8) {
            Text(title).font(.title.weight(.semibold))
            Text(detail).multilineTextAlignment(.center).foregroundStyle(.secondary).frame(maxWidth: 400)
        }
    }
}

/// Claude Code and the `passbook` command, which are worth pointing at this app.
struct ExtrasRows: View {
    @Environment(AppModel.self) private var model
    @State private var isWorking = false

    var body: some View {
        Group {
            if let claude = model.installed?.claudeCode, claude.installed {
                LabeledContent {
                    button(claude.ours, claude.connected ? "Use this app" : "Connect", "claude.connect")
                } label: {
                    Text("Claude Code")
                    Text("Ask Claude about your spending")
                }
            }
            if let command = model.installed?.command {
                LabeledContent {
                    button(command.ours, command.exists ? "Use this app" : "Add", "command.link")
                } label: {
                    Text("The passbook command")
                    Text(command.exists && !command.ours
                        ? "Replaces the older one in ~/.local/bin" : "For the terminal, in ~/.local/bin")
                }
            }
        }
        .disabled(isWorking)
    }

    @ViewBuilder private func button(_ isDone: Bool, _ title: LocalizedStringKey, _ method: String) -> some View {
        if isDone {
            Label("Done", systemImage: "checkmark").foregroundStyle(.tint)
        } else {
            Button(title) {
                isWorking = true
                Task {
                    await model.attempt { try await model.client.run(method) }
                    await model.refreshInstalled()
                    isWorking = false
                }
            }
        }
    }
}
