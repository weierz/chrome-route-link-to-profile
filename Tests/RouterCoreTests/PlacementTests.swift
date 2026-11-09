import Foundation
import Testing
@testable import RouterCore

@Test func placementsAreClaimedOncePerProfileAndExpire() throws {
    let paths = try chromePaths(try temporaryDirectory(), profiles: [:])
    let queue = PlacementQueue(paths: paths)
    let start = Date(timeIntervalSince1970: 1_000_000)
    try queue.add(URL(string: "https://Example.com")!, profileDirectory: "Default", now: start)
    try queue.add(URL(string: "https://example.org/a")!, profileDirectory: "Default", now: start)
    #expect(try queue.claim(["https://example.com/"], profileDirectory: "Profile 1", now: start).isEmpty)
    #expect(try queue.claim(["https://example.com/", "https://other.test/"], profileDirectory: "Default", now: start) == ["https://example.com/"])
    #expect(try queue.claim(["https://example.com/"], profileDirectory: "Default", now: start).isEmpty)
    let late = start.addingTimeInterval(PlacementQueue.lifetime + 1)
    #expect(try queue.claim(["https://example.org/a"], profileDirectory: "Default", now: late).isEmpty)
    #expect(!FileManager.default.fileExists(atPath: paths.placementsURL.path))
}

@Test func hostSetsProfileDisplaysAndRuleSavesKeepThem() throws {
    let paths = try chromePaths(try temporaryDirectory(), profiles: ["Default": ["name": "Personal"]])
    let host = NativeHost(paths: paths)
    var set = NativeRequest(operation: "setProfileDisplay")
    set.profileDirectory = "Default"
    set.display = DisplayPreference.builtIn
    #expect(host.respond(to: set).snapshot?.profileDisplays == ["Default": "builtIn"])
    var save = NativeRequest(operation: "saveConfig")
    save.config = RouterConfig(rules: [rule("example.com")])
    #expect(host.respond(to: save).snapshot?.profileDisplays == ["Default": "builtIn"])
    set.display = nil
    #expect(host.respond(to: set).snapshot?.profileDisplays == [:])
    set.profileDirectory = "Missing"
    #expect(host.respond(to: set).error == "The Chrome profile is unavailable.")
}

@Test func hostClaimsPendingPlacements() throws {
    let paths = try chromePaths(try temporaryDirectory(), profiles: ["Default": ["name": "Personal"]])
    _ = try ConfigStore(paths: paths).setProfileDisplay("Default", display: "DELL U2720Q")
    try PlacementQueue(paths: paths).add(URL(string: "https://example.com/")!, profileDirectory: "Default")
    var claim = NativeRequest(operation: "claimPlacements")
    claim.profileDirectory = "Default"
    claim.urls = ["https://example.com/", "https://example.net/"]
    let response = NativeHost(paths: paths).respond(to: claim)
    #expect(response.claimedUrls == ["https://example.com/"])
    #expect(response.display == "DELL U2720Q")
}

@Test func configsWithoutDisplaysStillDecode() throws {
    let json = #"{"schemaVersion":1,"revision":1,"enabled":true,"rules":[],"defaultAction":"chrome-normal"}"#
    #expect(try JSONDecoder().decode(RouterConfig.self, from: Data(json.utf8)).profileDisplays.isEmpty)
}

@Test func displayMakersUseBrandNamesAndSkipUnknownCodes() {
    #expect(DisplayMakers.brand(forCode: "AOC") == "AOC")
    #expect(DisplayMakers.brand(forCode: "gsm") == "LG")
    #expect(DisplayMakers.brand(forCode: "DEL") == "Dell")
    #expect(DisplayMakers.brand(forCode: "ZZZ") == nil)
}

@Test func hostListsDisplaysWithoutFailing() {
    let response = NativeHost(paths: AppPaths.live).respond(to: NativeRequest(operation: "listDisplays"))
    #expect(response.ok)
    #expect(response.displays != nil)
}
