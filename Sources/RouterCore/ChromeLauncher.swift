import Foundation

public struct ChromeLauncher: Sendable {
    let paths: AppPaths

    public init(paths: AppPaths) {
        self.paths = paths
    }

    /// With `placeOnDisplay`, the destination profile's extension moves the new tab to the profile's display.
    @discardableResult
    public func launch(_ url: URL, profileDirectory: String, placeOnDisplay: Bool = false) throws -> Process {
        guard Matcher.isSupportedWebURL(url) else { throw RouterError("Only HTTP and HTTPS links can be routed.") }
        guard isSafeDirectoryName(profileDirectory) else { throw RouterError("The destination Chrome profile is invalid.") }
        // Placement is a convenience; the link still opens if it cannot be queued.
        if placeOnDisplay { try? PlacementQueue(paths: paths).add(url, profileDirectory: profileDirectory) }
        return try spawnChrome(["--profile-directory=\(profileDirectory)", url.absoluteString], failure: "Chrome could not open the routed link.")
    }

    /// Opens a link Chrome's usual way, for links no rule claims.
    public func launchNormally(_ url: URL) throws {
        guard ["http", "https", "file"].contains(url.scheme?.lowercased() ?? "") else {
            throw RouterError("Only HTTP, HTTPS, and local file URLs can be opened.")
        }
        try spawnChrome([url.absoluteString], failure: "Chrome could not open the link.")
    }

    public func openExtensionRules() throws {
        try spawnChrome(["\(Product.extensionOrigin)options.html"], failure: "Chrome could not open the extension rules.")
    }

    public func openExtensionsPage() throws {
        try spawnChrome(["chrome://extensions/"], failure: "Could not open Chrome’s extension settings.")
    }

    @discardableResult
    private func spawnChrome(_ arguments: [String], failure: String) throws -> Process {
        guard FileManager.default.isExecutableFile(atPath: paths.chromeExecutable.path) else {
            throw RouterError("Google Chrome was not found.")
        }
        let process = Process()
        process.executableURL = paths.chromeExecutable
        process.arguments = arguments
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        do { try process.run() } catch { throw RouterError(failure) }
        return process
    }
}
