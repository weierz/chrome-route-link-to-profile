import Foundation

/// Files the app owns inside the managed extension folder. The manifest is written last,
/// after the files it references. The extension ID stays stable through the manifest's
/// public key; Chrome still needs Load unpacked once and Reload after manual installs.
let extensionFiles = [
    "background.js", "content.js", "options.js", "route.js",
    "options.html", "options.css", "route.html", "route.css",
    "icons/icon-16.png", "icons/icon-32.png", "icons/icon-48.png", "icons/icon-128.png",
    "manifest.json",
]

public enum Installation {
    /// Points Chrome's native messaging at `helper` and removes the pre-rename registration.
    public static func installNativeHost(paths: AppPaths, helper: URL) throws {
        guard FileManager.default.isExecutableFile(atPath: helper.path) else {
            throw RouterError("The bundled native helper is missing.")
        }
        let manifest: [String: Any] = [
            "name": Product.nativeHostName,
            "description": "Routes Chrome links through \(Product.name)",
            "path": helper.resolvingSymlinksInPath().path,
            "type": "stdio",
            "allowed_origins": [Product.extensionOrigin],
        ]
        do {
            try FileManager.default.createDirectory(at: paths.nativeHostManifestDirectory, withIntermediateDirectories: true)
            let data = try JSONSerialization.data(withJSONObject: manifest, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
            try data.write(to: paths.nativeHostManifest, options: .atomic)
        } catch {
            throw RouterError("Could not install the Chrome native host manifest.")
        }
        let legacy = paths.nativeHostManifestDirectory.appendingPathComponent("\(Product.legacyNativeHostName).json")
        if FileManager.default.fileExists(atPath: legacy.path) {
            try? FileManager.default.removeItem(at: legacy)
        }
    }

    /// Copies the bundled extension into the managed folder Chrome loads. The whole package is
    /// read and validated first, unchanged files are left alone, and the folder itself is
    /// never removed because Chrome holds it open.
    @discardableResult
    public static func deployExtension(from source: URL, to destination: URL) throws -> URL {
        var contents: [(String, Data)] = []
        for relative in extensionFiles {
            guard let data = try? Data(contentsOf: source.appendingPathComponent(relative)) else {
                throw RouterError("The bundled Chrome extension is incomplete: \(relative).")
            }
            contents.append((relative, data))
        }
        guard let manifest = try? JSONSerialization.jsonObject(with: contents.last!.1) as? [String: Any] else {
            throw RouterError("The bundled Chrome extension manifest is invalid.")
        }
        guard manifest["manifest_version"] as? Int == 3, let key = manifest["key"] as? String, !key.isEmpty else {
            throw RouterError("The bundled Chrome extension manifest is missing its identity.")
        }
        guard source.standardizedFileURL != destination.standardizedFileURL else {
            throw RouterError("The bundled and installed extension folders must be different.")
        }
        for (relative, data) in contents {
            let target = destination.appendingPathComponent(relative)
            if (try? Data(contentsOf: target)) == data { continue }
            do {
                try FileManager.default.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
                try data.write(to: target, options: .atomic)
            } catch {
                throw RouterError("Could not update the Chrome extension file: \(relative).")
            }
        }
        for stale in ["popup.html", "popup.css", "popup.js"] {
            try? FileManager.default.removeItem(at: destination.appendingPathComponent(stale))
        }
        return destination
    }
}
