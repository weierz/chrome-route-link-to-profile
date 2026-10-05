import Foundation
import Testing
@testable import RouterCore

@Test func discoversAndIdentifiesLocalProfiles() throws {
    let paths = try chromePaths(try temporaryDirectory(), profiles: [
        "Default": ["name": "Personal", "gaia_id": "personal", "user_name": "me@example.com"],
        "Profile 1": ["name": "Work", "gaia_id": "work", "user_name": "work@example.com"],
        "Profile 2": ["name": "Archived"],
    ], folders: ["Default", "Profile 1"])
    let discovery = ProfileDiscovery(paths: paths)
    #expect(try discovery.profiles() == [
        ChromeProfile(directory: "Default", displayName: "Personal"),
        ChromeProfile(directory: "Profile 1", displayName: "Work"),
    ])
    #expect(try discovery.profile(accountID: "work", email: nil)?.directory == "Profile 1")
    #expect(try discovery.profile(accountID: nil, email: "ME@EXAMPLE.COM")?.directory == "Default")
    #expect(discovery.contains("Profile 1"))
    #expect(!discovery.contains("Profile 2"))
    #expect(!discovery.contains("../Default"))
}

@Test func ambiguousOrMissingIdentityIsNotGuessed() throws {
    let shared = ProfileDiscovery(paths: try chromePaths(try temporaryDirectory(), profiles: [
        "Default": ["name": "Personal", "gaia_id": "shared", "user_name": "me@example.com"],
        "Profile 1": ["name": "Work", "gaia_id": "shared"],
    ]))
    #expect(try shared.profile(accountID: "shared", email: "me@example.com") == nil)
    let duplicateEmail = ProfileDiscovery(paths: try chromePaths(try temporaryDirectory(), profiles: [
        "Default": ["name": "Personal", "user_name": "me@example.com"],
        "Profile 1": ["name": "Work", "user_name": "ME@example.com"],
    ]))
    #expect(try duplicateEmail.profile(accountID: nil, email: "me@example.com") == nil)
    #expect(try duplicateEmail.profile(accountID: nil, email: nil) == nil)
}

@Test func permissionDenialExplainsTheExactSettingsPath() throws {
    let paths = try chromePaths(try temporaryDirectory(), profiles: ["Default": ["name": "Personal"]])
    try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: paths.chromeLocalState.path)
    defer { try? FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: paths.chromeLocalState.path) }
    let error = try #require(throws: RouterError.self) { try ProfileDiscovery(paths: paths).profiles() }
    #expect(isAccessDenied(error))
    #expect(error.message.contains("Privacy & Security → Files & Folders → Profile Link Router, then turn on Google Chrome."))
}

@Test func missingAndMalformedMetadataStayDistinctFromAccessDenial() throws {
    let paths = try chromePaths(try temporaryDirectory(), profiles: [:])
    try Data("not-json".utf8).write(to: paths.chromeLocalState)
    #expect(throws: RouterError("Chrome profile metadata is malformed.")) { try ProfileDiscovery(paths: paths).profiles() }
    try FileManager.default.removeItem(at: paths.chromeLocalState)
    let missing = try #require(throws: RouterError.self) { try ProfileDiscovery(paths: paths).profiles() }
    #expect(missing.message == "Google Chrome profile metadata was not found.")
    #expect(!isAccessDenied(missing))
}
