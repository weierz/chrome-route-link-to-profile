import Foundation

public enum MatchType: String, Codable, Sendable {
    case contains
    case startsWith
    case equals
    case regex
}

public struct RouteRule: Codable, Equatable, Sendable {
    /// Kept as written so identifiers created by the extension round-trip unchanged.
    public var id: String
    public var name: String
    public var enabled: Bool
    public var matchType: MatchType
    public var pattern: String
    public var targetProfileDirectory: String
    /// When set, matching URLs are converted to this URL before they open.
    public var targetURL: String?

    public init(id: String = UUID().uuidString.lowercased(), name: String = "", enabled: Bool,
                matchType: MatchType, pattern: String, targetProfileDirectory: String, targetURL: String? = nil) {
        self.id = id
        self.name = name
        self.enabled = enabled
        self.matchType = matchType
        self.pattern = pattern
        self.targetProfileDirectory = targetProfileDirectory
        self.targetURL = targetURL
    }

    /// Converts the URL without moving it, so it stays in the profile it was opened in.
    public var isRedirect: Bool { targetProfileDirectory.isEmpty && !(targetURL ?? "").isEmpty }

    /// The URL to open for `url`: the rule's conversion, if it has one.
    public func converted(_ url: URL) -> URL {
        targetURL.flatMap { $0.isEmpty ? nil : URL(string: $0) } ?? url
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        guard UUID(uuidString: id) != nil else {
            throw DecodingError.dataCorruptedError(forKey: .id, in: container, debugDescription: "Rule IDs must be UUIDs.")
        }
        name = try container.decode(String.self, forKey: .name)
        enabled = try container.decode(Bool.self, forKey: .enabled)
        matchType = try container.decode(MatchType.self, forKey: .matchType)
        pattern = try container.decode(String.self, forKey: .pattern)
        targetProfileDirectory = try container.decode(String.self, forKey: .targetProfileDirectory)
        targetURL = try container.decodeIfPresent(String.self, forKey: .targetURL)
    }
}

public enum DefaultAction: String, Codable, Sendable {
    case chromeNormal = "chrome-normal"
}

public struct RouterConfig: Codable, Equatable, Sendable {
    public var schemaVersion: Int = 1
    public var revision: Int64 = 0
    public var enabled: Bool = true
    public var rules: [RouteRule] = []
    /// Per source profile; a missing entry means routing is on.
    public var profileRouting: [String: Bool] = [:]
    /// Per destination profile: the display its routed links open on, as
    /// `DisplayPreference.builtIn` or a display's name. A missing entry means wherever Chrome puts them.
    public var profileDisplays: [String: String] = [:]
    public var defaultAction: DefaultAction = .chromeNormal

    public init(revision: Int64 = 0, enabled: Bool = true, rules: [RouteRule] = [], profileRouting: [String: Bool] = [:]) {
        self.revision = revision
        self.enabled = enabled
        self.rules = rules
        self.profileRouting = profileRouting
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        schemaVersion = try container.decode(Int.self, forKey: .schemaVersion)
        revision = try container.decode(Int64.self, forKey: .revision)
        enabled = try container.decode(Bool.self, forKey: .enabled)
        rules = try container.decode([RouteRule].self, forKey: .rules)
        profileRouting = try container.decodeIfPresent([String: Bool].self, forKey: .profileRouting) ?? [:]
        profileDisplays = try container.decodeIfPresent([String: String].self, forKey: .profileDisplays) ?? [:]
        defaultAction = try container.decode(DefaultAction.self, forKey: .defaultAction)
    }
}

/// The configuration as the extension sees it.
public struct RuleSnapshot: Codable, Equatable, Sendable {
    public var schemaVersion: Int
    public var revision: Int64
    public var enabled: Bool
    public var rules: [RouteRule]
    public var profileRouting: [String: Bool]
    public var profileDisplays: [String: String]

    public init(_ config: RouterConfig) {
        schemaVersion = config.schemaVersion
        revision = config.revision
        enabled = config.enabled
        rules = config.rules
        profileRouting = config.profileRouting
        profileDisplays = config.profileDisplays
    }
}

public enum DisplayPreference {
    /// The Mac's own screen, whatever macOS calls it.
    public static let builtIn = "builtIn"
}

public struct ChromeProfile: Codable, Equatable, Sendable {
    public var directory: String
    public var displayName: String

    public init(directory: String, displayName: String) {
        self.directory = directory
        self.displayName = displayName
    }
}

public struct NativeRequest: Codable, Sendable {
    public var operation: String
    public var profileDirectory: String?
    public var enabled: Bool?
    public var onlyIfUnset: Bool?
    public var url: String?
    public var sourceProfileDirectory: String?
    public var targetProfileDirectory: String?
    public var profileAccountId: String?
    public var profileAccountEmail: String?
    public var config: RouterConfig?
    public var trace: RouteTrace?
    /// For setProfileDisplay: the display, or nil to leave placement to Chrome.
    public var display: String?
    /// For claimPlacements: URLs of tabs that just opened in the profile.
    public var urls: [String]?

    public init(operation: String) {
        self.operation = operation
    }
}

public struct NativeResponse: Codable, Equatable, Sendable {
    public var ok: Bool
    public var error: String?
    public var errorCode: String?
    public var profiles: [ChromeProfile]?
    public var snapshot: RuleSnapshot?
    public var routed: Bool?
    public var reason: String?
    public var targetProfileDirectory: String?
    public var profileDirectory: String?
    public var appVersion: String?
    /// For claimPlacements: the URLs that were routed links waiting to be placed.
    public var claimedUrls: [String]?
    /// For claimPlacements: the display the profile's links open on.
    public var display: String?
    /// For listDisplays: connected displays whose maker is known.
    public var displays: [DisplayInfo]?

    public static var success: NativeResponse { NativeResponse(ok: true) }

    public static func failure(_ message: String, code: String? = nil) -> NativeResponse {
        NativeResponse(ok: false, error: message, errorCode: code)
    }

    public init(ok: Bool, error: String? = nil, errorCode: String? = nil) {
        self.ok = ok
        self.error = error
        self.errorCode = errorCode
    }
}

public struct RouteOutcome: Equatable, Sendable {
    public var opened: Bool
    public var targetProfileDirectory: String?
    public var reason: String
}
