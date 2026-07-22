import Foundation

public enum ConfigStoreError: LocalizedError {
    case invalidSchema(Int)
    case emptyPattern(String)
    case emptyTarget(String)

    public var errorDescription: String? {
        switch self {
        case let .invalidSchema(version): "Unsupported configuration schema: \(version)."
        case let .emptyPattern(ruleName): "Rule “\(ruleName)” needs a URL pattern."
        case let .emptyTarget(ruleName): "Rule “\(ruleName)” needs a destination profile."
        }
    }
}

public struct ConfigStore: Sendable {
    public let paths: AppPaths

    public init(paths: AppPaths) {
        self.paths = paths
    }

    public func load() throws -> RouterConfig {
        try ensureSupportDirectory()
        guard FileManager.default.fileExists(atPath: paths.configURL.path) else {
            let initial = RouterConfig.initial
            try write(initial)
            return initial
        }

        let data = try Data(contentsOf: paths.configURL)
        let config = try JSONDecoder().decode(RouterConfig.self, from: data)
        try validate(config)
        return config
    }

    @discardableResult
    public func save(_ proposedConfig: RouterConfig) throws -> RouterConfig {
        try ensureSupportDirectory()
        var config = proposedConfig
        let currentRevision = (try? loadExistingRevision()) ?? proposedConfig.revision
        let clockRevision = Int64(Date().timeIntervalSince1970 * 1_000)
        config.schemaVersion = 1
        config.revision = max(currentRevision + 1, clockRevision)
        try validate(config)
        try write(config)
        return config
    }

    private func loadExistingRevision() throws -> Int64 {
        guard FileManager.default.fileExists(atPath: paths.configURL.path) else { return 0 }
        let data = try Data(contentsOf: paths.configURL)
        return try JSONDecoder().decode(RouterConfig.self, from: data).revision
    }

    private func validate(_ config: RouterConfig) throws {
        guard config.schemaVersion == 1 else {
            throw ConfigStoreError.invalidSchema(config.schemaVersion)
        }
        for rule in config.rules {
            if rule.pattern.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                throw ConfigStoreError.emptyPattern(rule.name)
            }
            if rule.targetProfileDirectory.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                throw ConfigStoreError.emptyTarget(rule.name)
            }
        }
    }

    private func ensureSupportDirectory() throws {
        try FileManager.default.createDirectory(
            at: paths.supportDirectory,
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )
    }

    private func write(_ config: RouterConfig) throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        let data = try encoder.encode(config)
        try data.write(to: paths.configURL, options: .atomic)
        try FileManager.default.setAttributes(
            [.posixPermissions: 0o600],
            ofItemAtPath: paths.configURL.path
        )
    }
}
