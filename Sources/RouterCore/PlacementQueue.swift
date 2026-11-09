import Foundation

/// Routed links whose destination profile should move them to its chosen display.
/// The launcher adds one just before Chrome opens the link; the extension in that
/// profile claims it when the tab appears, so it never moves tabs the user opened.
public struct PlacementQueue: Sendable {
    /// Longer than a cold Chrome launch, short enough that a later tab with the same URL is not moved.
    public static let lifetime: TimeInterval = 30

    struct Placement: Codable, Equatable {
        var profileDirectory: String
        var url: String
        var at: Date
    }

    let url: URL

    public init(paths: AppPaths) {
        url = paths.placementsURL
    }

    public func add(_ link: URL, profileDirectory: String, now: Date = Date()) throws {
        try withLock {
            var pending = read(now: now)
            pending.append(Placement(profileDirectory: profileDirectory, url: link.absoluteString, at: now))
            try write(pending)
        }
    }

    /// Removes and returns the URLs among `urls` that were routed to the profile and are still waiting.
    public func claim(_ urls: [String], profileDirectory: String, now: Date = Date()) throws -> [String] {
        try withLock {
            var pending = read(now: now)
            var claimed: [String] = []
            for candidate in urls {
                let key = Self.normalized(candidate)
                if let index = pending.firstIndex(where: { $0.profileDirectory == profileDirectory && Self.normalized($0.url) == key }) {
                    pending.remove(at: index)
                    claimed.append(candidate)
                }
            }
            // Rewriting also drops expired entries.
            if FileManager.default.fileExists(atPath: url.path) { try write(pending) }
            return claimed
        }
    }

    /// Chrome may add a trailing slash or change the host's case, so compare URLs as Chrome would show them.
    static func normalized(_ raw: String) -> String {
        guard var components = URLComponents(string: raw) else { return raw }
        components.scheme = components.scheme?.lowercased()
        components.host = components.host?.lowercased()
        if components.path.isEmpty { components.path = "/" }
        return components.string ?? raw
    }

    private func read(now: Date) -> [Placement] {
        guard let data = try? Data(contentsOf: url) else { return [] }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .millisecondsSince1970
        let all = (try? decoder.decode([Placement].self, from: data)) ?? []
        return all.filter { now.timeIntervalSince($0.at) < Self.lifetime && $0.at.timeIntervalSince(now) < Self.lifetime }
    }

    private func write(_ pending: [Placement]) throws {
        if pending.isEmpty {
            try? FileManager.default.removeItem(at: url)
            return
        }
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .millisecondsSince1970
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try encoder.encode(pending).write(to: url, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
    }

    private func withLock<T>(_ body: () throws -> T) throws -> T {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let descriptor = open(url.deletingPathExtension().appendingPathExtension("lock").path, O_RDWR | O_CREAT, 0o644)
        guard descriptor >= 0 else { throw RouterError("Could not lock the pending placements.") }
        defer { close(descriptor) }
        guard flock(descriptor, LOCK_EX) == 0 else { throw RouterError("Could not lock the pending placements.") }
        defer { flock(descriptor, LOCK_UN) }
        return try body()
    }
}
