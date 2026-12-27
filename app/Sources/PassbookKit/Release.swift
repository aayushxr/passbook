import Foundation

/// The newest passbook on GitHub. Asking sends nothing but the request itself.
public struct Release: Decodable, Sendable {
    public let tagName: String
    public let htmlUrl: URL

    public static func latest() async throws -> Release? {
        var request = URLRequest(
            url: URL(string: "https://api.github.com/repos/aayushxr/passbook/releases/latest")!)
        request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        request.setValue("passbook", forHTTPHeaderField: "User-Agent")
        request.cachePolicy = .reloadIgnoringLocalCacheData
        let (data, response) = try await URLSession(configuration: .ephemeral).data(for: request)
        let code = (response as? HTTPURLResponse)?.statusCode
        if code == 404 { return nil }  // Nothing has been released yet.
        guard code == 200 else { throw URLError(.badServerResponse) }
        return try PassbookClient.decoder.decode(Release.self, from: data)
    }

    public func isNewer(than version: String) -> Bool {
        Self.parts(tagName).lexicographicallyPrecedes(Self.parts(version)) == false
            && Self.parts(tagName) != Self.parts(version)
    }

    private static func parts(_ version: String) -> [Int] {
        let numbers = version.drop { !$0.isNumber }.split(separator: ".").map {
            Int($0.prefix { $0.isNumber }) ?? 0
        }
        return numbers + Array(repeating: 0, count: max(0, 3 - numbers.count))
    }

    public init(tagName: String, htmlUrl: URL) {
        self.tagName = tagName
        self.htmlUrl = htmlUrl
    }
}
