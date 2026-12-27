import Foundation
import PassbookKit
import SwiftUI

/// One statement on its way in: choose the file, open it, say which account, look, save.
@Observable
final class ImportModel {
    enum Step {
        case idle
        case working(LocalizedStringResource)
        case locked(wrongPassword: Bool)
        case account(OpenedStatement.Details)
        case preview(OpenedStatement.Details, ImportPreview)
    }

    @ObservationIgnored private let client: PassbookClient
    @ObservationIgnored var didChange: () async -> Void = {}
    private(set) var step = Step.idle
    private(set) var file: URL?
    private(set) var accountId = ""
    /// By line. A line that is not in here is undecided, and a null means none of the texts.
    private(set) var picks: [Int: String?] = [:]
    var error: String?

    init(client: PassbookClient) { self.client = client }

    var isActive: Bool { if case .idle = step { false } else { true } }

    func open(_ url: URL, password: String? = nil) async {
        file = url
        picks = [:]
        await go("Reading the statement") {
            var params: [String: JSONValue] = ["file": .string(url.path)]
            if let password { params["password"] = .string(password) }
            switch try await self.client.call("import.open", params, as: OpenedStatement.self) {
            case .locked(let wrong): self.step = .locked(wrongPassword: wrong)
            case .open(let details):
                if let id = details.accountId {
                    try await self.show(details, id)
                } else {
                    self.accountId = details.accounts.first?.id ?? ""
                    self.step = .account(details)
                }
            }
        }
    }

    func choose(_ id: String, for details: OpenedStatement.Details) async {
        await go("Comparing it with your texts") { try await self.show(details, id) }
    }

    /// `text` is the id of a transaction, or nil for none of them.
    func pick(_ text: String?, line: Int, in details: OpenedStatement.Details) async {
        picks[line] = .some(text)
        do {
            try await show(details, accountId)
        } catch {
            picks[line] = nil
            self.error = error.localizedDescription
        }
    }

    func save(_ details: OpenedStatement.Details) async {
        await go("Saving") {
            try await self.client.run("import.save", self.params(details))
            self.step = .idle
            await self.didChange()
        }
    }

    func cancel() async {
        step = .idle
        try? await client.run("import.close")
    }

    func undo(_ id: String) async {
        do {
            try await client.run("import.undo", ["id": .string(id)])
        } catch {
            self.error = error.localizedDescription
        }
        await didChange()
    }

    private func show(_ details: OpenedStatement.Details, _ id: String) async throws {
        accountId = id
        let preview: ImportPreview = try await client.call("import.preview", params(details))
        step = .preview(details, preview)
    }

    private func params(_ details: OpenedStatement.Details) -> [String: JSONValue] {
        let chosen = picks.map { (String($0.key), $0.value.map(JSONValue.string) ?? .null) }
        return [
            "id": .string(details.id), "account_id": .string(accountId),
            "picks": .object(Dictionary(uniqueKeysWithValues: chosen)),
        ]
    }

    /// Does a slow step. After an error the user is back where they can start again.
    private func go(_ what: LocalizedStringResource, _ work: () async throws -> Void) async {
        step = .working(what)
        do {
            try await work()
        } catch {
            step = .idle
            self.error = error.localizedDescription
        }
    }
}
