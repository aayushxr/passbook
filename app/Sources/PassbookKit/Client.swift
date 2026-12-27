import Foundation

/// A request that passbook turned down. The message is written for the user to read.
public struct PassbookError: LocalizedError, Sendable, Equatable {
    public let code: String
    public let message: String
    /// passbook writes for a terminal, where a message starts small.
    public var errorDescription: String? {
        message.hasPrefix("passbook") ? message : message.prefix(1).uppercased() + message.dropFirst()
    }

    public init(code: String, message: String) {
        self.code = code
        self.message = message
    }
}

/// A value inside a request.
public enum JSONValue: Encodable, Sendable, ExpressibleByStringLiteral, ExpressibleByBooleanLiteral,
    ExpressibleByIntegerLiteral, ExpressibleByNilLiteral
{
    case string(String), number(Decimal), bool(Bool), null
    case list([String]), object([String: JSONValue])

    public init(stringLiteral value: String) { self = .string(value) }
    public init(booleanLiteral value: Bool) { self = .bool(value) }
    public init(integerLiteral value: Int) { self = .number(Decimal(value)) }
    public init(nilLiteral: ()) { self = .null }

    public func encode(to encoder: Encoder) throws {
        var box = encoder.singleValueContainer()
        switch self {
        case .string(let value): try box.encode(value)
        case .number(let value): try box.encode(value)
        case .bool(let value): try box.encode(value)
        case .null: try box.encodeNil()
        case .list(let value): try box.encode(value)
        case .object(let value): try box.encode(value)
        }
    }
}

/// Runs the passbook program inside the app and asks it things (SPEC 19.1). The program starts
/// with the first request, and again if it ever ends.
public actor PassbookClient {
    private struct Request: Encodable {
        let id: Int
        let method: String
        let params: [String: JSONValue]
    }

    private struct Head: Decodable {
        struct Failure: Decodable {
            let code: String
            let message: String
        }
        let id: Int?
        let error: Failure?
    }

    private struct Body<Result: Decodable>: Decodable {
        let result: Result
    }

    private struct Connection {
        let process: Process
        let input: FileHandle
        let number: Int
    }

    private let binary: URL
    private let environment: [String: String]
    private var connection: Connection?
    private var started = 0
    private var lastID = 0
    private var waiting: [Int: CheckedContinuation<Data, Error>] = [:]

    public init(binary: URL, environment: [String: String] = ProcessInfo.processInfo.environment) {
        self.binary = binary
        // An app opened from the Finder gets a short PATH, without Homebrew or ~/.local/bin.
        var environment = environment
        let home = environment["HOME"] ?? NSHomeDirectory()
        let places = ["\(home)/.local/bin", "/opt/homebrew/bin", "/usr/local/bin"]
        let path = environment["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin"
        environment["PATH"] = ([path] + places).joined(separator: ":")
        self.environment = environment
    }

    public func call<Result: Decodable & Sendable>(
        _ method: String, _ params: [String: JSONValue] = [:], as: Result.Type = Result.self
    ) async throws -> Result {
        try Self.decoder.decode(Body<Result>.self, from: try await send(method, params)).result
    }

    /// For a method whose answer says nothing more than that it worked.
    public func run(_ method: String, _ params: [String: JSONValue] = [:]) async throws {
        _ = try await send(method, params)
    }

    private func send(_ method: String, _ params: [String: JSONValue]) async throws -> Data {
        let connection = try connect()
        lastID += 1
        let id = lastID
        var line = try JSONEncoder().encode(Request(id: id, method: method, params: params))
        line.append(0x0A)
        return try await withCheckedThrowingContinuation { continuation in
            waiting[id] = continuation
            do {
                try connection.input.write(contentsOf: line)
            } catch {
                waiting[id] = nil
                continuation.resume(throwing: Self.stopped)
            }
        }
    }

    private static let stopped = PassbookError(
        code: "Stopped", message: String(localized: "passbook stopped unexpectedly. Try again."))

    private func connect() throws -> Connection {
        if let connection, connection.process.isRunning { return connection }
        let process = Process()
        let (input, output) = (Pipe(), Pipe())
        process.executableURL = binary
        process.arguments = ["app"]
        process.environment = environment
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        // A program that is gone must give an error here and not end the app.
        _ = fcntl(input.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1)
        do {
            try process.run()
        } catch {
            throw PassbookError(
                code: "NotFound",
                message: String(localized: "The passbook program inside this app is missing. Install the app again."))
        }

        let (chunks, sink) = AsyncStream<Data>.makeStream()
        output.fileHandleForReading.readabilityHandler = { handle in
            let data = handle.availableData
            if data.isEmpty {
                handle.readabilityHandler = nil
                sink.finish()
            } else {
                sink.yield(data)
            }
        }
        started += 1
        let number = started
        let new = Connection(process: process, input: input.fileHandleForWriting, number: number)
        connection = new
        Task {
            // Split on the newline byte only. A text can hold other line separators.
            var rest = Data()
            for await chunk in chunks {
                rest.append(chunk)
                while let end = rest.firstIndex(of: 0x0A) {
                    receive(Data(rest[rest.startIndex..<end]))
                    rest = Data(rest[rest.index(after: end)...])
                }
            }
            ended(number)
        }
        return new
    }

    private func receive(_ line: Data) {
        guard let head = try? Self.decoder.decode(Head.self, from: line), let id = head.id,
            let continuation = waiting.removeValue(forKey: id)
        else { return }
        if let error = head.error {
            continuation.resume(throwing: PassbookError(code: error.code, message: error.message))
        } else {
            continuation.resume(returning: line)
        }
    }

    private func ended(_ number: Int) {
        guard connection?.number == number else { return }
        connection = nil
        let left = waiting.values
        waiting = [:]
        for continuation in left { continuation.resume(throwing: Self.stopped) }
    }

    static let decoder: JSONDecoder = {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        decoder.dateDecodingStrategy = .iso8601
        return decoder
    }()
}
