import Foundation

public enum ChromeLauncherError: LocalizedError {
    case unsupportedURL
    case chromeNotInstalled
    case invalidProfileDirectory

    public var errorDescription: String? {
        switch self {
        case .unsupportedURL: "Only HTTP and HTTPS links can be routed."
        case .chromeNotInstalled: "Google Chrome was not found in /Applications."
        case .invalidProfileDirectory: "The destination Chrome profile is invalid."
        }
    }
}

public struct ChromeLauncher: Sendable {
    public let paths: AppPaths

    public init(paths: AppPaths) {
        self.paths = paths
    }

    public var chromeExecutableURL: URL {
        paths.chromeApplicationURL.appendingPathComponent("Contents/MacOS/Google Chrome", isDirectory: false)
    }

    public func launch(url: URL, profileDirectory: String?) throws {
        guard RouteMatcher.isSupportedWebURL(url) else { throw ChromeLauncherError.unsupportedURL }
        guard FileManager.default.isExecutableFile(atPath: chromeExecutableURL.path) else {
            throw ChromeLauncherError.chromeNotInstalled
        }

        let process = Process()
        process.executableURL = chromeExecutableURL
        process.arguments = try launchArguments(url: url, profileDirectory: profileDirectory)
        try process.run()
    }

    public func launchArguments(url: URL, profileDirectory: String?) throws -> [String] {
        guard RouteMatcher.isSupportedWebURL(url) else { throw ChromeLauncherError.unsupportedURL }
        var arguments: [String] = []
        if let profileDirectory {
            let discovery = ProfileDiscovery(paths: paths)
            guard discovery.isSafeDirectoryName(profileDirectory) else {
                throw ChromeLauncherError.invalidProfileDirectory
            }
            arguments.append("--profile-directory=\(profileDirectory)")
        }
        arguments.append(url.absoluteString)
        return arguments
    }
}
