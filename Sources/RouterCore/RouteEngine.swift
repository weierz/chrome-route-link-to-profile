import Foundation

public struct RouteEngine: Sendable {
    let store: ConfigStore
    let discovery: ProfileDiscovery
    let launcher: ChromeLauncher

    public init(paths: AppPaths) {
        store = ConfigStore(paths: paths)
        discovery = ProfileDiscovery(paths: paths)
        launcher = ChromeLauncher(paths: paths)
    }

    /// Routes a link the extension intercepted, after confirming the extension's cached
    /// rules still agree with the current configuration.
    public func routeFromExtension(_ url: URL, source: String, expectedTarget: String, probe: RouteProbe? = nil) throws -> RouteOutcome {
        var config = try store.load()
        probe?.mark("configLoaded")
        if config.profileRouting[source] == false {
            return RouteOutcome(opened: false, targetProfileDirectory: nil, reason: "profilePaused")
        }
        try retainAvailableTargets(&config)
        probe?.mark("profilesRead")
        guard let rule = Matcher.findMatchingRule(url.absoluteString, in: config) else {
            return RouteOutcome(opened: false, targetProfileDirectory: nil, reason: "noMatch")
        }
        if rule.targetProfileDirectory != expectedTarget {
            return RouteOutcome(opened: false, targetProfileDirectory: nil, reason: "staleSnapshot")
        }
        if source == rule.targetProfileDirectory {
            return RouteOutcome(opened: false, targetProfileDirectory: rule.targetProfileDirectory, reason: "sameProfile")
        }
        let chrome = try launcher.launch(rule.converted(url), profileDirectory: rule.targetProfileDirectory,
                                         placeOnDisplay: config.profileDisplays[rule.targetProfileDirectory] != nil)
        probe?.mark("chromeStarted")
        probe?.chrome = chrome
        return RouteOutcome(opened: true, targetProfileDirectory: rule.targetProfileDirectory, reason: "matched")
    }

    /// Opens a link another app handed over: after any redirects, in its rule's profile,
    /// otherwise normally.
    public func routeExternal(_ url: URL) throws -> RouteOutcome {
        var url = url
        if let (resolved, rule, config) = try? resolveWithConfig(url) {
            url = resolved
            if let rule, (try? launcher.launch(url, profileDirectory: rule.targetProfileDirectory,
                                              placeOnDisplay: config.profileDisplays[rule.targetProfileDirectory] != nil)) != nil {
                return RouteOutcome(opened: true, targetProfileDirectory: rule.targetProfileDirectory, reason: "matched")
            }
        }
        try launcher.launchNormally(url)
        return RouteOutcome(opened: true, targetProfileDirectory: nil, reason: "chromeNormal")
    }

    /// Where a link from another app would open, without opening it: the URL after any
    /// conversions and the rule whose profile it opens in, if one matches.
    public func resolve(_ url: URL) throws -> (URL, RouteRule?) {
        let (resolved, rule, _) = try resolveWithConfig(url)
        return (resolved, rule)
    }

    private func resolveWithConfig(_ url: URL) throws -> (URL, RouteRule?, RouterConfig) {
        var config = try store.load()
        try retainAvailableTargets(&config)
        let (resolved, rule) = Self.resolveRedirects(url, in: config)
        return (resolved, rule, config)
    }

    /// Follows redirect-only rules, as the browser would, to the URL to open and its profile rule,
    /// with that rule's conversion applied.
    /// Stops at a few hops so rules that redirect to each other cannot loop.
    static func resolveRedirects(_ url: URL, in config: RouterConfig) -> (URL, RouteRule?) {
        var url = url
        for _ in 0..<5 {
            guard let rule = Matcher.findMatchingRule(url.absoluteString, in: config) else { return (url, nil) }
            guard rule.isRedirect else { return (rule.converted(url), rule) }
            guard let next = rule.targetURL.flatMap(URL.init(string:)), next != url else { return (url, nil) }
            url = next
        }
        return (url, nil)
    }

    // A rule whose destination profile is unavailable must not mask a later rule.
    private func retainAvailableTargets(_ config: inout RouterConfig) throws {
        let available = Set(try discovery.profiles().map(\.directory))
        config.rules.removeAll { !$0.targetProfileDirectory.isEmpty && !available.contains($0.targetProfileDirectory) }
    }
}
