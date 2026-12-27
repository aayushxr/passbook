import PassbookKit
import SwiftUI

struct HealthPage: View {
    @Environment(AppModel.self) private var model
    @State private var isShowingTexts = false

    var body: some View {
        Form {
            if let problem = model.problem { ProblemSection(problem: problem) }
            Section {
                LabeledContent {
                    if let run = model.overview?.status.lastRun {
                        Text(run.finishedAt ?? run.startedAt, format: .relative(presentation: .named))
                    } else {
                        Text("Never")
                    }
                } label: {
                    check("Checked for bank texts", ok: model.overview?.status.lastRun?.ok == true && model.problem != .late)
                }
                if model.installed?.collector.ours == true {
                    LabeledContent {
                        Text(model.installed?.messages == .ok ? "Allowed" : "Not allowed")
                    } label: {
                        check("Full Disk Access", ok: model.installed?.messages == .ok)
                    }
                }
                if let last = model.overview?.status.lastMessageAt {
                    LabeledContent("Newest bank text") {
                        Text(last, format: .relative(presentation: .named))
                    }
                }
            }
            if let status = model.overview?.status, status.gaps + status.messages.unmatched + status.skippedPacks.count > 0 {
                Section("Needs a look") {
                    if status.gaps > 0 {
                        TwoLines(
                            title: Text("^[\(status.gaps) gap](inflect: true)"),
                            detail: Text("Money moved and no text said why.")
                        ) {
                            Button("Show") {
                                model.filter = TransactionFilter(show: .gaps)
                                model.page = .transactions
                            }
                        }
                    }
                    if status.messages.unmatched > 0 {
                        TwoLines(
                            title: Text("^[\(status.messages.unmatched) text](inflect: true) passbook did not recognise"),
                            detail: Text("Adverts, mostly. They can hold passcodes, so they are shown only when you ask.")
                        ) {
                            Button("Show…") { isShowingTexts = true }
                        }
                    }
                    ForEach(status.skippedPacks, id: \.dir) { pack in
                        TwoLines(title: Text("The bank pack \(pack.dir) does not load"), detail: Text(verbatim: pack.error)) {}
                    }
                }
            }
            Section("Banks") {
                ForEach(model.overview?.status.packs ?? []) { Text(verbatim: $0.name) }
                Link("Add another bank…", destination: URL(string: "https://github.com/aayushxr/passbook/blob/main/docs/writing-a-pack.md")!)
            }
        }
        .formStyle(.grouped)
        .toolbar {
            Button {
                Task { await model.checkNow() }
            } label: {
                Label("Check for new texts", systemImage: "arrow.clockwise")
            }
            .disabled(model.isChecking).help("Check for new texts")
        }
        .sheet(isPresented: $isShowingTexts) { UnmatchedSheet().environment(model) }
    }

    private func check(_ title: LocalizedStringKey, ok: Bool) -> some View {
        Label {
            Text(title)
        } icon: {
            Image(systemName: ok ? "checkmark.circle.fill" : "exclamationmark.circle.fill")
                .foregroundStyle(ok ? AnyShapeStyle(.tint) : AnyShapeStyle(.orange))
        }
    }
}

private struct ProblemSection: View {
    @Environment(AppModel.self) private var model
    let problem: Problem

    var body: some View {
        Section {
            HStack(spacing: 12) {
                Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.orange).accessibilityHidden(true)
                TwoLines(title: Text(problem.title), detail: Text(detail)) {
                    switch problem {
                    case .noMessages: Button("Open Messages") { openMessages() }
                    case .late, .failed:
                        Button("Check now") { Task { await model.checkNow() } }.disabled(model.isChecking)
                    case .notInstalled, .noPermission: Button("Set up…") { model.isTakingOver = true }
                    }
                }
            }
        }
    }

    private var detail: LocalizedStringKey {
        switch problem {
        case .notInstalled: "Its background job is not installed."
        case .noPermission: "Full Disk Access is switched off in System Settings."
        case .noMessages: "Sign in to Messages, and turn on Text Message Forwarding on your iPhone."
        case .late: "The background job may have been switched off in System Settings, under Login Items."
        case .failed: "Check again. If it keeps failing, restart your Mac."
        }
    }
}

func openMessages() {
    NSWorkspace.shared.open(URL(filePath: "/System/Applications/Messages.app"))
}

private struct UnmatchedSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var senders: [UnmatchedList.Sender]?
    @State private var error: String?

    var body: some View {
        Form {
            if let error { Text(error) }
            ForEach(senders ?? []) { sender in
                Section {
                    ForEach(sender.messages, id: \.self) { message in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(message.receivedAt.formatted(
                                Date.FormatStyle(timeZone: model.timezone).day().month().year().hour().minute()))
                                .font(.callout).foregroundStyle(.secondary)
                            Text(message.text).textSelection(.enabled)
                        }
                    }
                } header: {
                    Text(verbatim: "\(sender.sender), \(sender.count)")
                }
            }
        }
        .formStyle(.grouped)
        .overlay { if senders == nil, error == nil { ProgressView() } }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            HStack {
                Text("Read from Messages just now, and stored nowhere.").foregroundStyle(.secondary)
                Spacer()
                Button("Done") { dismiss() }.keyboardShortcut(.defaultAction)
            }
            .padding(16).background(.bar).overlay(alignment: .top) { Divider() }
        }
        .frame(width: 560, height: 480)
        .task {
            do {
                senders = try await model.client.call("unmatched", as: UnmatchedList.self).senders
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
