import AppKit
import PassbookKit
import SwiftUI
import Testing

@testable import PassbookUI

/// Draws every screen, light and dark, into the directory PASSBOOK_PICTURES names.
@MainActor @Suite(.enabled(if: ProcessInfo.processInfo.environment["PASSBOOK_PICTURES"] != nil), .serialized)
struct Pictures {
    @Test func draw() async throws {
        let demo = try Demo()
        let model = try await demo.model()
        for page in Page.allCases {
            model.page = page
            try await shoot(page.rawValue, MainWindow(), model)
        }
        model.showTransactions(picked: model.overview?.recent.first?.id)
        try await shoot("transactions-detail", MainWindow(), model)
        let cafes: TransactionPage = try await model.client.call(
            "transactions", TransactionFilter(category: "eating_out").params)
        if let cafe = cafes.transactions.first {
            await model.setNote(cafe, "Breakfast with Sam")
            try await shoot("category-detail", TransactionDetail(id: cafe.id), model, width: 300, height: 760)
            let row: PassbookKit.Transaction = try await model.client.call("transaction", ["id": .string(cafe.id)])
            try await shoot(
                "category-change", Form { CategorySection(row: row, chosen: "groceries") }.formStyle(.grouped), model,
                width: 300, height: 420)
            await model.categorise(cafe, as: "groceries", match: nil)
            try await shoot("category-detail-alone", TransactionDetail(id: cafe.id), model, width: 300, height: 760)
            await model.categorise(cafe, as: "eating_out", match: "corner cafe")
            await model.saveCategory(nil, name: "Coffee")
        }
        try await shootDevices(model)
        let gaps: TransactionPage = try await model.client.call("transactions", TransactionFilter(show: .gaps).params)
        if let gap = gaps.transactions.first {
            model.showTransactions(picked: gap.id)
            try await shoot("transactions-gap", MainWindow(), model)
            // The inspector stays empty in a picture of the window.
            try await shoot("gap-detail", TransactionDetail(id: gap.id), model, width: 300, height: 760)
            await model.nameGap(gap, kind: "purchase", name: "Corner Shop", date: gap.occurredAt)
            try await shoot("transactions-gap-named", MainWindow(), model)
            try await shoot("gap-detail-named", TransactionDetail(id: gap.id), model, width: 300, height: 480)
            await model.forgetGap(gap)
            let found: GapPurchases = try await model.client.call("gap.purchases", ["id": .string(gap.id)])
            if let purchase = found.purchases.first {
                await model.addGap(gap, to: purchase)
                try await shoot("transactions-gap-added", MainWindow(), model)
                try await shoot("gap-detail-added", TransactionDetail(id: purchase.id), model, width: 300, height: 600)
                await model.forgetGap(purchase)
            }
        }
        model.picked = nil
        model.page = .overview
        try await shoot("overview-narrow", MainWindow(), model, width: 760)
        model.page = .statements
        await model.importer.open(demo.statement)
        try await shoot("import-1-password", MainWindow(), model)
        await model.importer.open(demo.statement, password: "demo")
        try await shoot("import-2-account", MainWindow(), model)
        guard case .account(let details) = model.importer.step else { Issue.record("no account step"); return }
        await model.importer.choose("qnb:SAVPLUS1", for: details)
        try await shoot("import-3-preview", MainWindow(), model, height: 1000)
        await model.importer.save(details)
        try await shoot("statements-after", MainWindow(), model)
        // Without a permission the setup waits here.
        try FileManager.default.moveItem(
            at: demo.dir.appending(path: "chat.db"), to: demo.dir.appending(path: "away.db"))
        await model.refresh()
        try await shoot("setup-messages", SetupView(), model, width: 760, height: 560)
        try "".write(to: demo.dir.appending(path: "chat.db"), atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes(
            [.posixPermissions: 0], ofItemAtPath: demo.dir.appending(path: "chat.db").path)
        await model.refresh()
        try await shoot("health-problem", HealthPage(), model)
        try await shoot("setup-permission", SetupView(), model, width: 760, height: 560)
        try await shoot("setup-done", SetupView(step: .done), model, width: 760, height: 560)
        try await shoot("settings-general", GeneralSettings(), model, width: 540, height: 460)
        await model.removeFromLedger("qnb:SAVPLUS9")
        try await shoot("settings-accounts", AccountSettings(), model, width: 540, height: 1250)
        try await shoot("settings-categories", CategorySettings(), model, width: 540, height: 1100)
        try await shoot("settings-privacy", PrivacySettings(), model, width: 540, height: 460)
        try await shoot("settings-updates", UpdateSettings(), model, width: 540, height: 460)
        model.hideAmounts = true
        model.page = .overview
        try await shoot("overview-hidden", MainWindow(), model)
    }

    private func shootDevices(_ model: AppModel) async throws {
        let first = Device(id: "first", name: "First token", mayChange: false, createdAt: nil, lastSeenAt: nil)
        let phone = Device(
            id: "a", name: "My phone", mayChange: true, createdAt: .now, lastSeenAt: .now.addingTimeInterval(-7200))
        for mode in [SharingMode.off, .tailscale, .cloudflare] {
            let new = Device(id: "b", name: "Claude", mayChange: false, createdAt: .now, lastSeenAt: nil)
            let section = DevicesSection(
                mode: mode, devices: [first, phone, new], isWorking: false, add: {}, replaceFirst: {})
            try await shoot(
                "devices-\(mode.rawValue)", Form { section }.formStyle(.grouped), model, width: 640, height: 370)
        }
        _ = try await model.addDevice(name: "My phone", mayChange: true)
        model.page = .sharing
        try await shoot("sharing-devices", MainWindow(), model, height: 820)
        try await shoot("device-1-add", AddDevice(), model, width: 420, height: 290)
        let token = try await model.addDevice(name: "Claude", mayChange: false).token
        try await shoot(
            "device-2-token", AddDevice(step: .token(token, name: "Claude")), model, width: 420, height: 230)
        let pairing = try await model.pairDevice(name: "Tablet", mayChange: false)
        try await shoot("device-2-code", AddDevice(step: .pairing(pairing)), model, width: 420, height: 400)
        let ended = Pairing(address: pairing.address, expiresAt: .now)
        try await shoot("device-3-ended", AddDevice(step: .pairing(ended)), model, width: 420, height: 380)
        try await shoot("device-3-paired", AddDevice(step: .paired(name: "Tablet")), model, width: 420, height: 340)
    }

    private func shoot(
        _ name: String, _ view: some View, _ model: AppModel, width: CGFloat = 1080, height: CGFloat = 720
    ) async throws {
        let dir = URL(filePath: ProcessInfo.processInfo.environment["PASSBOOK_PICTURES"] ?? "")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        for dark in [false, true] {
            let host = NSHostingController(rootView: view.environment(model))
            let window = NSWindow(contentViewController: host)
            window.styleMask = [.titled, .closable, .resizable, .fullSizeContentView]
            window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            window.setContentSize(NSSize(width: width, height: height))
            window.setFrameOrigin(NSPoint(x: -5000, y: -5000))
            window.orderFrontRegardless()
            try await Task.sleep(for: .milliseconds(700))
            let frame = try #require(window.contentView?.superview)
            let picture = try #require(frame.bitmapImageRepForCachingDisplay(in: frame.bounds))
            frame.cacheDisplay(in: frame.bounds, to: picture)
            try picture.representation(using: .png, properties: [:])?
                .write(to: dir.appending(path: "\(name)\(dark ? "-dark" : "").png"))
            window.orderOut(nil)
        }
    }
}
