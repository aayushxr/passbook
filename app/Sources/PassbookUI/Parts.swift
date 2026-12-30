import PassbookKit
import SwiftUI

struct Badge: View {
    let text: LocalizedStringResource
    var color: Color = .secondary

    var body: some View {
        Text(text).font(.caption).foregroundStyle(color)
            .padding(.horizontal, 7).padding(.vertical, 2)
            .background(color.opacity(0.12), in: .capsule)
    }
}

/// Two lines of text, and something at the end.
struct TwoLines<Trailing: View>: View {
    let title: Text
    let detail: Text
    @ViewBuilder var trailing: Trailing

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                title
                detail.font(.callout).foregroundStyle(.secondary)
            }
            Spacer()
            trailing
        }
        .padding(.vertical, 2)
    }
}

/// Copies something, and says so for a moment.
struct CopyButton: View {
    var title: LocalizedStringResource = "Copy"
    let value: () async -> String?
    @State private var copied = false

    var body: some View {
        Button {
            Task {
                guard let text = await value() else { return }
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(text, forType: .string)
                copied = true
                try? await Task.sleep(for: .seconds(2))
                copied = false
            }
        } label: {
            Text(copied ? "Copied" : title)
        }
    }
}

/// A text field that saves on Return and when the user leaves it.
struct SavingField: View {
    let title: LocalizedStringKey
    let saved: String
    let prompt: String
    let save: (String) async -> Void
    @State private var text = ""
    @FocusState private var isFocused: Bool

    var body: some View {
        TextField(title, text: $text, prompt: Text(verbatim: prompt))
            .focused($isFocused)
            .onAppear { text = saved }
            .onChange(of: saved) { text = saved }
            .onSubmit(commit)
            .onChange(of: isFocused) { if !isFocused { commit() } }
    }

    private func commit() {
        let new = text.trimmingCharacters(in: .whitespaces)
        guard new != saved else { return }
        Task {
            await save(new)
            // After a value that was refused.
            text = saved
        }
    }
}
