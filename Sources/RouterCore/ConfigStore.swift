import Foundation

/// The shared routing configuration. Every native-host process and the app go through
/// one lock, so profile edits and rule edits never overwrite each other.
public final class ConfigStore: @unchecked Sendable {
    public let url: URL
    let legacyURL: URL?

    public init(url: URL, legacyURL: URL? = nil) {
        self.url = url
        self.legacyURL = legacyURL
    }

    /// The live store, which imports the configuration saved under the app's previous
    /// name the first time it is read.
    public convenience init(paths: AppPaths) {
        self.init(url: paths.configURL, legacyURL: paths.legacyConfigURL)
    }

    public func load() throws -> RouterConfig {
        try withLock {
            var config = try readOrDefault()
            if removeDuplicateRules(&config) {
                return try saveRevision(config, after: config.revision)
            }
            if !FileManager.default.fileExists(atPath: url.path) {
                try write(config)
            }
            return config
        }
    }

    /// Saves rule edits. With `knownProfiles`, new destinations must exist.
    public func save(_ proposed: RouterConfig, knownProfiles: Set<String>? = nil) throws -> RouterConfig {
        try withLock {
            let current = try readOrDefault()
            try checkDestinations(proposed, current: current, knownProfiles: knownProfiles)
            var proposed = proposed
            // Profile preferences change only through their dedicated operation.
            proposed.profileRouting = current.profileRouting
            proposed.profileDisplays = current.profileDisplays
            return try saveRevision(proposed, after: current.revision)
        }
    }

    /// Applies one edit to the latest configuration under the lock, so it never overwrites
    /// a change saved elsewhere in the meantime. With `expectedRevision`, refuses to edit a
    /// configuration that has changed since the caller read it.
    public func update(expectedRevision: Int64? = nil, knownProfiles: Set<String>? = nil,
                       _ edit: (inout RouterConfig) throws -> Void) throws -> RouterConfig {
        try withLock {
            let current = try readOrDefault()
            if let expectedRevision, expectedRevision != current.revision {
                throw RouterError("The rules changed since revision \(expectedRevision); the current revision is \(current.revision). Read them again before editing.")
            }
            var proposed = current
            try edit(&proposed)
            try checkDestinations(proposed, current: current, knownProfiles: knownProfiles)
            return try saveRevision(proposed, after: current.revision)
        }
    }

    public func setProfileRouting(_ directory: String, enabled: Bool, onlyIfUnset: Bool = false) throws -> RouterConfig {
        guard !directory.trimmingCharacters(in: .whitespaces).isEmpty else {
            throw RouterError("A profile is required.")
        }
        return try withLock {
            var current = try readOrDefault()
            if onlyIfUnset && current.profileRouting[directory] != nil { return current }
            current.profileRouting[directory] = enabled
            return try saveRevision(current, after: current.revision)
        }
    }

    /// Sets the display a profile's routed links open on; nil clears it.
    public func setProfileDisplay(_ directory: String, display: String?) throws -> RouterConfig {
        guard !directory.trimmingCharacters(in: .whitespaces).isEmpty else {
            throw RouterError("A profile is required.")
        }
        let display = display?.trimmingCharacters(in: .whitespacesAndNewlines)
        return try withLock {
            var current = try readOrDefault()
            current.profileDisplays[directory] = display?.isEmpty == false ? display : nil
            return try saveRevision(current, after: current.revision)
        }
    }

    /// A rule may only keep a missing destination it already had; new destinations must exist.
    private func checkDestinations(_ proposed: RouterConfig, current: RouterConfig, knownProfiles: Set<String>?) throws {
        guard let knownProfiles else { return }
        for rule in proposed.rules where !rule.targetProfileDirectory.isEmpty && !knownProfiles.contains(rule.targetProfileDirectory) {
            let retained = current.rules.contains {
                $0.id == rule.id && $0.targetProfileDirectory == rule.targetProfileDirectory
            }
            if !retained { throw RouterError("New destinations must be existing Chrome profiles.") }
        }
    }

    private func readOrDefault() throws -> RouterConfig {
        let fileManager = FileManager.default
        let source: URL
        if fileManager.fileExists(atPath: url.path) {
            source = url
        } else if let legacyURL, fileManager.fileExists(atPath: legacyURL.path) {
            source = legacyURL
        } else {
            return RouterConfig()
        }
        let data: Data
        do { data = try Data(contentsOf: source) } catch {
            throw RouterError("Could not read the routing configuration.")
        }
        let config: RouterConfig
        do { config = try JSONDecoder().decode(RouterConfig.self, from: data) } catch {
            throw RouterError("The routing configuration is malformed.")
        }
        try validate(config)
        return config
    }

    private func saveRevision(_ proposed: RouterConfig, after revision: Int64) throws -> RouterConfig {
        var proposed = proposed
        let clock = Int64(Date().timeIntervalSince1970 * 1000)
        proposed.schemaVersion = 1
        proposed.revision = max(revision + 1, clock)
        try validate(proposed)
        removeDuplicateRules(&proposed)
        try write(proposed)
        return proposed
    }

    private func write(_ config: RouterConfig) throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        let data = try encoder.encode(config)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
    }

    private func withLock<T>(_ body: () throws -> T) throws -> T {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let lockPath = url.deletingPathExtension().appendingPathExtension("lock").path
        let descriptor = open(lockPath, O_RDWR | O_CREAT, 0o644)
        guard descriptor >= 0 else { throw RouterError("Could not lock the routing configuration.") }
        defer { close(descriptor) }
        guard flock(descriptor, LOCK_EX) == 0 else { throw RouterError("Could not lock the routing configuration.") }
        defer { flock(descriptor, LOCK_UN) }
        return try body()
    }
}

private func validate(_ config: RouterConfig) throws {
    guard config.schemaVersion == 1 else {
        throw RouterError("Unsupported configuration schema: \(config.schemaVersion).")
    }
    for rule in config.rules {
        if rule.pattern.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            throw RouterError("Rule '\(rule.name)' needs a URL pattern.")
        }
        if let targetURL = rule.targetURL, !targetURL.isEmpty {
            guard Matcher.normalizedWebURL(targetURL) != nil else {
                throw RouterError("Rule '\(rule.name)' needs an HTTP or HTTPS destination URL.")
            }
        } else if rule.targetProfileDirectory.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            throw RouterError("Rule '\(rule.name)' needs a destination profile.")
        }
    }
}

/// Keeps one rule per condition, preferring an enabled one, at the winner's original
/// position so overlapping rules keep their priority. Returns whether anything changed.
@discardableResult
func removeDuplicateRules(_ config: inout RouterConfig) -> Bool {
    var winners: [String: Int] = [:]
    for (index, rule) in config.rules.enumerated() {
        let key = Matcher.conditionKey(rule)
        if let winner = winners[key] {
            if !config.rules[winner].enabled && rule.enabled { winners[key] = index }
        } else {
            winners[key] = index
        }
    }
    guard winners.count != config.rules.count else { return false }
    let keep = Set(winners.values)
    config.rules = config.rules.enumerated().filter { keep.contains($0.offset) }.map(\.element)
    return true
}
