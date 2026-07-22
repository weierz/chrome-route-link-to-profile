import Foundation

public enum MatchType: String, Codable, CaseIterable, Identifiable, Sendable {
    case contains
    case equals

    public var id: String { rawValue }

    public var label: String {
        switch self {
        case .contains: "Contains"
        case .equals: "Equals"
        }
    }
}

public enum DefaultAction: String, Codable, Sendable {
    case chromeNormal = "chrome-normal"
}

public struct RouteRule: Codable, Equatable, Identifiable, Sendable {
    public var id: UUID
    public var name: String
    public var enabled: Bool
    public var matchType: MatchType
    public var pattern: String
    public var targetProfileDirectory: String

    public init(
        id: UUID = UUID(),
        name: String,
        enabled: Bool = true,
        matchType: MatchType = .contains,
        pattern: String,
        targetProfileDirectory: String
    ) {
        self.id = id
        self.name = name
        self.enabled = enabled
        self.matchType = matchType
        self.pattern = pattern
        self.targetProfileDirectory = targetProfileDirectory
    }
}

public struct RouterConfig: Codable, Equatable, Sendable {
    public var schemaVersion: Int
    public var revision: Int64
    public var enabled: Bool
    public var rules: [RouteRule]
    public var defaultAction: DefaultAction

    public init(
        schemaVersion: Int = 1,
        revision: Int64 = 0,
        enabled: Bool = true,
        rules: [RouteRule] = [],
        defaultAction: DefaultAction = .chromeNormal
    ) {
        self.schemaVersion = schemaVersion
        self.revision = revision
        self.enabled = enabled
        self.rules = rules
        self.defaultAction = defaultAction
    }

    public static let initial = RouterConfig()
}

public struct RuleSnapshot: Codable, Equatable, Sendable {
    public let schemaVersion: Int
    public let revision: Int64
    public let enabled: Bool
    public let rules: [RouteRule]

    public init(config: RouterConfig) {
        schemaVersion = config.schemaVersion
        revision = config.revision
        enabled = config.enabled
        rules = config.rules
    }
}

public struct ChromeProfile: Codable, Equatable, Identifiable, Sendable {
    public let directory: String
    public let displayName: String

    public var id: String { directory }

    public init(directory: String, displayName: String) {
        self.directory = directory
        self.displayName = displayName
    }
}

public struct RouteOutcome: Equatable, Sendable {
    public let opened: Bool
    public let targetProfileDirectory: String?
    public let reason: String

    public init(opened: Bool, targetProfileDirectory: String?, reason: String) {
        self.opened = opened
        self.targetProfileDirectory = targetProfileDirectory
        self.reason = reason
    }
}
