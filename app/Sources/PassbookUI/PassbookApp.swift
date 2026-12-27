import AppKit
import PassbookKit
import SwiftUI
import UserNotifications

public struct PassbookApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate

    public init() {}

    public var body: some Scene {
        Window("passbook", id: "main") {
            MainWindow().environment(delegate.model)
                .onAppear { NSApp.setActivationPolicy(.regular) }
                // With no window left it is a menu bar app.
                .onDisappear { NSApp.setActivationPolicy(.accessory) }
        }
        .defaultSize(width: 1080, height: 720)
        .defaultLaunchBehavior(delegate.openedAtLogin ? .suppressed : .presented)
        .commands {
            CommandGroup(after: .appInfo) {
                Button("Check for new texts") { Task { await delegate.model.checkNow() } }
                    .keyboardShortcut("r")
            }
        }
        Settings { SettingsView().environment(delegate.model) }
        MenuBarExtra {
            MenuContent().environment(delegate.model)
        } label: {
            MenuIcon().environment(delegate.model)
        }
        .menuBarExtraStyle(.menu)
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
    let model = AppModel(client: PassbookClient(binary: AppDelegate.binary))
    /// macOS says so in the event that opens the app.
    private(set) lazy var openedAtLogin: Bool = {
        let event = NSAppleEventManager.shared().currentAppleEvent
        return event?.eventID == kAEOpenApplication
            && event?.paramDescriptor(forKeyword: keyAEPropData)?.enumCodeValue == keyAELaunchedAsLogInItem
    }()

    /// The program inside the app. `PASSBOOK_BINARY` names another while working on the app.
    private static var binary: URL {
        #if DEBUG
            if let path = ProcessInfo.processInfo.environment["PASSBOOK_BINARY"] { return URL(filePath: path) }
        #endif
        return Bundle.main.bundleURL.appending(path: "Contents/Helpers/passbook")
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        model.notify = { [weak self] problem in self?.tell(problem) }
        model.start()
        if openedAtLogin { NSApp.setActivationPolicy(.accessory) }
        if Bundle.main.bundleIdentifier != nil { UNUserNotificationCenter.current().delegate = self }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    /// Asks for permission with the first thing there is to say, and never says an amount.
    private func tell(_ problem: Problem) {
        guard Bundle.main.bundleIdentifier != nil else { return }
        let title = String(localized: problem.title)
        Task {
            let center = UNUserNotificationCenter.current()
            guard (try? await center.requestAuthorization(options: [.alert])) == true else { return }
            let content = UNMutableNotificationContent()
            content.title = title
            content.body = String(localized: "Open passbook to see what to do.")
            try? await center.add(UNNotificationRequest(identifier: "problem", content: content, trigger: nil))
        }
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse
    ) async {
        await MainActor.run {
            model.page = .health
            NSApp.activate()
        }
    }
}
