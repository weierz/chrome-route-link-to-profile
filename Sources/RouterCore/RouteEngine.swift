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
    public func routeFromExtension(_ url: URL, source: String, expectedTarget: String) throws -> RouteOutcome {
        var config = try store.load()
        if config.profileRouting[source] == false {
            return RouteOutcome(opened: false, targetProfileDirectory: nil, reason: "profilePaused")
        }
        try retainAvailableTargets(&config)
        guard let rule = Matcher.findMatchingRule(url.absoluteString, in: config) else {
            return RouteOutcome(opened: false, targetProfileDirectory: nil, reason: "noMatch")
        }
        if rule.targetProfileDirectory != expectedTarget {
            return RouteOutcome(opened: false, targetProfileDirectory: nil, reason: "staleSnapshot")
        }
        if source == rule.targetProfileDirectory {
            return RouteOutcome(opened: false, targetProfileDirectory: rule.targetProfileDirectory, reason: "sameProfile")
        }
        try launcher.launch(url, profileDirectory: rule.targetProfileDirectory)
        return RouteOutcome(opened: true, targetProfileDirectory: rule.targetProfileDirectory, reason: "matched")
    }

    /// Opens a link another app handed over: in its rule's profile, otherwise normally.
    public func routeExternal(_ url: URL) throws -> RouteOutcome {
        if var config = try? store.load(), (try? retainAvailableTargets(&config)) != nil,
           let rule = Matcher.findMatchingRule(url.absoluteString, in: config),
           (try? launcher.launch(url, profileDirectory: rule.targetProfileDirectory)) != nil {
            return RouteOutcome(opened: true, targetProfileDirectory: rule.targetProfileDirectory, reason: "matched")
        }
        try launcher.launchNormally(url)
        return RouteOutcome(opened: true, targetProfileDirectory: nil, reason: "chromeNormal")
    }

    // A rule whose destination profile is unavailable must not mask a later rule.
    private func retainAvailableTargets(_ config: inout RouterConfig) throws {
        let available = Set(try discovery.profiles().map(\.directory))
        config.rules.removeAll { !available.contains($0.targetProfileDirectory) }
    }
}
