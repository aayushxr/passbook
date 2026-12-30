import CoreImage.CIFilterBuiltins
import PassbookKit
import SwiftUI

/// The devices that may connect, and the way to add one.
struct DevicesSection: View {
    @Environment(AppModel.self) private var model
    let mode: SharingMode
    /// Nil until they are loaded.
    let devices: [Device]?
    let isWorking: Bool
    let add: () -> Void
    let replaceFirst: () -> Void
    @State private var removing: Device?

    var body: some View {
        Section {
            ForEach(devices ?? []) { line($0) }
            if mode == .off {
                Text("Choose who can reach passbook first. Then you can add a device.").foregroundStyle(.secondary)
            } else {
                HStack {
                    if devices?.isEmpty == true { Text("None yet").foregroundStyle(.secondary) }
                    Spacer()
                    Button("Add a device…", action: add).disabled(isWorking)
                }
            }
        } header: {
            Text("Added devices")
        } footer: {
            if mode == .tailscale {
                Text("Your Tailscale devices can read without being added. Add one to let it change categories and notes.")
            }
        }
        .confirmationDialog(
            "Remove \(removing?.name ?? "")?",
            isPresented: Binding { removing != nil } set: { if !$0 { removing = nil } }, presenting: removing
        ) { device in
            Button("Remove", role: .destructive) { Task { await model.removeDevice(device) } }
        } message: { device in
            if device.isFirst {
                Text("Every app that uses this token stops working.")
            } else if mode == .tailscale {
                Text("It can no longer change anything. Your Tailscale devices can still read.")
            } else {
                Text("Its token stops working. To use it again, add it again.")
            }
        }
    }

    @ViewBuilder private func line(_ device: Device) -> some View {
        TwoLines(title: Text(verbatim: device.name), detail: detail(device)) {
            if device.isFirst {
                Button("Replace…", action: replaceFirst).disabled(isWorking)
            } else {
                // The form would stretch a toggle that shows its own label.
                Text("May change things").foregroundStyle(.secondary).accessibilityHidden(true)
                Toggle("May change things", isOn: Binding { device.mayChange } set: { on in
                    Task { await model.allowDevice(device, on) }
                })
                .toggleStyle(.switch).controlSize(.small).labelsHidden()
                .help("Lets it change categories and notes, and say what a gap was")
            }
            Button("Remove", systemImage: "minus.circle") { removing = device }
                .labelStyle(.iconOnly).buttonStyle(.borderless).help("Remove").disabled(isWorking)
        }
    }

    private func detail(_ device: Device) -> Text {
        if device.isFirst { return Text("From an older passbook. It can only read.") }
        guard let seen = device.lastSeenAt else { return Text("Not seen yet") }
        return Text("Last seen \(min(seen, .now).formatted(.relative(presentation: .named)))")
    }
}

/// The sheet that adds a device. A token or a pairing address is kept here only, so that it is
/// gone when the sheet closes.
struct AddDevice: View {
    enum Step {
        case asking
        case token(String, name: String)
        case pairing(Pairing)
        case paired(name: String)
    }

    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var step: Step
    @State private var name = ""
    @State private var mayChange = false
    @State private var isWorking = false
    @State private var hasExpired = false
    @State private var error: String?
    /// The devices from before the first code, to tell the new one by.
    @State private var known: Set<String>?

    init(step: Step = .asking) { _step = State(initialValue: step) }

    /// passbook takes no longer name than this.
    private var wanted: String { String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(60)) }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            switch step {
            case .asking: asking
            case .token(let token, let name): show(token, for: name)
            case .pairing(let pairing): show(pairing)
            case .paired(let name): paired(name)
            }
        }
        .padding(20)
        .frame(width: 420)
        // The cover does not reach over a sheet.
        .onChange(of: model.isLocked) { if model.isLocked { dismiss() } }
    }

    // MARK: Asking

    @ViewBuilder private var asking: some View {
        Text("Add a device").font(.headline)
        TextField("Name", text: $name, prompt: Text("Name, such as My phone")).labelsHidden()
        Toggle(isOn: $mayChange) {
            Text("May change categories and notes")
            Text("It can also say what a gap was. It can never change what the bank reported.")
        }
        Text("If its app can scan, show a QR code. For any other app, make a token to paste.")
            .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        problem
        HStack {
            Button("Cancel", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction)
            Spacer()
            if isWorking { ProgressView().controlSize(.small) }
            Group {
                Button("Make a token") { work(makeToken) }
                Button("Show QR code") { work(startPairing) }.keyboardShortcut(.defaultAction)
            }
            .disabled(wanted.isEmpty || isWorking)
        }
    }

    @ViewBuilder private var problem: some View {
        if let error {
            Text(error).foregroundStyle(.red).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func makeToken() async throws {
        let added = try await model.addDevice(name: wanted, mayChange: mayChange)
        step = .token(added.token, name: added.device.name)
    }

    private func startPairing() async throws {
        if known == nil { known = Set(try await model.loadDevices().map(\.id)) }
        let pairing = try await model.pairDevice(name: wanted, mayChange: mayChange)
        hasExpired = false
        step = .pairing(pairing)
    }

    private func work(_ action: @escaping () async throws -> Void) {
        isWorking = true
        error = nil
        Task {
            do { try await action() } catch { self.error = error.localizedDescription }
            isWorking = false
        }
    }

    // MARK: A token

    @ViewBuilder private func show(_ token: String, for name: String) -> some View {
        Text("Token for \(name)").font(.headline)
        // On one line, since a second one would begin with a hyphen that is not in the token.
        Text(verbatim: token).font(.callout.monospaced()).textSelection(.enabled)
            .lineLimit(1).minimumScaleFactor(0.7)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(10).background(.quaternary.opacity(0.5), in: .rect(cornerRadius: 8))
        Text("passbook shows this once. Copy it now and paste it into the other app.")
            .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        HStack {
            CopyButton(title: "Copy token") { token }
            Spacer()
            Button("Done") { dismiss() }.keyboardShortcut(.defaultAction)
        }
    }

    // MARK: A QR code

    @ViewBuilder private func show(_ pairing: Pairing) -> some View {
        if !hasExpired { Text("Scan this with the other device").font(.headline) }
        Group {
            if hasExpired {
                ContentUnavailableView {
                    Label("This code has stopped working", systemImage: "clock")
                } actions: {
                    Button("New code") { work(startPairing) }.disabled(isWorking)
                }
            } else {
                QRCode(text: pairing.address)
            }
        }
        .frame(height: 240).frame(maxWidth: .infinity)
        .task(id: pairing.address) { await wait(for: pairing) }
        if !hasExpired {
            Text("It works once, and stops working in \(Text(timerInterval: Date.now...max(.now, pairing.expiresAt), showsHours: false)).")
                .monospacedDigit().foregroundStyle(.secondary).frame(maxWidth: .infinity)
        }
        problem
        HStack {
            Spacer()
            Button("Cancel", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction)
        }
    }

    /// Goes on after the code has ended, for a device that used it in its last moment.
    private func wait(for pairing: Pairing) async {
        while !Task.isCancelled {
            if let device = await model.newDevice(named: wanted, besides: known ?? []) {
                step = .paired(name: device.name)
                return
            }
            guard !Task.isCancelled else { return }
            hasExpired = pairing.expiresAt <= .now
            try? await Task.sleep(for: .seconds(2))
        }
    }

    @ViewBuilder private func paired(_ name: String) -> some View {
        ContentUnavailableView {
            Label("\(name) is connected", systemImage: "checkmark.circle")
        } description: {
            Text("You can remove it on this page at any time.")
        }
        .frame(height: 240)
        HStack {
            Spacer()
            Button("Done") { dismiss() }.keyboardShortcut(.defaultAction)
        }
    }
}

/// Black on white in dark mode too, because some cameras read no other.
struct QRCode: View {
    let text: String

    var body: some View {
        if let image {
            Image(decorative: image, scale: 1).interpolation(.none).resizable().scaledToFit()
                .padding(12).background(.white, in: .rect(cornerRadius: 12))
                .accessibilityElement().accessibilityLabel("QR code").accessibilityAddTraits(.isImage)
        }
    }

    private var image: CGImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        // Large from the start, so that the edges stay sharp.
        let code = filter.outputImage?.samplingNearest().transformed(by: CGAffineTransform(scaleX: 12, y: 12))
        return code.flatMap { CIContext().createCGImage($0, from: $0.extent) }
    }
}
