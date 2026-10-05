import Foundation

public enum Product {
    public static let name = "Profile Link Router"
    public static let bundleIdentifier = "com.weierz.ProfileLinkRouter"
    public static let nativeHostName = "com.weierz.profilelinkrouter"
    /// Registered by releases named Profile Traffic Control; removed on install.
    public static let legacyNativeHostName = "dev.profiletrafficcontrol.nativehost"
    public static let extensionID = "mfkmhfnhilbgkpjjahamepgciodlagin"
    public static let extensionOrigin = "chrome-extension://\(extensionID)/"
    public static let chromeDisplayName = "Google Chrome"

    /// The containing app's version. The helper reads it from the bundle it ships in,
    /// so the extension can tell when the app was updated.
    public static var version: String {
        let executable = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath()
        let candidates = [
            Bundle.main.infoDictionary,
            NSDictionary(contentsOf: executable.deletingLastPathComponent()
                .deletingLastPathComponent().appendingPathComponent("Info.plist")) as? [String: Any],
        ]
        for info in candidates {
            if let version = info?["CFBundleShortVersionString"] as? String { return version }
        }
        return "0.0.0"
    }
}

/// An error with a message written for people and, when the extension can help resolve
/// it, a stable code.
public struct RouterError: Error, LocalizedError, Equatable {
    public static let browserAccessDenied = "browserAccessDenied"

    public let message: String
    public let code: String?

    public init(_ message: String, code: String? = nil) {
        self.message = message
        self.code = code
    }

    public var errorDescription: String? { message }
}
