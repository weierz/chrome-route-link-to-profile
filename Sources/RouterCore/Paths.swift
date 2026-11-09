import Foundation

public struct AppPaths: Sendable {
    public var supportDirectory: URL
    public var chromeUserDataDirectory: URL
    public var nativeHostManifestDirectory: URL
    public var chromeExecutable: URL

    public var configURL: URL { supportDirectory.appendingPathComponent("config.json") }
    /// Routed links waiting for their destination profile to move them to its display.
    public var placementsURL: URL { supportDirectory.appendingPathComponent("pending-placements.json") }
    public var extensionDirectory: URL { supportDirectory.appendingPathComponent("extension") }
    public var chromeLocalState: URL { chromeUserDataDirectory.appendingPathComponent("Local State") }
    public var nativeHostManifest: URL {
        nativeHostManifestDirectory.appendingPathComponent("\(Product.nativeHostName).json")
    }
    /// Where the app kept its configuration when it was named Profile Traffic Control.
    public var legacyConfigURL: URL {
        supportDirectory.deletingLastPathComponent()
            .appendingPathComponent("Profile Traffic Control/config.json")
    }

    public init(supportDirectory: URL, chromeUserDataDirectory: URL, nativeHostManifestDirectory: URL, chromeExecutable: URL) {
        self.supportDirectory = supportDirectory
        self.chromeUserDataDirectory = chromeUserDataDirectory
        self.nativeHostManifestDirectory = nativeHostManifestDirectory
        self.chromeExecutable = chromeExecutable
    }

    public static var live: AppPaths {
        let applicationSupport = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support")
        let chrome = applicationSupport.appendingPathComponent("Google/Chrome")
        return AppPaths(
            supportDirectory: applicationSupport.appendingPathComponent(Product.name),
            chromeUserDataDirectory: chrome,
            nativeHostManifestDirectory: chrome.appendingPathComponent("NativeMessagingHosts"),
            chromeExecutable: URL(fileURLWithPath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
        )
    }
}
