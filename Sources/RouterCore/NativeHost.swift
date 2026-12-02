import AppKit
import Foundation

public enum NativeMessaging {
    public static let maximumMessageSize = 1_048_576

    /// Reads one Chrome native message: a little-endian length, then that much JSON.
    public static func read<T: Decodable>(_ type: T.Type, from handle: FileHandle) throws -> T {
        let header = try handle.read(upToCount: 4) ?? Data()
        guard header.count == 4 else { throw RouterError("Native message header is missing.") }
        let length = Int(header.withUnsafeBytes { $0.loadUnaligned(as: UInt32.self).littleEndian })
        guard length > 0, length <= maximumMessageSize else { throw RouterError("Native message length is invalid.") }
        var payload = Data()
        while payload.count < length {
            guard let chunk = try handle.read(upToCount: length - payload.count), !chunk.isEmpty else {
                throw RouterError("Native message ended early.")
            }
            payload.append(chunk)
        }
        do { return try JSONDecoder().decode(T.self, from: payload) } catch {
            throw RouterError("Native message JSON is invalid.")
        }
    }

    public static func frame<T: Encodable>(_ value: T) throws -> Data {
        let payload = try JSONEncoder().encode(value)
        guard payload.count <= maximumMessageSize else { throw RouterError("Native message length is invalid.") }
        var length = UInt32(payload.count).littleEndian
        return Data(bytes: &length, count: 4) + payload
    }
}

/// Answers one request from the extension.
public struct NativeHost: Sendable {
    let paths: AppPaths

    public init(paths: AppPaths) {
        self.paths = paths
    }

    public func respond(to request: NativeRequest, probe: RouteProbe? = nil) -> NativeResponse {
        do {
            return try handle(request, probe: probe)
        } catch let error as RouterError {
            return .failure(error.message, code: error.code)
        } catch {
            return .failure(error.localizedDescription)
        }
    }

    func handle(_ request: NativeRequest, probe: RouteProbe? = nil) throws -> NativeResponse {
        let store = ConfigStore(paths: paths)
        let discovery = ProfileDiscovery(paths: paths)
        var response = NativeResponse.success
        switch request.operation {
        case "health":
            _ = try store.load()
            response.appVersion = Product.version
            // The extension checks health every minute, so a Chrome update is warmed long before the next click.
            ChromeWarmup(paths: paths).warmIfUpdated()
        case "openPrivacySettings":
            try openPrivacySettings()
        case "listProfiles":
            response.profiles = try discovery.profiles()
        case "getRuleSnapshot":
            response.snapshot = RuleSnapshot(try store.load())
        case "setProfileRouting":
            guard let directory = request.profileDirectory else { throw RouterError("A profile is required.") }
            guard let enabled = request.enabled else { throw RouterError("A routing preference is required.") }
            guard discovery.contains(directory) else { throw RouterError("The Chrome profile is unavailable.") }
            response.snapshot = RuleSnapshot(try store.setProfileRouting(directory, enabled: enabled, onlyIfUnset: request.onlyIfUnset ?? false))
        case "setProfileDisplay":
            guard let directory = request.profileDirectory else { throw RouterError("A profile is required.") }
            guard discovery.contains(directory) else { throw RouterError("The Chrome profile is unavailable.") }
            response.snapshot = RuleSnapshot(try store.setProfileDisplay(directory, display: request.display))
        case "listDisplays":
            response.displays = DisplayMakers.connected()
        case "claimPlacements":
            guard let directory = request.profileDirectory else { throw RouterError("A profile is required.") }
            let claimed = try PlacementQueue(paths: paths).claim(request.urls ?? [], profileDirectory: directory)
            response.claimedUrls = claimed
            // Read fresh, so a display chosen in another profile applies before this one's next sync.
            if !claimed.isEmpty { response.display = try store.load().profileDisplays[directory] }
        case "saveConfig":
            guard let config = request.config else { throw RouterError("saveConfig requires a configuration.") }
            let known = Set(try discovery.profiles().map(\.directory))
            response.snapshot = RuleSnapshot(try store.save(config, knownProfiles: known))
        case "identifyProfile":
            response.profileDirectory = try discovery.profile(accountID: request.profileAccountId, email: request.profileAccountEmail)?.directory
        case "routeUrl":
            guard let raw = request.url, let url = URL(string: raw) else { throw RouterError("routeUrl requires a URL.") }
            guard Matcher.isSupportedWebURL(url) else { throw RouterError("Only HTTP and HTTPS links can be routed.") }
            guard let source = request.sourceProfileDirectory else { throw RouterError("routeUrl requires a source profile.") }
            guard let target = request.targetProfileDirectory else { throw RouterError("routeUrl requires a destination profile.") }
            let outcome = try RouteEngine(paths: paths).routeFromExtension(url, source: source, expectedTarget: target, probe: probe)
            response.routed = outcome.opened
            response.reason = outcome.reason
            response.targetProfileDirectory = outcome.targetProfileDirectory
        default:
            return .failure("Unsupported native operation: \(request.operation)")
        }
        return response
    }
}

/// Opens the pane where the user lets the app read browser data.
public func openPrivacySettings() throws {
    let pane = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders")!
    guard NSWorkspace.shared.open(pane) else { throw RouterError("Could not open Privacy & Security settings.") }
}
