import Foundation

public enum NativeHostInstallerError: LocalizedError {
    case appBundleRequired
    case helperMissing

    public var errorDescription: String? {
        switch self {
        case .appBundleRequired: "Run Profile Traffic Control from its packaged app bundle."
        case .helperMissing: "The bundled Chrome helper is missing. Rebuild the macOS app."
        }
    }
}

public struct NativeHostInstaller: Sendable {
    public let paths: AppPaths

    public init(paths: AppPaths) {
        self.paths = paths
    }

    @discardableResult
    public func install(appBundleURL: URL) throws -> URL {
        guard appBundleURL.pathExtension == "app" else {
            throw NativeHostInstallerError.appBundleRequired
        }
        let helperURL = appBundleURL
            .appendingPathComponent("Contents/Helpers", isDirectory: true)
            .appendingPathComponent("ProfileTrafficControlNativeHost", isDirectory: false)
        guard FileManager.default.isExecutableFile(atPath: helperURL.path) else {
            throw NativeHostInstallerError.helperMissing
        }

        try FileManager.default.createDirectory(
            at: paths.nativeHostManifestDirectory,
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )

        let manifest: [String: Any] = [
            "name": ProjectConstants.nativeHostName,
            "description": "Routes Chrome links through Profile Traffic Control",
            "path": helperURL.path,
            "type": "stdio",
            "allowed_origins": [ProjectConstants.extensionOrigin],
        ]
        let data = try JSONSerialization.data(withJSONObject: manifest, options: [.prettyPrinted, .sortedKeys])
        try data.write(to: paths.nativeHostManifestURL, options: .atomic)
        try FileManager.default.setAttributes(
            [.posixPermissions: 0o600],
            ofItemAtPath: paths.nativeHostManifestURL.path
        )
        return paths.nativeHostManifestURL
    }

    public func isInstalled(appBundleURL: URL) -> Bool {
        guard
            let data = try? Data(contentsOf: paths.nativeHostManifestURL),
            let manifest = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            let path = manifest["path"] as? String
        else {
            return false
        }
        let expected = appBundleURL
            .appendingPathComponent("Contents/Helpers/ProfileTrafficControlNativeHost", isDirectory: false)
            .path
        return path == expected && FileManager.default.isExecutableFile(atPath: expected)
    }
}
