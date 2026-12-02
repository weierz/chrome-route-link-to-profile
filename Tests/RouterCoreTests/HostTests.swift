import Foundation
import Testing
@testable import RouterCore

@Test func unavailableRuleDoesNotMaskALaterAvailableRule() throws {
    let paths = try chromePaths(try temporaryDirectory(), profiles: ["Default": ["name": "Personal"]])
    let store = ConfigStore(paths: paths)
    let missing = rule("example.com", target: "Deleted")
    _ = try store.save(RouterConfig(rules: [missing, rule("example")]))
    let engine = RouteEngine(paths: paths)
    let url = URL(string: "https://example.com/")!
    let outcome = try engine.routeFromExtension(url, source: "Default", expectedTarget: "Default")
    #expect(outcome.reason == "sameProfile")
    #expect(!outcome.opened)
    #expect(try store.load().rules.count == 2)
    _ = try store.save(RouterConfig(rules: [missing]))
    #expect(try engine.routeFromExtension(url, source: "Default", expectedTarget: "Deleted").reason == "noMatch")
}

@Test func pausedSourceIsRejectedBeforeDiscoveringProfiles() throws {
    let root = try temporaryDirectory()
    let paths = AppPaths(supportDirectory: root, chromeUserDataDirectory: root.appendingPathComponent("missing"),
                         nativeHostManifestDirectory: root, chromeExecutable: root.appendingPathComponent("no-chrome"))
    _ = try ConfigStore(paths: paths).setProfileRouting("Default", enabled: false)
    let outcome = try RouteEngine(paths: paths).routeFromExtension(URL(string: "https://example.com/")!, source: "Default", expectedTarget: "Profile 1")
    #expect(!outcome.opened)
    #expect(outcome.reason == "profilePaused")
}

@Test func framingRoundTripsAndRejectsBadLengths() throws {
    let framed = try NativeMessaging.frame(NativeResponse.success)
    let pipe = Pipe()
    try pipe.fileHandleForWriting.write(contentsOf: framed)
    try pipe.fileHandleForWriting.close()
    let decoded = try NativeMessaging.read([String: Bool].self, from: pipe.fileHandleForReading)
    #expect(decoded == ["ok": true])
    let empty = Pipe()
    try empty.fileHandleForWriting.write(contentsOf: Data([0, 0, 0, 0]))
    try empty.fileHandleForWriting.close()
    #expect(throws: RouterError("Native message length is invalid.")) {
        try NativeMessaging.read([String: Bool].self, from: empty.fileHandleForReading)
    }
}

@Test func hostReportsPermissionDenialWithItsCode() throws {
    let paths = try chromePaths(try temporaryDirectory(), profiles: ["Default": ["name": "Personal"]])
    let host = NativeHost(paths: paths)
    #expect(host.respond(to: NativeRequest(operation: "listProfiles")).profiles?.count == 1)
    try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: paths.chromeLocalState.path)
    defer { try? FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: paths.chromeLocalState.path) }
    let denied = host.respond(to: NativeRequest(operation: "listProfiles"))
    #expect(!denied.ok)
    #expect(denied.errorCode == RouterError.browserAccessDenied)
    #expect(host.respond(to: NativeRequest(operation: "unknown")).error == "Unsupported native operation: unknown")
}

@Test func hostSavesRulesAndProfilePreferences() throws {
    let paths = try chromePaths(try temporaryDirectory(), profiles: ["Default": ["name": "Personal"], "Profile 1": ["name": "Work"]])
    let host = NativeHost(paths: paths)
    var save = NativeRequest(operation: "saveConfig")
    save.config = RouterConfig(rules: [rule("example.com", target: "Profile 1")])
    #expect(host.respond(to: save).snapshot?.rules.count == 1)
    var pause = NativeRequest(operation: "setProfileRouting")
    pause.profileDirectory = "Profile 1"
    pause.enabled = false
    #expect(host.respond(to: pause).snapshot?.profileRouting == ["Profile 1": false])
    pause.profileDirectory = "Missing"
    #expect(host.respond(to: pause).error == "The Chrome profile is unavailable.")
    var stale = NativeRequest(operation: "routeUrl")
    stale.url = "https://example.com/"
    stale.sourceProfileDirectory = "Default"
    stale.targetProfileDirectory = "Default"
    #expect(host.respond(to: stale).reason == "staleSnapshot")
}

@Test func writesANativeHostManifestAndRemovesTheLegacyOne() throws {
    let root = try temporaryDirectory()
    let paths = try chromePaths(root, profiles: [:])
    let helper = root.appendingPathComponent("ProfileLinkRouterNativeHost")
    FileManager.default.createFile(atPath: helper.path, contents: Data("#!/bin/sh\n".utf8), attributes: [.posixPermissions: 0o755])
    try FileManager.default.createDirectory(at: paths.nativeHostManifestDirectory, withIntermediateDirectories: true)
    let legacy = paths.nativeHostManifestDirectory.appendingPathComponent("dev.profiletrafficcontrol.nativehost.json")
    try Data("{}".utf8).write(to: legacy)
    try Installation.installNativeHost(paths: paths, helper: helper)
    #expect(!FileManager.default.fileExists(atPath: legacy.path))
    let manifest = try JSONSerialization.jsonObject(with: Data(contentsOf: paths.nativeHostManifest)) as? [String: Any]
    #expect(manifest?["name"] as? String == "com.weierz.profilelinkrouter")
    #expect(manifest?["allowed_origins"] as? [String] == ["chrome-extension://mfkmhfnhilbgkpjjahamepgciodlagin/"])
    #expect(manifest?["path"] as? String == helper.resolvingSymlinksInPath().path)
}

private func writePackage(_ source: URL, _ value: String) throws {
    for relative in extensionFiles {
        let file = source.appendingPathComponent(relative)
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data((relative == "manifest.json" ? #"{"manifest_version":3,"key":"stable-public-key"}"# : value).utf8).write(to: file)
    }
}

@Test func deploysTheExtensionWithoutRemovingTheFolderOrUserFiles() throws {
    let root = try temporaryDirectory()
    let source = root.appendingPathComponent("bundle"), destination = root.appendingPathComponent("installed")
    try writePackage(source, "old")
    try Installation.deployExtension(from: source, to: destination)
    try Data("keep".utf8).write(to: destination.appendingPathComponent("local-note.txt"))
    try Data("obsolete".utf8).write(to: destination.appendingPathComponent("popup.html"))
    try writePackage(source, "new")
    try Installation.deployExtension(from: source, to: destination)
    #expect(try String(contentsOf: destination.appendingPathComponent("background.js"), encoding: .utf8) == "new")
    #expect(try String(contentsOf: destination.appendingPathComponent("local-note.txt"), encoding: .utf8) == "keep")
    #expect(!FileManager.default.fileExists(atPath: destination.appendingPathComponent("popup.html").path))
}

@Test func incompleteOrUnidentifiedBundlesLeaveTheInstalledCopyIntact() throws {
    let root = try temporaryDirectory()
    let source = root.appendingPathComponent("bundle"), destination = root.appendingPathComponent("installed")
    try writePackage(source, "old")
    try Installation.deployExtension(from: source, to: destination)
    try writePackage(source, "new")
    try FileManager.default.removeItem(at: source.appendingPathComponent("route.js"))
    #expect(throws: RouterError.self) { try Installation.deployExtension(from: source, to: destination) }
    try writePackage(source, "new")
    try Data(#"{"manifest_version":3}"#.utf8).write(to: source.appendingPathComponent("manifest.json"))
    #expect(throws: RouterError.self) { try Installation.deployExtension(from: source, to: destination) }
    #expect(try String(contentsOf: destination.appendingPathComponent("background.js"), encoding: .utf8) == "old")
}

@Test func chromeIsWarmedOncePerInstalledVersion() throws {
    let root = try temporaryDirectory()
    let app = root.appendingPathComponent("Google Chrome.app/Contents")
    try FileManager.default.createDirectory(at: app.appendingPathComponent("MacOS"), withIntermediateDirectories: true)
    let executable = app.appendingPathComponent("MacOS/Google Chrome")
    let runs = root.appendingPathComponent("runs")
    try "#!/bin/sh\necho \"$1\" >> '\(runs.path)'\n".write(to: executable, atomically: true, encoding: .utf8)
    try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: executable.path)
    func install(_ version: String) throws {
        try (["CFBundleShortVersionString": version] as NSDictionary).write(to: app.appendingPathComponent("Info.plist"))
    }
    let warmup = ChromeWarmup(paths: AppPaths(supportDirectory: root.appendingPathComponent("support"), chromeUserDataDirectory: root,
                                              nativeHostManifestDirectory: root, chromeExecutable: executable))
    try install("1.0")
    #expect(warmup.warmIfUpdated())
    #expect(!warmup.warmIfUpdated())
    try install("1.1")
    #expect(warmup.warmIfUpdated())
    #expect(try String(contentsOf: runs, encoding: .utf8) == "--version\n--version\n")
}
