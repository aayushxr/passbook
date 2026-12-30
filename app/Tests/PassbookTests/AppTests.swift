import Foundation
import PassbookKit
import Testing

@testable import PassbookUI

@MainActor struct AppTests {
    @Test func loadsWhatIsThere() async throws {
        let demo = try Demo()
        let model = try await demo.model()
        #expect(model.loadError == nil)
        #expect(model.phase == .ready)
        #expect(model.problem == nil)
        // The demo has a server that answers, and no Claude Code.
        #expect(model.apiIsActive)
        #expect(model.mcpIsActive)
        #expect(model.accountName("qnb:SAVPLUS1") == "Everyday savings")
        #expect(model.accountGroups.current.map(\.id) == ["qnb:ESAVERS1", "qnb:SAVPLUS1", "qnb:VISA1"])
        #expect(model.accountGroups.older.map(\.id) == ["qnb:SAVPLUS9"])
    }

    @Test func aMacWithoutALedgerGetsTheSetup() async throws {
        let demo = try Demo()
        try FileManager.default.removeItem(at: demo.dir.appending(path: "data"))
        #expect(try await demo.model().phase == .setup)
    }

    @Test func saysWhatIsWrong() async throws {
        let demo = try Demo()
        let model = try await demo.model()
        var told: [Problem] = []
        model.notify = { told.append($0) }
        try FileManager.default.removeItem(at: demo.dir.appending(path: "chat.db"))
        await model.refresh()
        await model.refresh()
        #expect(model.problem == .noMessages)
        // Once, until it is over.
        #expect(told == [.noMessages])
    }

    @Test func everyFilterIsOneThatPassbookKnows() async throws {
        let demo = try Demo()
        let model = try await demo.model()
        for show in [TransactionFilter.Show.all, .spending, .moneyIn, .gaps, .declined] {
            let filter = TransactionFilter(show: show, accountId: show == .declined ? nil : "qnb:SAVPLUS1")
            let page: TransactionPage = try await model.client.call("transactions", filter.params)
            #expect(!page.transactions.isEmpty, "\(show)")
        }
    }

    @Test func changesASetting() async throws {
        let demo = try Demo()
        let model = try await demo.model()
        await model.change("nickname", ["account_id": "qnb:VISA1", "value": "Travel card"])
        #expect(model.alert == nil)
        #expect(model.accountName("qnb:VISA1") == "Travel card")
        await model.change("nickname", ["account_id": "qnb:VISA1", "value": nil])
        #expect(model.accountName("qnb:VISA1") == "VISA1")
        await model.change("credit_limit", ["account_id": "qnb:VISA1", "value": .number(-5)])
        #expect(model.alert != nil)
    }

    @Test func namesAGapAndAddsItToAPurchase() async throws {
        let demo = try Demo()
        let model = try await demo.model()
        func gaps() async throws -> [Transaction] {
            let page: TransactionPage = try await model.client.call("transactions", TransactionFilter(show: .gaps).params)
            return page.transactions
        }
        let before = try await gaps()
        let gap = try #require(before.first { !$0.isMoneyIn })

        await model.nameGap(gap, kind: "purchase", name: " Corner Shop ", date: gap.occurredAt)
        #expect(model.alert == nil)
        let named: Transaction = try await model.client.call("transaction", ["id": .string(gap.id)])
        #expect(named.title == "Corner Shop")
        #expect(named.spending && named.source == "manual" && !named.hasTime)
        await model.forgetGap(named)
        #expect(try await gaps() == before)

        let found: GapPurchases = try await model.client.call("gap.purchases", ["id": .string(gap.id)])
        let purchase = try #require(found.purchases.first)
        model.picked = gap.id
        await model.addGap(gap, to: purchase)
        #expect(model.picked == purchase.id)
        let larger: Transaction = try await model.client.call("transaction", ["id": .string(purchase.id)])
        #expect(larger.addedAmount == gap.amount)
        #expect(larger.amount == (purchase.amount ?? 0) + (gap.amount ?? 0))
        await model.forgetGap(larger)
        #expect(try await gaps() == before)

        await model.addGap(gap, to: gap)
        #expect(model.alert != nil)
    }

    @Test func showsWhatAnotherProgramWrites() async throws {
        let demo = try Demo()
        let model = try await demo.model()
        model.watchLedger()
        // Reading is no change, or each reload would start the next.
        for _ in 1...3 { await model.refresh() }
        try await Task.sleep(for: .seconds(1.5))
        #expect(model.revision == 1)

        let other = PassbookClient(binary: demo.dir.appending(path: "passbook"))
        try await other.run("settings.set", [
            "name": "nickname", "account_id": "qnb:VISA1", "value": "Travel card",
        ])
        let start = ContinuousClock.now
        while model.accountName("qnb:VISA1") != "Travel card", ContinuousClock.now - start < .seconds(10) {
            try await Task.sleep(for: .milliseconds(50))
        }
        #expect(model.accountName("qnb:VISA1") == "Travel card")
        let shown = model.revision
        try await Task.sleep(for: .seconds(1.5))
        #expect(model.revision <= shown + 1)
    }

    @Test func showsAFeeOnItsTransfer() async throws {
        let demo = try Demo()
        let model = try await demo.model()
        let page: TransactionPage = try await model.client.call("transactions", ["limit": 100])
        let fee = try #require(page.transactions.first { $0.feeOf != nil })
        let transfer = try #require(page.transactions.first { $0.id == fee.feeOf })
        #expect(fee.kind == "fee")
        #expect(transfer.feeId == fee.id)
        #expect(transfer.feeAmount == 0.5)
        #expect(transfer.amount == 4500)
        #expect(!page.transactions.withFeesOnTransfers.contains(fee))
        // By itself, as when only fees are shown, it has a line of its own.
        #expect([fee].withFeesOnTransfers == [fee])
    }

    @Test func removesACardAndABankAndPutsThemBack() async throws {
        let demo = try Demo()
        let model = try await demo.model()
        let before = try #require(model.overview?.accounts)
        model.filter.accountId = "qnb:VISA2"
        await model.removeFromLedger("qnb:VISA2")
        #expect(model.alert == nil)
        #expect(model.filter.accountId == nil)
        #expect(model.overview?.accounts.map(\.id) == before.map(\.id).filter { $0 != "qnb:VISA2" })
        #expect(model.settings?.removed == ["qnb:VISA2"])
        await model.putBack("qnb:VISA2")
        #expect(model.overview?.accounts == before)

        await model.removeFromLedger("qnb")
        #expect(model.overview?.accounts == [])
        #expect(model.phase == .ready)
        await model.putBack("qnb")
        #expect(model.alert == nil)
        #expect(model.overview?.accounts == before)
    }

    @Test func putsAShopInACategory() async throws {
        let demo = try Demo()
        let model = try await demo.model()
        func rows(_ category: String) async throws -> [Transaction] {
            let filter = TransactionFilter(category: category)
            let page: TransactionPage = try await model.client.call("transactions", filter.params)
            return page.transactions
        }
        let cafe = try #require(try await rows("eating_out").first { $0.title == "Corner Cafe" })
        let count = try await rows("eating_out").count
        #expect(cafe.categorySource == "list" && cafe.canHaveCategory)
        let preview: RulePreview = try await model.client.call("rule.preview", ["id": .string(cafe.id), "match": nil])
        #expect(preview.match == "corner cafe" && preview.fits && preview.count > 1)

        await model.saveCategory(nil, name: "Coffee")
        let coffee = try #require(model.categories.last)
        #expect(model.alert == nil && coffee.name == "Coffee" && !coffee.builtin)
        await model.categorise(cafe, as: coffee.id, match: preview.match)
        #expect(try await rows(coffee.id).count == preview.count)
        #expect(model.rules.map(\.match) == ["corner cafe"])

        // One of them alone, and back.
        await model.categorise(cafe, as: nil, match: nil)
        #expect(try await rows(coffee.id).count == preview.count - 1)
        #expect(try await rows(TransactionFilter.noCategory).contains { $0.id == cafe.id && $0.categorySource == "user" })
        await model.uncategorise(cafe)
        await model.setNote(cafe, "With Sam")
        #expect(try await rows(coffee.id).first { $0.id == cafe.id }?.note == "With Sam")

        await model.deleteCategory(coffee)
        #expect(model.alert == nil && model.rules.isEmpty)
        #expect(try await rows("eating_out").count == count)

        let builtin = try #require(model.categories.first)
        await model.saveCategory(builtin.id, name: "Food", hidden: true)
        #expect(model.categories.first?.name == "Food" && model.categories.first?.hidden == true)
        await model.deleteCategory(builtin)
        #expect(model.alert != nil)
    }

    @Test func addsAndRemovesDevices() async throws {
        let demo = try Demo()
        let model = try await demo.model()
        #expect(try await model.loadDevices().isEmpty)

        let phone = try await model.addDevice(name: "Phone", mayChange: false)
        #expect(phone.token.hasPrefix("pb_"))
        #expect(model.devices == [phone.device])
        #expect(!phone.device.mayChange && !phone.device.isFirst && phone.device.lastSeenAt == nil)
        await model.allowDevice(phone.device, true)
        #expect(model.devices?.first?.mayChange == true)

        let pairing = try await model.pairDevice(name: "Tablet", mayChange: false)
        let address = try #require(URLComponents(string: pairing.address))
        #expect(address.scheme == "passbook" && address.host == "pair")
        #expect(address.queryItems?.first { $0.name == "address" }?.value == "https://passbook.example.com")
        #expect(address.queryItems?.first { $0.name == "code" }?.value?.isEmpty == false)
        #expect(pairing.expiresAt > .now && pairing.expiresAt < .now.addingTimeInterval(301))
        // The code alone adds nothing. The device is noticed once it is there.
        let known = Set([phone.device.id])
        #expect(await model.newDevice(named: "Tablet", besides: known) == nil)
        let tablet = try await model.addDevice(name: "Tablet", mayChange: false)
        #expect(await model.newDevice(named: "Tablet", besides: known) == tablet.device)

        await model.removeDevice(phone.device)
        #expect(model.alert == nil && model.devices == [tablet.device])
        await model.removeDevice(phone.device)
        #expect(model.alert != nil)
        await #expect(throws: PassbookError.self) { try await model.addDevice(name: "", mayChange: false) }
    }

    @Test func importsAStatementAndTakesItOut() async throws {
        let demo = try Demo()
        let model = try await demo.model()
        let gaps = try #require(model.overview?.status.gaps)
        let importer = model.importer

        await importer.open(demo.statement)
        guard case .locked(wrongPassword: false) = importer.step else { Issue.record("\(importer.step)"); return }
        await importer.open(demo.statement, password: "wrong")
        guard case .locked(wrongPassword: true) = importer.step else { Issue.record("\(importer.step)"); return }
        await importer.open(demo.statement, password: "demo")
        guard case .account(let details) = importer.step else { Issue.record("\(importer.step)"); return }
        await importer.choose("qnb:SAVPLUS1", for: details)
        guard case .preview(_, let preview) = importer.step else { Issue.record("\(importer.step)"); return }
        let choice = try #require(preview.choices.first)

        await importer.pick(choice.options[0].id, line: choice.position, in: details)
        #expect(importer.error == nil)
        guard case .preview(_, let decided) = importer.step else { Issue.record("\(importer.step)"); return }
        #expect(decided.undecided == preview.undecided - 1)

        await importer.save(details)
        #expect(importer.error == nil)
        #expect(!importer.isActive)
        #expect(try #require(model.overview?.status.gaps) < gaps)

        let list: StatementList = try await model.client.call("statements")
        await importer.undo(try #require(list.statements.first).id)
        #expect(model.overview?.status.gaps == gaps)
    }

    @Test func aFileThatIsNoStatementSaysSo() async throws {
        let demo = try Demo()
        let model = try await demo.model()
        await model.importer.open(demo.dir.appending(path: "chat.db"))
        #expect(model.importer.error != nil)
        #expect(!model.importer.isActive)
    }

    @Test func hidesAmounts() async throws {
        let model = try await Demo().model()
        #expect(model.money(-12.5, "QAR").contains("12.50"))
        model.hideAmounts = true
        #expect(!model.money(-12.5, "QAR").contains("12"))
    }

    @Test func namesAndFigures() async throws {
        #expect(readable("PALM GROCERY DOHA") == "Palm Grocery Doha")
        #expect(readable("AL RAYYAN ATM 12") == "Al Rayyan ATM 12")
        #expect(readable("COMM. BANK OF AL-SADD") == "Comm. Bank of Al-Sadd")
        #expect(readable("QNB RIDE APP") == "QNB Ride App")
        #expect(readable("SHOP.EXAMPLE/BILL") == "SHOP.EXAMPLE/BILL")
        #expect(readable("iStore") == "iStore")
        let model = try await Demo().model()
        #expect(model.mainCurrency == "QAR")
        #expect(model.digits(1204.5, "QAR") == Decimal(1204.5).formatted(.number.precision(.fractionLength(2))))
        #expect(minorDigits("KWD") == 3)
        model.hideAmounts = true
        #expect(model.digits(1204.5, "QAR") == "••••")
    }

    @Test func months() {
        #expect(previousMonth("2026-01-09") == "2025-12")
        #expect(previousMonth("2026-12-09") == "2026-11")
        #expect(day("2026-12-09") == Date(timeIntervalSince1970: 1_796_774_400))
    }
}

struct ClientTests {
    @Test func startsTheProgramAgainAfterItEnds() async throws {
        let demo = try Demo()
        let _: Installed = try await demo.client.call("state")
        let kill = Process()
        kill.executableURL = URL(filePath: "/usr/bin/pkill")
        kill.arguments = ["-f", "answer \(demo.dir.path)"]
        try kill.run()
        kill.waitUntilExit()
        try await Task.sleep(for: .milliseconds(300))
        let _: Installed = try await demo.client.call("state")
    }

    @Test func passesOnWhatPassbookRefuses() async throws {
        let demo = try Demo()
        await #expect(throws: PassbookError.self) { try await demo.client.run("no.such.method") }
    }

    @Test func aMissingProgramIsAnError() async throws {
        let client = PassbookClient(binary: URL(filePath: "/nowhere/passbook"))
        await #expect(throws: (any Error).self) { try await client.run("state") }
    }
}
