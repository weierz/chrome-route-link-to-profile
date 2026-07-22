import Foundation

public struct AppPaths: Sendable {
    public let supportDirectory: URL
    public let configURL: URL
    public let chromeUserDataDirectory: URL
    public let chromeLocalStateURL: URL
    public let nativeHostManifestDirectory: URL
    public let nativeHostManifestURL: URL
    public let chromeApplicationURL: URL

    public init(
        supportDirectory: URL,
        chromeUserDataDirectory: URL,
        nativeHostManifestDirectory: URL,
        chromeApplicationURL: URL
    ) {
        self.supportDirectory = supportDirectory
        configURL = supportDirectory.appendingPathComponent("config.json", isDirectory: false)
        self.chromeUserDataDirectory = chromeUserDataDirectory
        chromeLocalStateURL = chromeUserDataDirectory.appendingPathComponent("Local State", isDirectory: false)
        self.nativeHostManifestDirectory = nativeHostManifestDirectory
        nativeHostManifestURL = nativeHostManifestDirectory
            .appendingPathComponent("\(ProjectConstants.nativeHostName).json", isDirectory: false)
        self.chromeApplicationURL = chromeApplicationURL
    }

    public static func live(fileManager: FileManager = .default) -> AppPaths {
        let home = fileManager.homeDirectoryForCurrentUser
        let applicationSupport = home.appendingPathComponent("Library/Application Support", isDirectory: true)
        return AppPaths(
            supportDirectory: applicationSupport.appendingPathComponent(ProjectConstants.appName, isDirectory: true),
            chromeUserDataDirectory: applicationSupport.appendingPathComponent("Google/Chrome", isDirectory: true),
            nativeHostManifestDirectory: applicationSupport
                .appendingPathComponent("Google/Chrome/NativeMessagingHosts", isDirectory: true),
            chromeApplicationURL: URL(fileURLWithPath: "/Applications/Google Chrome.app", isDirectory: true)
        )
    }
}
