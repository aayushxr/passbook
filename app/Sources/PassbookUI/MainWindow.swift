import PassbookKit
import SwiftUI

public struct MainWindow: View {
    @Environment(AppModel.self) private var model

    public init() {}

    public var body: some View {
        @Bindable var model = model
        Group {
            if model.isLocked {
                LockView()
            } else {
                switch model.phase {
                case .loading:
                    if let error = model.loadError {
                        ContentUnavailableView {
                            Label("passbook could not start", systemImage: "exclamationmark.triangle")
                        } description: {
                            Text(error)
                        } actions: {
                            Button("Try again") { Task { await model.refresh() } }
                        }
                    } else {
                        ProgressView()
                    }
                case .setup: SetupView()
                case .ready: pages
                }
            }
        }
        .frame(minWidth: 760, minHeight: 480)
        .task { model.start() }
        .sheet(isPresented: $model.isTakingOver) {
            SetupView(isSheet: true).environment(model).frame(width: 600, height: 540)
        }
        .alert(
            "That did not work",
            isPresented: Binding(get: { model.alert != nil }, set: { if !$0 { model.alert = nil } })
        ) {
            Button("OK") {}
        } message: {
            Text(model.alert ?? "")
        }
    }

    private var pages: some View {
        @Bindable var model = model
        return NavigationSplitView {
            List(Page.allCases, selection: $model.page) { page in
                Label { Text(page.title) } icon: { Image(systemName: page.symbol) }
                    .badge(page == .health && model.problem != nil ? 1 : 0)
                    .tag(page)
            }
            .navigationSplitViewColumnWidth(min: 170, ideal: 190)
        } detail: {
            PageView(page: model.page ?? .overview)
        }
    }
}

struct PageView: View {
    let page: Page

    var body: some View {
        Group {
            switch page {
            case .overview: OverviewPage()
            case .transactions: TransactionsPage()
            case .statements: StatementsPage()
            case .sharing: SharingPage()
            case .health: HealthPage()
            }
        }
        .navigationTitle(Text(page.title))
    }
}

struct LockView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        ContentUnavailableView {
            VStack(spacing: 16) {
                Cover()
                Text("passbook is locked")
            }
        } actions: {
            Button("Unlock") { Task { await model.unlock() } }.keyboardShortcut(.defaultAction)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task { if NSApp.isActive { await model.unlock() } }
    }
}
