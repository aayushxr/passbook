import CoreServices
import Foundation

/// Says when something wrote to the ledger.
public enum LedgerWatch {
    /// One element for each change, or for several close together. Reading the ledger is not one.
    public static func changes(of ledger: URL) -> AsyncStream<Void> {
        AsyncStream(bufferingPolicy: .bufferingNewest(1)) { continuation in
            let watcher = Watcher(ledger: ledger) { continuation.yield() }
            continuation.onTermination = { _ in watcher.stop() }
            watcher.start()
        }
    }

    /// Watches the folder: SQLite removes the write-ahead log and makes it again.
    private final class Watcher: @unchecked Sendable {
        private let ledger: URL
        private let changed: @Sendable () -> Void
        // Everything below is used on this queue only.
        private let queue = DispatchQueue(label: "io.github.aayushxr.passbook.ledger")
        private var stream: FSEventStreamRef?
        private var last: [Stamp?] = []

        private struct Stamp: Equatable {
            let size: Int
            let date: Date
        }

        init(ledger: URL, changed: @escaping @Sendable () -> Void) {
            self.ledger = ledger
            self.changed = changed
        }

        func start() {
            queue.sync {
                last = stamps()
                // The stream keeps the watcher alive until it is released.
                var context = FSEventStreamContext(
                    version: 0, info: Unmanaged.passUnretained(self).toOpaque(),
                    retain: { info in
                        _ = info.map { Unmanaged<Watcher>.fromOpaque($0).retain() }
                        return info
                    },
                    release: { info in info.map { Unmanaged<Watcher>.fromOpaque($0).release() } },
                    copyDescription: nil)
                stream = FSEventStreamCreate(
                    nil,
                    { _, info, _, _, _, _ in
                        info.map { Unmanaged<Watcher>.fromOpaque($0).takeUnretainedValue().look() }
                    },
                    &context, [ledger.deletingLastPathComponent().path] as CFArray,
                    FSEventStreamEventId(kFSEventStreamEventIdSinceNow), 0.3,
                    FSEventStreamCreateFlags(kFSEventStreamCreateFlagFileEvents))
                guard let stream else { return }
                FSEventStreamSetDispatchQueue(stream, queue)
                FSEventStreamStart(stream)
            }
        }

        func stop() {
            queue.async { [self] in
                guard let stream else { return }
                FSEventStreamStop(stream)
                FSEventStreamInvalidate(stream)
                FSEventStreamRelease(stream)
                self.stream = nil
            }
        }

        private func look() {
            let now = stamps()
            guard now != last else { return }
            last = now
            changed()
        }

        /// The ledger and its write-ahead log. An empty log says nothing: reading can make one.
        private func stamps() -> [Stamp?] {
            [ledger.path, ledger.path + "-wal"].map { path in
                guard let found = try? FileManager.default.attributesOfItem(atPath: path),
                    let size = found[.size] as? Int, size > 0,
                    let date = found[.modificationDate] as? Date
                else { return nil }
                return Stamp(size: size, date: date)
            }
        }
    }
}
