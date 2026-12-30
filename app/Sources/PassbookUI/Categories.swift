import PassbookKit
import SwiftUI

/// The category of a transaction. Choosing another asks whether the whole shop goes along.
struct CategorySection: View {
    @Environment(AppModel.self) private var model
    let row: Transaction
    @State private var chosen: String?
    @State private var isAlone = false
    @State private var match = ""
    @State private var preview: RulePreview?
    @State private var isSaving = false

    init(row: Transaction) { self.init(row: row, chosen: row.category) }

    init(row: Transaction, chosen: String?) {
        self.row = row
        _chosen = State(initialValue: chosen)
    }

    private var isChanging: Bool { chosen != row.category }
    /// A hidden category stays in the list for a row that is in it.
    private var options: [Category] { model.categories.filter { !$0.hidden || $0.id == row.category } }
    private var hasName: Bool { preview?.match != nil }
    private var count: Int { preview?.count ?? 0 }

    var body: some View {
        Section {
            Picker("Category", selection: $chosen) {
                Text("None").tag(String?.none)
                Divider()
                ForEach(options) { Text($0.name).tag(String?.some($0.id)) }
            }
            if isChanging { change } else { reason }
        }
        .onChange(of: row) { chosen = row.category }
        .task(id: match) { await look() }
    }

    @ViewBuilder private var change: some View {
        if hasName {
            Picker("Change", selection: $isAlone) {
                Text(everyone).tag(false)
                Text("Just this one").tag(true)
            }
            .pickerStyle(.radioGroup).labelsHidden()
            if !isAlone {
                TextField("Name starts with", text: $match)
                if preview?.fits == false {
                    Text("This transaction has another name.").font(.callout).foregroundStyle(.secondary)
                }
            }
        }
        HStack {
            Button("Save") { save() }
                .buttonStyle(.borderedProminent)
                .disabled(isSaving || preview == nil || (hasName && !isAlone && preview?.fits != true))
            Button("Cancel") { chosen = row.category }
        }
    }

    private var everyone: String {
        count > 1
            ? counted("All ^[\(count) transaction](inflect: true) with this name, and later ones")
            : String(localized: "This one, and later ones with this name")
    }

    @ViewBuilder private var reason: some View {
        if row.categorySource == "user" {
            Text("You chose this for this one alone.").font(.callout).foregroundStyle(.secondary)
            Button("Undo") { work { await model.uncategorise(row) } }.disabled(isSaving)
        } else if row.categorySource == "rule" {
            Text("You chose this for every transaction with this name.").font(.callout).foregroundStyle(.secondary)
        }
    }

    /// The first time this gives the name to start from.
    private func look() async {
        let typed = match
        if !typed.isEmpty { try? await Task.sleep(for: .milliseconds(200)) }
        guard !Task.isCancelled else { return }
        let found: RulePreview? = try? await model.client.call(
            "rule.preview", ["id": .string(row.id), "match": preview == nil ? nil : .string(typed)])
        guard !Task.isCancelled, let found else { return }
        if preview == nil, let name = found.match { match = name }
        // An empty field has no name either, and is not the same as a bank that gave none.
        preview = RulePreview(match: found.match ?? (preview?.match), fits: found.fits, count: found.count)
    }

    private func save() {
        work { await model.categorise(row, as: chosen, match: hasName && !isAlone ? match : nil) }
    }

    private func work(_ change: @escaping () async -> Void) {
        isSaving = true
        Task {
            await change()
            isSaving = false
        }
    }
}

struct CategorySettings: View {
    @Environment(AppModel.self) private var model
    @State private var new = ""
    @State private var deleting: Category?

    var body: some View {
        Form {
            Section {
                ForEach(model.categories) { line($0) }
                HStack {
                    TextField("New category", text: $new, prompt: Text("New category")).labelsHidden().onSubmit(add)
                    Button("Add", action: add).disabled(name.isEmpty)
                }
            } footer: {
                Text("A hidden category keeps its transactions. You can no longer choose it for others.")
            }
            Section {
                ForEach(model.rules) { rule in
                    HStack {
                        Text(rule.match)
                        Spacer()
                        Text(model.categoryName(rule.category) ?? String(localized: "None"))
                            .foregroundStyle(.secondary)
                        remove("Forget this name") { Task { await model.deleteRule(rule) } }
                    }
                }
                if model.rules.isEmpty {
                    Text("None yet. Change the category of a transaction to add one.").foregroundStyle(.secondary)
                }
            } header: {
                Text("Names you put in a category")
            }
        }
        .formStyle(.grouped)
        .confirmationDialog(
            "Delete \(deleting?.name ?? "")?", isPresented: Binding { deleting != nil } set: { if !$0 { deleting = nil } },
            presenting: deleting
        ) { category in
            Button("Delete", role: .destructive) { Task { await model.deleteCategory(category) } }
        } message: { _ in
            Text("passbook decides again where its transactions belong.")
        }
    }

    private func line(_ category: Category) -> some View {
        HStack {
            SavingField(title: "Name", saved: category.name, prompt: category.name) { name in
                guard !name.isEmpty else { return }
                await model.saveCategory(category.id, name: name, hidden: category.hidden)
            }
            .labelsHidden().foregroundStyle(category.hidden ? .secondary : .primary)
            if !category.builtin { remove("Delete") { deleting = category } }
            let title: LocalizedStringKey = category.hidden ? "Show" : "Hide"
            Button(title, systemImage: category.hidden ? "eye.slash" : "eye") {
                Task { await model.saveCategory(category.id, name: category.name, hidden: !category.hidden) }
            }
            .labelStyle(.iconOnly).buttonStyle(.borderless).help(title)
        }
    }

    private func remove(_ title: LocalizedStringKey, _ action: @escaping () -> Void) -> some View {
        Button(title, systemImage: "minus.circle", action: action)
            .labelStyle(.iconOnly).buttonStyle(.borderless).help(title)
    }

    private var name: String { new.trimmingCharacters(in: .whitespaces) }

    private func add() {
        guard !name.isEmpty else { return }
        let adding = name
        new = ""
        Task { await model.saveCategory(nil, name: adding) }
    }
}
