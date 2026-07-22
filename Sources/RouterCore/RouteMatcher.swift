import Foundation

public enum RouteMatcher {
    public static func matchingRule(for url: URL, in config: RouterConfig) -> RouteRule? {
        guard config.enabled else { return nil }
        return config.rules.first { rule in
            rule.enabled && matches(rule: rule, url: url)
        }
    }

    public static func matchingRule(for url: URL, in snapshot: RuleSnapshot) -> RouteRule? {
        guard snapshot.enabled else { return nil }
        return snapshot.rules.first { rule in
            rule.enabled && matches(rule: rule, url: url)
        }
    }

    public static func matches(rule: RouteRule, url: URL) -> Bool {
        guard isSupportedWebURL(url) else { return false }
        let pattern = rule.pattern.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !pattern.isEmpty else { return false }

        switch rule.matchType {
        case .contains:
            return url.absoluteString.lowercased().contains(pattern.lowercased())
        case .equals:
            guard
                let normalizedPattern = normalizedURLString(pattern),
                let normalizedURL = normalizedURLString(url.absoluteString)
            else {
                return false
            }
            return normalizedPattern == normalizedURL
        }
    }

    public static func normalizedURLString(_ value: String) -> String? {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed), isSupportedWebURL(url) else { return nil }
        guard var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        if let scheme = components.scheme { components.scheme = scheme.lowercased() }
        if let host = components.host { components.host = host.lowercased() }
        if components.path.isEmpty { components.path = "/" }
        return components.url?.absoluteString
    }

    public static func isSupportedWebURL(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased() else { return false }
        return scheme == "http" || scheme == "https"
    }
}
