// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "Passbook",
    defaultLocalization: "en",
    platforms: [.macOS(.v26)],
    targets: [
        // Talks to `passbook app` and holds what it answers. No interface.
        .target(name: "PassbookKit"),
        // Every window. A library, so that tests can draw it.
        .target(
            name: "PassbookUI", dependencies: ["PassbookKit"],
            swiftSettings: [.defaultIsolation(MainActor.self)]),
        .executableTarget(
            name: "Passbook", dependencies: ["PassbookUI"],
            swiftSettings: [.defaultIsolation(MainActor.self)]),
        .testTarget(name: "PassbookTests", dependencies: ["PassbookKit", "PassbookUI"]),
    ]
)
