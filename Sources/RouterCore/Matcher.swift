import Foundation

public enum Matcher {
    public static func isSupportedWebURL(_ url: URL) -> Bool {
        ["http", "https"].contains(url.scheme?.lowercased() ?? "")
    }

    /// Serializes an HTTP(S) URL the way browsers do for the parts rules depend on:
    /// lowercase scheme and host, no default port, and `/` for an empty path. This keeps
    /// matching here identical to the extension, which compares `URL.href`.
    public static func normalizedWebURL(_ value: String) -> String? {
        guard let parsed = URLComponents(string: value.trimmingCharacters(in: .whitespacesAndNewlines)),
              let scheme = parsed.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let host = parsed.percentEncodedHost, !host.isEmpty
        else { return nil }
        var normalized = URLComponents()
        normalized.scheme = scheme
        normalized.percentEncodedUser = parsed.percentEncodedUser
        normalized.percentEncodedPassword = parsed.percentEncodedPassword
        normalized.percentEncodedHost = host.lowercased()
        let defaultPort = scheme == "https" ? 443 : 80
        normalized.port = parsed.port == defaultPort ? nil : parsed.port
        normalized.percentEncodedPath = parsed.percentEncodedPath.isEmpty ? "/" : parsed.percentEncodedPath
        normalized.percentEncodedQuery = parsed.percentEncodedQuery
        normalized.percentEncodedFragment = parsed.percentEncodedFragment
        return normalized.string
    }

    public static func matches(_ rule: RouteRule, normalizedURL: String) -> Bool {
        let pattern = rule.pattern.trimmingCharacters(in: .whitespacesAndNewlines)
        guard rule.enabled, !pattern.isEmpty else { return false }
        switch rule.matchType {
        case .contains:
            return normalizedURL.lowercased().contains(pattern.lowercased())
        case .startsWith:
            // A pattern without a scheme matches from the host, so it covers both HTTP and HTTPS.
            let url = normalizedURL.lowercased()
            let prefix = pattern.lowercased()
            if prefix.contains("://") { return url.hasPrefix(prefix) }
            guard let schemeEnd = url.range(of: "://") else { return false }
            return url[schemeEnd.upperBound...].hasPrefix(prefix)
        case .equals:
            return normalizedWebURL(pattern) == normalizedURL
        case .regex:
            guard let regex = try? NSRegularExpression(pattern: pattern, options: .caseInsensitive) else { return false }
            return regex.firstMatch(in: normalizedURL, range: NSRange(normalizedURL.startIndex..., in: normalizedURL)) != nil
        }
    }

    /// The first enabled rule that matches, top to bottom.
    public static func findMatchingRule(_ url: String, in config: RouterConfig) -> RouteRule? {
        guard config.enabled, let normalized = normalizedWebURL(url) else { return nil }
        return config.rules.first { matches($0, normalizedURL: normalized) }
    }

    /// The rules that would keep converting each other's URLs, starting from `start`'s
    /// conversion and matching as navigation does, or nil when the conversions settle.
    /// Mirrors the extension's `conversionLoop`. With `profiles`, rules whose destination is
    /// missing are skipped.
    public static func conversionLoop(_ rules: [RouteRule], from start: RouteRule, profiles: Set<String>? = nil) -> [RouteRule]? {
        var enabledStart = start
        enabledStart.enabled = true
        if let target = start.targetURL.flatMap(normalizedWebURL), matches(enabledStart, normalizedURL: target) {
            return [start, start]
        }
        var chain = [start]
        var href = start.targetURL ?? ""
        while let url = normalizedWebURL(href) {
            guard let next = rules.first(where: { hasAvailableTarget($0, profiles) && matches($0, normalizedURL: url) }),
                  let target = next.targetURL, !target.isEmpty
            else { return nil }
            if let seen = chain.firstIndex(where: { $0.id == next.id }) { return Array(chain[seen...]) + [next] }
            chain.append(next)
            href = target
        }
        return nil
    }

    /// The first conversion loop among the enabled converting rules, if any.
    public static func firstConversionLoop(_ rules: [RouteRule], profiles: Set<String>? = nil) -> [RouteRule]? {
        for rule in rules where rule.enabled && !(rule.targetURL ?? "").isEmpty && hasAvailableTarget(rule, profiles) {
            if let loop = conversionLoop(rules, from: rule, profiles: profiles) { return loop }
        }
        return nil
    }

    static func hasAvailableTarget(_ rule: RouteRule, _ profiles: Set<String>?) -> Bool {
        rule.isRedirect || profiles?.contains(rule.targetProfileDirectory) ?? true
    }

    /// Two rules with the same key match exactly the same URLs, whatever their destination.
    static func conditionKey(_ rule: RouteRule) -> String {
        let pattern = rule.pattern.trimmingCharacters(in: .whitespacesAndNewlines)
        switch rule.matchType {
        case .contains: return "contains:" + pattern.lowercased()
        case .startsWith: return "startsWith:" + pattern.lowercased()
        case .equals: return "equals:" + (normalizedWebURL(pattern) ?? pattern)
        case .regex: return "regex:" + pattern
        }
    }
}
