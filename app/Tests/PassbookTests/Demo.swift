import Foundation
import PassbookKit
import Testing

@testable import PassbookUI

/// A made-up passbook in a directory of its own, from `scripts/demo.ts`.
final class Demo: Sendable {
    let dir: URL
    let client: PassbookClient

    init() throws {
        let root = URL(filePath: #filePath).appending(path: "../../../..").standardizedFileURL
        dir = FileManager.default.temporaryDirectory.appending(path: "passbook-demo-\(UUID().uuidString)")
            .resolvingSymlinksInPath()
        let process = Process()
        process.executableURL = URL(filePath: "/usr/bin/env")
        process.arguments = ["bun", root.appending(path: "scripts/demo.ts").path, dir.path]
        process.standardOutput = FileHandle.nullDevice
        try process.run()
        process.waitUntilExit()
        try #require(process.terminationStatus == 0)
        client = PassbookClient(binary: dir.appending(path: "passbook"))
    }

    deinit { try? FileManager.default.removeItem(at: dir) }

    var statement: URL { dir.appending(path: "statement.pdf") }

    @MainActor func model() async throws -> AppModel {
        let name = "passbook-tests-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: name))
        let model = AppModel(client: client, defaults: defaults)
        await model.refresh()
        defaults.removePersistentDomain(forName: name)
        return model
    }
}
