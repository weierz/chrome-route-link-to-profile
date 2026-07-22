import Foundation

public enum ProfileDiscoveryError: LocalizedError {
    case chromeStateMissing
    case malformedChromeState

    public var errorDescription: String? {
        switch self {
        case .chromeStateMissing: "Google Chrome profile metadata was not found."
        case .malformedChromeState: "Google Chrome profile metadata could not be read."
        }
    }
}

public struct ProfileDiscovery: Sendable {
    private struct ProfileRecord {
        let profile: ChromeProfile
        let accountId: String?
        let accountEmail: String?
    }

    public let paths: AppPaths

    public init(paths: AppPaths) {
        self.paths = paths
    }

    public func profiles() throws -> [ChromeProfile] {
        try profileRecords()
            .map(\.profile)
            .sorted { lhs, rhs in
                if lhs.directory == "Default" { return true }
                if rhs.directory == "Default" { return false }
                return lhs.displayName.localizedCaseInsensitiveCompare(rhs.displayName) == .orderedAscending
            }
    }

    public func profile(matchingAccountId accountId: String?, email: String?) throws -> ChromeProfile? {
        let records = try profileRecords()

        if let accountId = normalized(accountId) {
            let matches = records.filter { $0.accountId == accountId }
            if matches.count == 1 { return matches[0].profile }
        }

        if let email = normalized(email)?.lowercased() {
            let matches = records.filter { $0.accountEmail?.lowercased() == email }
            if matches.count == 1 { return matches[0].profile }
        }

        return nil
    }

    private func profileRecords() throws -> [ProfileRecord] {
        guard FileManager.default.fileExists(atPath: paths.chromeLocalStateURL.path) else {
            throw ProfileDiscoveryError.chromeStateMissing
        }

        let data = try Data(contentsOf: paths.chromeLocalStateURL)
        guard
            let root = try JSONSerialization.jsonObject(with: data) as? [String: Any],
            let profile = root["profile"] as? [String: Any],
            let infoCache = profile["info_cache"] as? [String: Any]
        else {
            throw ProfileDiscoveryError.malformedChromeState
        }

        return infoCache.compactMap { directory, rawValue -> ProfileRecord? in
            guard isSafeDirectoryName(directory) else { return nil }
            let profileURL = paths.chromeUserDataDirectory.appendingPathComponent(directory, isDirectory: true)
            var isDirectory: ObjCBool = false
            guard FileManager.default.fileExists(atPath: profileURL.path, isDirectory: &isDirectory), isDirectory.boolValue else {
                return nil
            }
            let metadata = rawValue as? [String: Any]
            let displayName = (metadata?["name"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
            return ProfileRecord(
                profile: ChromeProfile(
                    directory: directory,
                    displayName: displayName?.isEmpty == false ? displayName! : directory
                ),
                accountId: normalized(metadata?["gaia_id"] as? String),
                accountEmail: normalized(metadata?["user_name"] as? String)
            )
        }
    }

    public func contains(directory: String) -> Bool {
        guard isSafeDirectoryName(directory) else { return false }
        return (try? profiles().contains { $0.directory == directory }) == true
    }

    public func isSafeDirectoryName(_ value: String) -> Bool {
        !value.isEmpty && value != "." && value != ".." && !value.contains("/") && !value.contains("\\")
    }

    private func normalized(_ value: String?) -> String? {
        let normalized = value?.trimmingCharacters(in: .whitespacesAndNewlines)
        return normalized?.isEmpty == false ? normalized : nil
    }
}
