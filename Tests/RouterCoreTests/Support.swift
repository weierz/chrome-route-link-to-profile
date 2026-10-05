import Foundation
@testable import RouterCore

func temporaryDirectory() throws -> URL {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("plr-tests-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return url
}

func rule(_ pattern: String, _ type: MatchType = .contains, enabled: Bool = true, target: String = "Default") -> RouteRule {
    RouteRule(enabled: enabled, matchType: type, pattern: pattern, targetProfileDirectory: target)
}

/// A fake Chrome user-data folder with the given profiles in Local State.
func chromePaths(_ root: URL, profiles: [String: [String: String]], folders: [String]? = nil) throws -> AppPaths {
    let chrome = root.appendingPathComponent("chrome")
    for directory in folders ?? Array(profiles.keys) {
        try FileManager.default.createDirectory(at: chrome.appendingPathComponent(directory), withIntermediateDirectories: true)
    }
    try FileManager.default.createDirectory(at: chrome, withIntermediateDirectories: true)
    let state = ["profile": ["info_cache": profiles]]
    try JSONSerialization.data(withJSONObject: state).write(to: chrome.appendingPathComponent("Local State"))
    return AppPaths(
        supportDirectory: root.appendingPathComponent("support/Profile Link Router"),
        chromeUserDataDirectory: chrome,
        nativeHostManifestDirectory: chrome.appendingPathComponent("NativeMessagingHosts"),
        chromeExecutable: root.appendingPathComponent("no-chrome")
    )
}
