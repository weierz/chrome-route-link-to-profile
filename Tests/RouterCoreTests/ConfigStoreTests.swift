import Foundation
import Testing
@testable import RouterCore

@Test func missingDestinationsDoNotBlockUnrelatedEditsButNewUnknownTargetsAreRejected() throws {
    let store = ConfigStore(url: try temporaryDirectory().appendingPathComponent("config.json"))
    let missing = rule("missing.example", target: "Deleted")
    let initial = try store.save(RouterConfig(rules: [missing, rule("valid.example")]))
    let known: Set = ["Default"]
    var draft = initial
    draft.rules[1].pattern = "updated.example"
    let saved = try store.save(draft, knownProfiles: known)
    #expect(saved.rules[0] == missing)
    #expect(try store.load().rules[1].pattern == "updated.example")
    var added = saved
    added.rules.append(rule("new.example", enabled: false, target: "Deleted"))
    #expect(throws: RouterError.self) { try store.save(added, knownProfiles: known) }
    var retargeted = saved
    retargeted.rules[1].targetProfileDirectory = "Deleted"
    #expect(throws: RouterError.self) { try store.save(retargeted, knownProfiles: known) }
    #expect(try store.load() == saved)
    var reassigned = saved
    reassigned.rules[0].targetProfileDirectory = "Default"
    #expect(try store.save(reassigned, knownProfiles: known).rules[0].targetProfileDirectory == "Default")
}

@Test func duplicateConditionsAreRemovedOnSaveRegardlessOfDestination() throws {
    let store = ConfigStore(url: try temporaryDirectory().appendingPathComponent("config.json"))
    let first = rule("example.com", target: "Profile 1")
    let saved = try store.save(RouterConfig(rules: [first, rule(" EXAMPLE.com ")]))
    #expect(saved.rules == [first])
    #expect(try store.load() == saved)
}

@Test func duplicateMigrationIsPersistedOnceAndKeepsTheActiveRulePriority() throws {
    let url = try temporaryDirectory().appendingPathComponent("config.json")
    let active = rule("example.com", target: "Profile 1")
    let earlier = rule("example.com/path")
    let original = RouterConfig(revision: 7, rules: [rule("example.com", enabled: false), earlier, active, rule("EXAMPLE.COM")])
    try JSONEncoder().encode(original).write(to: url)
    let store = ConfigStore(url: url)
    let migrated = try store.load()
    #expect(migrated.rules == [earlier, active])
    #expect(migrated.revision > 7)
    #expect(try JSONDecoder().decode(RouterConfig.self, from: Data(contentsOf: url)) == migrated)
    #expect(try store.load() == migrated)
}

@Test func duplicateIdentityFollowsURLSemanticsWithoutMergingDistinctConditions() throws {
    let store = ConfigStore(url: try temporaryDirectory().appendingPathComponent("config.json"))
    let exact = rule("https://EXAMPLE.com:443", .equals)
    let path = rule("https://example.com/Path", .equals)
    let lowerPath = rule("https://example.com/path", .equals)
    let contains = rule("https://example.com/")
    let disabled = rule("disabled.com", enabled: false)
    let saved = try store.save(RouterConfig(rules: [
        exact, rule("https://example.com/", .equals, target: "Profile 1"), path, lowerPath, contains, disabled,
        rule("DISABLED.com", enabled: false, target: "Profile 1"),
    ]))
    #expect(saved.rules == [exact, path, lowerPath, contains, disabled])
}

@Test func ruleSavesPreserveProfileEditsAndMigrationCannotOverwriteThem() throws {
    let store = ConfigStore(url: try temporaryDirectory().appendingPathComponent("config.json"))
    var draft = try store.load()
    _ = try store.setProfileRouting("Default", enabled: false)
    draft.enabled = false
    let saved = try store.save(draft)
    #expect(!saved.enabled)
    #expect(saved.profileRouting["Default"] == false)
    _ = try store.setProfileRouting("Default", enabled: true)
    _ = try store.setProfileRouting("Default", enabled: false, onlyIfUnset: true)
    #expect(try store.load().profileRouting["Default"] == true)
}

@Test func concurrentProfileUpdatesPreserveBothPreferences() async throws {
    let url = try temporaryDirectory().appendingPathComponent("config.json")
    _ = try ConfigStore(url: url).load()
    await withTaskGroup(of: Void.self) { group in
        for name in ["Default", "Profile 1", "Profile 2", "Profile 3"] {
            group.addTask { _ = try? ConfigStore(url: url).setProfileRouting(name, enabled: false) }
        }
    }
    #expect(try ConfigStore(url: url).load().profileRouting.count == 4)
}

@Test func importsTheLegacyConfigurationOnceWithoutChangingIt() throws {
    let root = try temporaryDirectory()
    let legacy = root.appendingPathComponent("Profile Traffic Control/config.json")
    try FileManager.default.createDirectory(at: legacy.deletingLastPathComponent(), withIntermediateDirectories: true)
    let original = RouterConfig(revision: 3, rules: [rule("example.com")])
    let legacyData = try JSONEncoder().encode(original)
    try legacyData.write(to: legacy)
    let store = ConfigStore(url: root.appendingPathComponent("Profile Link Router/config.json"), legacyURL: legacy)
    #expect(try store.load() == original)
    #expect(FileManager.default.fileExists(atPath: store.url.path))
    _ = try store.setProfileRouting("Default", enabled: false)
    #expect(try Data(contentsOf: legacy) == legacyData)
    #expect(try store.load().profileRouting["Default"] == false)
}

@Test func readsFilesWrittenByEarlierVersions() throws {
    let url = try temporaryDirectory().appendingPathComponent("config.json")
    try Data(#"{"schemaVersion":1,"revision":1,"enabled":true,"rules":[{"id":"00000000-0000-0000-0000-00000000000A","name":"","enabled":true,"matchType":"contains","pattern":"a.com","targetProfileDirectory":"Default"}],"defaultAction":"chrome-normal"}"#.utf8).write(to: url)
    let config = try ConfigStore(url: url).load()
    #expect(config.profileRouting.isEmpty)
    #expect(config.rules[0].id == "00000000-0000-0000-0000-00000000000A")
}

@Test func rejectsInvalidConfigurations() throws {
    let url = try temporaryDirectory().appendingPathComponent("config.json")
    try Data(#"{"schemaVersion":2,"revision":1,"enabled":true,"rules":[],"defaultAction":"chrome-normal"}"#.utf8).write(to: url)
    #expect(throws: RouterError("Unsupported configuration schema: 2.")) { try ConfigStore(url: url).load() }
    try Data("{".utf8).write(to: url)
    #expect(throws: RouterError("The routing configuration is malformed.")) { try ConfigStore(url: url).load() }
    let store = ConfigStore(url: try temporaryDirectory().appendingPathComponent("config.json"))
    #expect(throws: RouterError.self) { try store.save(RouterConfig(rules: [rule("  ")])) }
}

@Test func savesAdvanceTheRevisionAndKeepTheFilePrivate() throws {
    let store = ConfigStore(url: try temporaryDirectory().appendingPathComponent("config.json"))
    let initial = try store.load()
    let saved = try store.save(RouterConfig(rules: [rule("example.com", target: "Profile 1")]))
    #expect(saved.revision > initial.revision)
    #expect(try store.load() == saved)
    let permissions = try FileManager.default.attributesOfItem(atPath: store.url.path)[.posixPermissions] as? Int
    #expect(permissions == 0o600)
}

@Test func redirectRulesNeedAWebURLButNoProfile() throws {
    let store = ConfigStore(url: try temporaryDirectory().appendingPathComponent("config.json"))
    var redirect = rule("https://www.deepseek.com/", target: "")
    redirect.matchType = .equals
    redirect.targetURL = "https://chat.deepseek.com/"
    let saved = try store.save(RouterConfig(rules: [redirect]), knownProfiles: ["Default"])
    #expect(saved.rules == [redirect])
    #expect(try store.load().rules[0].targetURL == "https://chat.deepseek.com/")
    redirect.targetURL = "ftp://chat.deepseek.com/"
    #expect(throws: RouterError.self) { try store.save(RouterConfig(rules: [redirect])) }
}

@Test func externalLinksFollowRedirectsBeforeChoosingAProfile() throws {
    var redirect = rule("www.deepseek.com", target: "")
    redirect.targetURL = "https://chat.deepseek.com/"
    let routed = rule("chat.deepseek.com", target: "Profile 1")
    let config = RouterConfig(rules: [redirect, routed])
    let (url, match) = RouteEngine.resolveRedirects(URL(string: "https://www.deepseek.com/")!, in: config)
    #expect(url.absoluteString == "https://chat.deepseek.com/")
    #expect(match == routed)
    var converting = rule("www.deepseek.com", target: "Profile 1")
    converting.targetURL = "https://chat.deepseek.com/"
    let (convertedURL, convertedMatch) = RouteEngine.resolveRedirects(URL(string: "https://www.deepseek.com/x")!, in: RouterConfig(rules: [converting]))
    #expect(convertedURL.absoluteString == "https://chat.deepseek.com/")
    #expect(convertedMatch == converting)
    var loop = rule("deepseek.com", target: "")
    loop.targetURL = "https://chat.deepseek.com/"
    #expect(RouteEngine.resolveRedirects(URL(string: "https://www.deepseek.com/")!, in: RouterConfig(rules: [loop])).1 == nil)
}
