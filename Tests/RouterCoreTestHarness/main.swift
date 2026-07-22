import Foundation
import RouterCore

private enum HarnessError: LocalizedError {
    case failed(String)

    var errorDescription: String? {
        switch self {
        case let .failed(message): message
        }
    }
}

private struct MatchingFixture: Decodable {
    let rules: [RouteRule]
    let cases: [MatchingCase]
}

private struct MatchingCase: Decodable {
    let url: String
    let expectedRuleId: UUID?
}

@main
struct RouterCoreTestHarness {
    static func main() throws {
        let tests: [(String, () throws -> Void)] = [
            ("shared matching fixtures", testSharedMatchingFixtures),
            ("exact URL normalization", testEqualsNormalizesURL),
            ("configuration persistence", testConfigStore),
            ("Chrome profile discovery", testProfileDiscovery),
            ("Chrome profile identity matching", testProfileIdentityMatching),
            ("native message framing", testNativeMessageFraming),
            ("safe Chrome arguments", testChromeLaunchArguments),
            ("incoming URL dispatch", testIncomingURLDispatch),
        ]

        var failures = 0
        for (name, test) in tests {
            do {
                try test()
                print("PASS: \(name)")
            } catch {
                failures += 1
                fputs("FAIL: \(name): \(error.localizedDescription)\n", stderr)
            }
        }
        guard failures == 0 else {
            throw HarnessError.failed("\(failures) Swift test(s) failed.")
        }
        print("Swift core tests: \(tests.count) passed, 0 failed")
    }

    private static func testSharedMatchingFixtures() throws {
        let fixtureURL = repositoryRoot.appendingPathComponent("fixtures/matching.json")
        let fixture = try JSONDecoder().decode(MatchingFixture.self, from: Data(contentsOf: fixtureURL))
        let config = RouterConfig(rules: fixture.rules)
        for testCase in fixture.cases {
            let url = try requiredURL(testCase.url)
            let matched = RouteMatcher.matchingRule(for: url, in: config)
            try expect(matched?.id == testCase.expectedRuleId, "Unexpected match for \(testCase.url)")
        }
    }

    private static func testEqualsNormalizesURL() throws {
        let rule = RouteRule(
            name: "Normalized",
            matchType: .equals,
            pattern: "https://EXAMPLE.com",
            targetProfileDirectory: "Default"
        )
        try expect(
            RouteMatcher.matches(rule: rule, url: requiredURL("https://example.com/")),
            "Exact URL normalization failed."
        )
    }

    private static func testConfigStore() throws {
        let temporaryRoot = temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: temporaryRoot) }
        let paths = testPaths(root: temporaryRoot)
        let store = ConfigStore(paths: paths)
        let initial = try store.load()
        try expect(initial.schemaVersion == 1, "Unexpected schema version.")
        try expect(FileManager.default.fileExists(atPath: paths.configURL.path), "Config file was not created.")

        var changed = initial
        changed.rules = [
            RouteRule(name: "Work", pattern: "github.com", targetProfileDirectory: "Profile 1"),
        ]
        let saved = try store.save(changed)
        try expect(saved.revision > initial.revision, "Config revision did not advance.")
        try expect(try store.load() == saved, "Saved config did not round-trip.")
    }

    private static func testProfileDiscovery() throws {
        let temporaryRoot = temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: temporaryRoot) }
        let paths = testPaths(root: temporaryRoot)
        try FileManager.default.createDirectory(
            at: paths.chromeUserDataDirectory.appendingPathComponent("Default"),
            withIntermediateDirectories: true
        )
        try FileManager.default.createDirectory(
            at: paths.chromeUserDataDirectory.appendingPathComponent("Profile 2"),
            withIntermediateDirectories: true
        )
        let localState: [String: Any] = [
            "profile": [
                "info_cache": [
                    "Default": [
                        "name": "Personal",
                        "gaia_id": "gaia-personal",
                        "user_name": "private@example.com",
                    ],
                    "Profile 2": [
                        "name": "Work",
                        "gaia_id": "gaia-work",
                        "user_name": "work@example.com",
                    ],
                ],
            ],
        ]
        try JSONSerialization.data(withJSONObject: localState).write(to: paths.chromeLocalStateURL)
        let profiles = try ProfileDiscovery(paths: paths).profiles()
        try expect(
            profiles == [
                ChromeProfile(directory: "Default", displayName: "Personal"),
                ChromeProfile(directory: "Profile 2", displayName: "Work"),
            ],
            "Profiles were not parsed or sorted correctly."
        )
    }

    private static func testProfileIdentityMatching() throws {
        let temporaryRoot = temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: temporaryRoot) }
        let paths = testPaths(root: temporaryRoot)
        for directory in ["Default", "Profile 2", "Profile 3"] {
            try FileManager.default.createDirectory(
                at: paths.chromeUserDataDirectory.appendingPathComponent(directory),
                withIntermediateDirectories: true
            )
        }
        let localState: [String: Any] = [
            "profile": [
                "info_cache": [
                    "Default": [
                        "name": "Personal",
                        "gaia_id": "gaia-personal",
                        "user_name": "private@example.com",
                    ],
                    "Profile 2": [
                        "name": "Work",
                        "gaia_id": "gaia-work",
                        "user_name": "shared@example.com",
                    ],
                    "Profile 3": [
                        "name": "Other Work",
                        "gaia_id": "gaia-other-work",
                        "user_name": "shared@example.com",
                    ],
                ],
            ],
        ]
        try JSONSerialization.data(withJSONObject: localState).write(to: paths.chromeLocalStateURL)
        let discovery = ProfileDiscovery(paths: paths)
        try expect(
            try discovery.profile(matchingAccountId: "gaia-work", email: nil)?.directory == "Profile 2",
            "A unique Chrome account ID should identify its profile."
        )
        try expect(
            try discovery.profile(matchingAccountId: nil, email: "PRIVATE@EXAMPLE.COM")?.directory == "Default",
            "Email fallback should be case-insensitive."
        )
        try expect(
            try discovery.profile(matchingAccountId: nil, email: "shared@example.com") == nil,
            "An ambiguous identity must not bind a profile."
        )
    }

    private static func testNativeMessageFraming() throws {
        let response = NativeResponse(ok: true, routed: true, reason: "matched")
        let framed = try NativeMessageIO.framedData(for: response)
        let pipe = Pipe()
        try pipe.fileHandleForWriting.write(contentsOf: framed)
        try pipe.fileHandleForWriting.close()
        let payload = try NativeMessageIO.readFramedMessage(from: pipe.fileHandleForReading)
        let decoded = try JSONDecoder().decode(NativeResponse.self, from: payload)
        try expect(decoded.ok && decoded.routed == true && decoded.reason == "matched", "Framing round-trip failed.")
    }

    private static func testChromeLaunchArguments() throws {
        let launcher = ChromeLauncher(paths: testPaths(root: temporaryDirectory()))
        let url = try requiredURL("https://example.com/path?q=hello%20world")
        try expect(
            try launcher.launchArguments(url: url, profileDirectory: "Profile 2") ==
                ["--profile-directory=Profile 2", "https://example.com/path?q=hello%20world"],
            "Chrome arguments changed or were combined."
        )
        do {
            _ = try launcher.launchArguments(url: url, profileDirectory: "../Default")
            throw HarnessError.failed("Unsafe profile directory was accepted.")
        } catch ChromeLauncherError.invalidProfileDirectory {
            // Expected.
        }
    }

    private static func testIncomingURLDispatch() throws {
        let webURL = try requiredURL("https://example.com/path")
        try expect(
            IncomingURLDispatcher.action(for: webURL) == .route(webURL),
            "HTTP links should be routed without showing the rules window."
        )
        try expect(
            IncomingURLDispatcher.action(for: requiredURL("profiletrafficcontrol://rules")) == .showRules,
            "The explicit rules URL should show the rules window."
        )
        try expect(
            IncomingURLDispatcher.action(for: requiredURL("profiletrafficcontrol://unknown")) == .ignore,
            "Unknown app URLs should be ignored."
        )
        try expect(
            IncomingURLDispatcher.action(for: requiredURL("file:///tmp/example")) == .ignore,
            "Non-web URLs should be ignored."
        )
    }

    private static func expect(_ condition: @autoclosure () throws -> Bool, _ message: String) throws {
        guard try condition() else { throw HarnessError.failed(message) }
    }

    private static func requiredURL(_ value: String) throws -> URL {
        guard let url = URL(string: value) else { throw HarnessError.failed("Invalid test URL: \(value)") }
        return url
    }

    private static var repositoryRoot: URL {
        URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
    }

    private static func temporaryDirectory() -> URL {
        FileManager.default.temporaryDirectory
            .appendingPathComponent("ProfileTrafficControlTests-\(UUID().uuidString)", isDirectory: true)
    }

    private static func testPaths(root: URL) -> AppPaths {
        AppPaths(
            supportDirectory: root.appendingPathComponent("support", isDirectory: true),
            chromeUserDataDirectory: root.appendingPathComponent("chrome", isDirectory: true),
            nativeHostManifestDirectory: root.appendingPathComponent("native-hosts", isDirectory: true),
            chromeApplicationURL: root.appendingPathComponent("Google Chrome.app", isDirectory: true)
        )
    }
}
