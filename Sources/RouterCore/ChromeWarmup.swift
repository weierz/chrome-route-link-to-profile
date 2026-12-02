import Foundation

/// Chrome updates itself on disk while the old version keeps running. The first routed link
/// after that starts the new, uncached binary, which macOS must load and verify, delaying the
/// tab by seconds. Running the new binary once in the background moves that cost off the click.
public struct ChromeWarmup: Sendable {
    let paths: AppPaths

    public init(paths: AppPaths) {
        self.paths = paths
    }

    var markerURL: URL { paths.supportDirectory.appendingPathComponent("warmed-chrome-version") }

    /// The installed Chrome version, read from the app bundle that contains the executable.
    var installedVersion: String? {
        let info = paths.chromeExecutable
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Info.plist")
        guard let plist = NSDictionary(contentsOf: info) else { return nil }
        return plist["CFBundleShortVersionString"] as? String
    }

    /// Runs `Google Chrome --version` once per installed version; it exits without opening a window.
    /// Returns whether it ran.
    @discardableResult
    public func warmIfUpdated(timeout: TimeInterval = 20) -> Bool {
        guard let version = installedVersion,
              FileManager.default.isExecutableFile(atPath: paths.chromeExecutable.path) else { return false }
        if (try? String(contentsOf: markerURL, encoding: .utf8)) == version { return false }
        try? FileManager.default.createDirectory(at: paths.supportDirectory, withIntermediateDirectories: true)
        try? Data(version.utf8).write(to: markerURL, options: .atomic)
        let process = Process()
        process.executableURL = paths.chromeExecutable
        process.arguments = ["--version"]
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        do { try process.run() } catch { return false }
        let deadline = Date().addingTimeInterval(timeout)
        while process.isRunning, Date() < deadline { Thread.sleep(forTimeInterval: 0.05) }
        if process.isRunning { process.terminate() }
        return true
    }
}
