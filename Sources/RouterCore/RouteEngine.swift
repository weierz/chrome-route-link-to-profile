import Foundation

public struct RouteEngine: Sendable {
    public let configStore: ConfigStore
    public let profileDiscovery: ProfileDiscovery
    public let chromeLauncher: ChromeLauncher

    public init(paths: AppPaths) {
        configStore = ConfigStore(paths: paths)
        profileDiscovery = ProfileDiscovery(paths: paths)
        chromeLauncher = ChromeLauncher(paths: paths)
    }

    public func routeExternal(url: URL) throws -> RouteOutcome {
        let config = try configStore.load()
        if let rule = RouteMatcher.matchingRule(for: url, in: config),
           profileDiscovery.contains(directory: rule.targetProfileDirectory) {
            try chromeLauncher.launch(url: url, profileDirectory: rule.targetProfileDirectory)
            return RouteOutcome(
                opened: true,
                targetProfileDirectory: rule.targetProfileDirectory,
                reason: "matched"
            )
        }

        try chromeLauncher.launch(url: url, profileDirectory: nil)
        return RouteOutcome(opened: true, targetProfileDirectory: nil, reason: "chromeNormal")
    }

    public func routeFromExtension(
        url: URL,
        sourceProfileDirectory: String,
        expectedTargetProfileDirectory: String
    ) throws -> RouteOutcome {
        let config = try configStore.load()
        guard let rule = RouteMatcher.matchingRule(for: url, in: config) else {
            return RouteOutcome(opened: false, targetProfileDirectory: nil, reason: "noMatch")
        }
        guard rule.targetProfileDirectory == expectedTargetProfileDirectory else {
            return RouteOutcome(opened: false, targetProfileDirectory: nil, reason: "staleSnapshot")
        }
        guard sourceProfileDirectory != rule.targetProfileDirectory else {
            return RouteOutcome(
                opened: false,
                targetProfileDirectory: rule.targetProfileDirectory,
                reason: "sameProfile"
            )
        }
        guard profileDiscovery.contains(directory: rule.targetProfileDirectory) else {
            return RouteOutcome(opened: false, targetProfileDirectory: nil, reason: "profileMissing")
        }

        try chromeLauncher.launch(url: url, profileDirectory: rule.targetProfileDirectory)
        return RouteOutcome(
            opened: true,
            targetProfileDirectory: rule.targetProfileDirectory,
            reason: "matched"
        )
    }
}
