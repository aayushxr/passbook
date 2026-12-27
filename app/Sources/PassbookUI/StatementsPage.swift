import PassbookKit
import SwiftUI
import UniformTypeIdentifiers

struct StatementsPage: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var importer = model.importer
        Group {
            switch importer.step {
            case .idle: StatementsList()
            case .working(let what):
                VStack(spacing: 12) {
                    ProgressView()
                    Text(what).foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            case .locked(let wrong): PasswordForm(wrongPassword: wrong)
            case .account(let details): AccountForm(details: details, choice: importer.accountId)
            case .preview(let details, let preview): PreviewForm(details: details, preview: preview)
            }
        }
        .alert(
            "The statement was not imported",
            isPresented: Binding(get: { importer.error != nil }, set: { if !$0 { importer.error = nil } })
        ) {
            Button("OK") {}
        } message: {
            Text(importer.error ?? "")
        }
    }
}

private struct StatementsList: View {
    @Environment(AppModel.self) private var model
    @State private var list: StatementList?
    @State private var isChoosing = false
    @State private var isTargeted = false
    @State private var undoing: StatementList.Item?

    var body: some View {
        Form {
            Section {
                VStack(spacing: 10) {
                    Image(systemName: "arrow.down.doc").font(.system(size: 30)).foregroundStyle(.tint)
                        .accessibilityHidden(true)
                    Text("Drop a PDF statement here").font(.headline)
                    Text("You see every change before anything is saved.").foregroundStyle(.secondary)
                    Button("Choose file…") { isChoosing = true }
                }
                .frame(maxWidth: .infinity).padding(.vertical, 26)
                .background(.tint.opacity(isTargeted ? 0.1 : 0), in: .rect(cornerRadius: 8))
            } footer: {
                Text("passbook can read savings account statements from QNB so far.")
            }
            if let list, !list.statements.isEmpty {
                Section("Imported") {
                    ForEach(list.statements) { item in
                        row("checkmark.circle.fill", .tint) {
                            TwoLines(
                                title: Text(periodText(item.startsOn, item.endsOn)),
                                detail: Text(verbatim: "\(name(item.accountId)) · \(counted("^[\(item.lines) line](inflect: true)"))")
                            ) {
                                Button("Undo…") { undoing = item }
                            }
                        }
                    }
                }
            }
            if let list, !list.missing.isEmpty {
                Section {
                    ForEach(list.missing) { month in
                        row("circle.dashed", .secondary) {
                            TwoLines(
                                title: Text(monthText(month.month, year: true)),
                                detail: Text(verbatim: "\(name(month.accountId)) · \(counted("^[\(month.gaps) gap](inflect: true)"))")
                            ) {}
                        }
                    }
                } header: {
                    Text("Months with gaps")
                } footer: {
                    Text("A gap is money that moved without a text. The statement of that month closes it.")
                }
            }
        }
        .formStyle(.grouped)
        .dropDestination(for: URL.self) { urls, _ in
            guard let url = urls.first(where: { $0.pathExtension.lowercased() == "pdf" }) else { return false }
            Task { await model.importer.open(url) }
            return true
        } isTargeted: {
            isTargeted = $0
        }
        .fileImporter(isPresented: $isChoosing, allowedContentTypes: [.pdf]) { result in
            if case .success(let url) = result { Task { await model.importer.open(url) } }
        }
        .confirmationDialog(
            "Take this statement out again?",
            isPresented: Binding(get: { undoing != nil }, set: { if !$0 { undoing = nil } }), presenting: undoing
        ) { item in
            Button("Take it out", role: .destructive) { Task { await model.importer.undo(item.id) } }
        } message: { _ in
            Text("The ledger goes back to what it was without it. The PDF is not touched.")
        }
        .task(id: model.revision) {
            await model.attempt { list = try await model.client.call("statements") }
        }
    }

    private func name(_ id: String) -> String { model.accountName(id) ?? id }

    private func row(_ symbol: String, _ style: some ShapeStyle, @ViewBuilder content: () -> some View) -> some View {
        HStack(spacing: 12) {
            Image(systemName: symbol).foregroundStyle(style).accessibilityHidden(true)
            content()
        }
    }
}

/// The buttons under each step.
private struct StepBar<Main: View>: View {
    @Environment(AppModel.self) private var model
    var note: LocalizedStringResource?
    @ViewBuilder var main: Main

    var body: some View {
        HStack {
            if let note { Text(note).foregroundStyle(.secondary) }
            Spacer()
            Button("Cancel", role: .cancel) { Task { await model.importer.cancel() } }
                .keyboardShortcut(.cancelAction)
            main.keyboardShortcut(.defaultAction)
        }
        .padding(16)
        .background(.bar)
        .overlay(alignment: .top) { Divider() }
    }
}

private struct PasswordForm: View {
    @Environment(AppModel.self) private var model
    let wrongPassword: Bool
    @State private var password = ""
    @FocusState private var isFocused: Bool

    var body: some View {
        Form {
            Section {
                SecureField("Password", text: $password).focused($isFocused)
            } header: {
                Text("\(model.importer.file?.lastPathComponent ?? "") is locked")
            } footer: {
                Text(wrongPassword
                    ? "That password does not open the file. Try again."
                    : "passbook uses the password once and does not keep it.")
                    .foregroundStyle(wrongPassword ? AnyShapeStyle(.red) : AnyShapeStyle(.secondary))
            }
        }
        .formStyle(.grouped)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            StepBar {
                Button("Open") {
                    let typed = password
                    password = ""
                    if let file = model.importer.file {
                        Task { await model.importer.open(file, password: typed) }
                    }
                }
                .buttonStyle(.borderedProminent).disabled(password.isEmpty)
            }
        }
        .onAppear { isFocused = true }
    }
}

private struct AccountForm: View {
    @Environment(AppModel.self) private var model
    let details: OpenedStatement.Details
    @State var choice: String

    var body: some View {
        Form {
            Section {
                Picker("Which account is this?", selection: $choice) {
                    ForEach(details.accounts) { account in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(account.name)
                            Text("\(account.matched) of \(details.lines) lines match its texts")
                                .font(.callout).foregroundStyle(.secondary)
                        }
                        .tag(account.id)
                    }
                }
                .pickerStyle(.radioGroup)
            } header: {
                Text("The account ending \(details.last4)")
            } footer: {
                Text("passbook asks this once for each account.")
            }
        }
        .formStyle(.grouped)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            StepBar {
                Button("Continue") { Task { await model.importer.choose(choice, for: details) } }
                    .buttonStyle(.borderedProminent)
            }
        }
    }
}

struct PreviewForm: View {
    @Environment(AppModel.self) private var model
    let details: OpenedStatement.Details
    let preview: ImportPreview

    var body: some View {
        Form {
            Section {
                LabeledContent {
                    Text("Every balance adds up").foregroundStyle(.tint)
                } label: {
                    Text(periodText(details.startsOn, details.endsOn))
                    Text(verbatim: heading)
                }
            }
            Section("Spent in this period") {
                LabeledContent("Now", value: total(preview.spendingBefore))
                LabeledContent("After importing") {
                    Text(total(preview.spendingAfter)).fontWeight(.semibold).foregroundStyle(.primary)
                }
            }
            Section("What changes") {
                if preview.alreadyImported > 0 {
                    LabeledContent("Already in another statement", value: preview.alreadyImported.formatted())
                }
                LabeledContent("Matched to a text", value: preview.matched.formatted())
                rows("Of those, given their final amount", preview.settled)
                rows("Added, no text told of them", preview.added)
                rows("Texts the bank never charged", preview.missing)
                LabeledContent("Gaps closed", value: preview.gapsClosed.formatted())
            }
            if !preview.choices.isEmpty {
                Section {
                    ForEach(preview.choices) { ChoicePicker(details: details, choice: $0) }
                } header: {
                    Text("Which text is this?")
                } footer: {
                    Text("A line you do not decide on stays in the list twice, marked as a possible duplicate.")
                }
            }
        }
        .formStyle(.grouped)
        .monospacedDigit()
        .safeAreaInset(edge: .bottom, spacing: 0) {
            StepBar(note: "You can undo this later.") {
                Button("Save") { Task { await model.importer.save(details) } }.buttonStyle(.borderedProminent)
            }
        }
    }

    private var heading: String {
        let account = model.accountName(model.importer.accountId) ?? ""
        let lines = counted("^[\(details.lines) line](inflect: true)")
        return "\(details.fileName) · \(String(localized: "\(account), ending \(details.last4)")) · \(lines)"
    }

    private func total(_ list: [Money]) -> String {
        list.isEmpty
            ? String(localized: "Nothing") : list.map { model.money($0.amount, $0.currency) }.joined(separator: " + ")
    }

    @ViewBuilder private func rows(_ title: LocalizedStringKey, _ rows: [Transaction]) -> some View {
        if !rows.isEmpty {
            DisclosureGroup {
                ForEach(rows) { row in
                    LabeledContent {
                        Text(model.money(row.signedAmount, row.currency, signed: row.isMoneyIn))
                    } label: {
                        Text(row.title)
                        Text(row.occurredAt.formatted(
                            Date.FormatStyle(timeZone: model.timezone).day().month(.abbreviated)))
                    }
                }
            } label: {
                LabeledContent(title, value: rows.count.formatted())
            }
        }
    }
}

private struct ChoicePicker: View {
    @Environment(AppModel.self) private var model
    let details: OpenedStatement.Details
    let choice: ImportPreview.Choice

    private enum Answer: Hashable { case undecided, none, text(String) }

    var body: some View {
        let answer = Binding<Answer> {
            switch model.importer.picks[choice.position] {
            case .none: .undecided
            case .some(.none): .none
            case .some(.some(let id)): .text(id)
            }
        } set: { new in
            let text: String? = if case .text(let id) = new { id } else { nil }
            Task { await model.importer.pick(text, line: choice.position, in: details) }
        }
        Picker(selection: answer) {
            ForEach(choice.options) { Text(describe($0)).tag(Answer.text($0.id)) }
            Text("None of them").tag(Answer.none)
        } label: {
            let name = choice.name ?? String(localized: kindName(choice.kind))
            Text(verbatim: "\(dayText(choice.postedOn)), \(model.money(choice.amount, choice.currency)), \(name)")
        }
        .pickerStyle(.radioGroup)
    }

    private func describe(_ row: Transaction) -> String {
        let style = Date.FormatStyle(timeZone: model.timezone).day().month(.abbreviated).hour().minute()
        return "\(row.title), \(row.occurredAt.formatted(style))"
    }
}
