import Foundation

/// How to restore the privacy permission that lets the app read a browser's profile list.
public func browserAccessGuidance(_ browser: String) -> String {
    "macOS is blocking access to \(browser) data. Go to \u{F8FF} → System Settings → Privacy & Security → Files & Folders → \(Product.name), then turn on \(browser)."
}

public func isAccessDenied(_ error: Error) -> Bool {
    (error as? RouterError)?.code == RouterError.browserAccessDenied
}

struct ProfileRecord {
    var profile: ChromeProfile
    var accountID: String?
    var accountEmail: String?
}

public struct ProfileDiscovery: Sendable {
    let paths: AppPaths

    public init(paths: AppPaths) {
        self.paths = paths
    }

    /// Chrome's profiles, Default first and the rest by name.
    public func profiles() throws -> [ChromeProfile] {
        try records().map(\.profile).sorted { left, right in
            if left.directory == "Default" { return right.directory != "Default" }
            if right.directory == "Default" { return false }
            return left.displayName.lowercased() < right.displayName.lowercased()
        }
    }

    /// The single profile signed in with this account. A shared account cannot
    /// distinguish profiles, so it matches nothing rather than falling back to email.
    public func profile(accountID: String?, email: String?) throws -> ChromeProfile? {
        let records = try records()
        if let accountID = nonempty(accountID) {
            let matches = records.filter { $0.accountID == accountID }
            if matches.count == 1 { return matches[0].profile }
            if matches.count > 1 { return nil }
        }
        if let email = nonempty(email) {
            let matches = records.filter { $0.accountEmail?.caseInsensitiveCompare(email) == .orderedSame }
            if matches.count == 1 { return matches[0].profile }
        }
        return nil
    }

    public func contains(_ directory: String) -> Bool {
        isSafeDirectoryName(directory) && ((try? profiles())?.contains { $0.directory == directory } ?? false)
    }

    func records() throws -> [ProfileRecord] {
        let data: Data
        do {
            // Read directly: an existence check would report a permission denial as a missing file.
            data = try Data(contentsOf: paths.chromeLocalState)
        } catch {
            throw profileReadError(error)
        }
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let cache = (root["profile"] as? [String: Any])?["info_cache"] as? [String: Any]
        else { throw RouterError("Chrome profile metadata is malformed.") }
        return cache.compactMap { directory, raw in
            var isDirectory: ObjCBool = false
            guard isSafeDirectoryName(directory),
                  FileManager.default.fileExists(atPath: paths.chromeUserDataDirectory.appendingPathComponent(directory).path, isDirectory: &isDirectory),
                  isDirectory.boolValue
            else { return nil }
            let info = raw as? [String: Any] ?? [:]
            return ProfileRecord(
                profile: ChromeProfile(directory: directory, displayName: nonempty(info["name"] as? String) ?? directory),
                accountID: nonempty(info["gaia_id"] as? String),
                accountEmail: nonempty(info["user_name"] as? String)
            )
        }
    }
}

func profileReadError(_ error: Error) -> RouterError {
    let nsError = error as NSError
    let posix = (nsError.userInfo[NSUnderlyingErrorKey] as? NSError).flatMap {
        $0.domain == NSPOSIXErrorDomain ? Int32($0.code) : nil
    }
    if nsError.code == NSFileReadNoPermissionError || posix == EPERM || posix == EACCES {
        return RouterError(browserAccessGuidance(Product.chromeDisplayName), code: RouterError.browserAccessDenied)
    }
    if nsError.code == NSFileReadNoSuchFileError || posix == ENOENT {
        return RouterError("Google Chrome profile metadata was not found.")
    }
    return RouterError("Could not read Chrome profile metadata.")
}

private func nonempty(_ value: String?) -> String? {
    guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else { return nil }
    return trimmed
}

public func isSafeDirectoryName(_ value: String) -> Bool {
    !value.isEmpty && value != "." && value != ".." && !value.contains("/") && !value.contains("\\")
}
