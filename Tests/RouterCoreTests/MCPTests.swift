import Foundation
import Testing
@testable import RouterCore

private func mcpPaths() throws -> AppPaths {
    try chromePaths(try temporaryDirectory(), profiles: ["Default": ["name": "Personal"], "Profile 1": ["name": "Work"]])
}

/// Sends one JSON-RPC request and returns the decoded reply.
private func send(_ server: MCPServer, _ method: String, _ params: [String: Any] = [:], id: Any = 1) throws -> [String: Any] {
    let request: [String: Any] = ["jsonrpc": "2.0", "id": id, "method": method, "params": params]
    let line = String(decoding: try JSONSerialization.data(withJSONObject: request), as: UTF8.self)
    let reply = try #require(server.respond(to: line))
    #expect(!reply.contains("\n"))
    return try #require(try JSONSerialization.jsonObject(with: Data(reply.utf8)) as? [String: Any])
}

/// Calls a tool and returns its structured result, or its error text.
private func tool(_ server: MCPServer, _ name: String, _ arguments: [String: Any] = [:]) throws -> (value: [String: Any], error: String?) {
    let result = try #require(try send(server, "tools/call", ["name": name, "arguments": arguments])["result"] as? [String: Any])
    let text = (result["content"] as? [[String: Any]])?.first?["text"] as? String
    if result["isError"] as? Bool == true { return ([:], text) }
    return (try #require(result["structuredContent"] as? [String: Any]), nil)
}

private func ruleIDs(_ value: [String: Any]) -> [String] {
    let snapshot = value["snapshot"] as? [String: Any] ?? value
    return (snapshot["rules"] as? [[String: Any]] ?? []).compactMap { $0["id"] as? String }
}

@Test func mcpNegotiatesTheProtocolAndListsTools() throws {
    let server = MCPServer(paths: try mcpPaths())
    let initialize = try #require(try send(server, "initialize", ["protocolVersion": "2025-03-26"])["result"] as? [String: Any])
    #expect(initialize["protocolVersion"] as? String == "2025-03-26")
    let future = try #require(try send(server, "initialize", ["protocolVersion": "2099-01-01"])["result"] as? [String: Any])
    #expect(future["protocolVersion"] as? String == MCPServer.protocolVersions[0])
    let tools = try #require((try send(server, "tools/list")["result"] as? [String: Any])?["tools"] as? [[String: Any]])
    #expect(tools.compactMap { $0["name"] as? String } == [
        "list_profiles", "get_rules", "test_url", "open_url", "add_rule", "update_rule",
        "delete_rule", "move_rule", "set_routing", "set_profile_routing", "set_profile_display",
    ])
    #expect(server.respond(to: #"{"jsonrpc":"2.0","method":"notifications/initialized"}"#) == nil)
    #expect((try send(server, "nope")["error"] as? [String: Any])?["code"] as? Int == -32601)
    #expect((try send(server, "tools/call", ["name": "nope"])["error"] as? [String: Any])?["code"] as? Int == -32602)
    #expect(server.respond(to: "{oops").map { $0.contains("-32700") } == true)
    #expect(try send(server, "ping", id: "a")["id"] as? String == "a")
}

@Test func mcpAddsRulesFirstAndEditsThemInPlace() throws {
    let paths = try mcpPaths()
    let server = MCPServer(paths: paths)
    let first = try tool(server, "add_rule", ["pattern": "example.com", "profile": "Work"])
    #expect(first.error == nil)
    let firstID = try #require((first.value["rule"] as? [String: Any])?["id"] as? String)
    #expect((first.value["rule"] as? [String: Any])?["targetProfileDirectory"] as? String == "Profile 1")
    let second = try tool(server, "add_rule", ["pattern": "news.example", "matchType": "startsWith", "profile": "Default"])
    let secondID = try #require((second.value["rule"] as? [String: Any])?["id"] as? String)
    #expect(ruleIDs(second.value) == [secondID, firstID])

    let moved = try tool(server, "move_rule", ["id": secondID, "position": 2])
    #expect(ruleIDs(moved.value) == [firstID, secondID])
    let updated = try tool(server, "update_rule", ["id": firstID, "enabled": false, "targetURL": "https://example.org/"])
    let rule = try #require(updated.value["rule"] as? [String: Any])
    #expect(rule["enabled"] as? Bool == false)
    #expect(rule["pattern"] as? String == "example.com")
    #expect(rule["targetURL"] as? String == "https://example.org/")
    let cleared = try tool(server, "update_rule", ["id": firstID, "targetURL": ""])
    #expect((cleared.value["rule"] as? [String: Any])?["targetURL"] == nil)

    #expect(ruleIDs(try tool(server, "delete_rule", ["id": firstID]).value) == [secondID])
    #expect(try ConfigStore(paths: paths).load().rules.map(\.id) == [secondID])
}

@Test func mcpRefusesEditsToRulesThatChangedSinceTheyWereRead() throws {
    let paths = try mcpPaths()
    let server = MCPServer(paths: paths)
    let read = try #require(try tool(server, "get_rules").value["revision"] as? Int64)
    // The extension saves in the meantime.
    _ = try ConfigStore(paths: paths).save(RouterConfig(rules: [rule("extension.example")]))
    let stale = try tool(server, "add_rule", ["pattern": "example.com", "profile": "Default", "expectedRevision": read])
    #expect(stale.error?.contains("changed since revision") == true)
    // Without a revision the edit applies on top of the extension's save.
    let applied = try tool(server, "add_rule", ["pattern": "example.com", "profile": "Default"])
    #expect(ruleIDs(applied.value).count == 2)
    let current = try #require((applied.value["snapshot"] as? [String: Any])?["revision"] as? Int64)
    #expect(try tool(server, "set_routing", ["enabled": false, "expectedRevision": current]).error == nil)
    #expect(try ConfigStore(paths: paths).load().enabled == false)
}

@Test func mcpRefusesWhatTheRulesPageRefuses() throws {
    let server = MCPServer(paths: try mcpPaths())
    #expect(try tool(server, "add_rule", ["pattern": "example.com", "profile": "Gone"]).error?.contains("No Chrome profile") == true)
    #expect(try tool(server, "add_rule", ["pattern": "  ", "profile": "Default"]).error == "pattern must not be empty.")
    #expect(try tool(server, "add_rule", ["pattern": "(", "matchType": "regex", "profile": "Default"]).error?.contains("regular expression") == true)
    #expect(try tool(server, "add_rule", ["pattern": "a", "matchType": "glob", "profile": "Default"]).error?.contains("matchType") == true)
    #expect(try tool(server, "add_rule", ["pattern": "a", "profile": "Default", "enabled": 1]).error == "enabled must be true or false.")
    #expect(try tool(server, "add_rule", ["pattern": "a", "profile": "Default", "position": 3]).error == "position must be from 1 to 1.")
    #expect(try tool(server, "add_rule", ["pattern": "example.com", "profile": "Default"]).error == nil)
    let duplicate = try tool(server, "add_rule", ["pattern": "EXAMPLE.com", "profile": "Work"])
    #expect(duplicate.error == "Rule 1 already matches the same URLs. Update that rule instead.")
    #expect(try tool(server, "add_rule", ["pattern": "a.example", "profile": "Default", "targetURL": "https://a.example/x"]).error?
        .contains("own pattern") == true)
    #expect(try tool(server, "add_rule", ["pattern": "b.example", "profile": "Default", "targetURL": "https://c.example/"]).error == nil)
    #expect(try tool(server, "add_rule", ["pattern": "c.example", "profile": "Default", "targetURL": "https://b.example/"]).error?
        .contains("would keep converting") == true)
    #expect(try tool(server, "delete_rule", ["id": UUID().uuidString]).error?.contains("No rule has id") == true)
}

@Test func mcpSetsProfileRoutingAndTestsURLsWithoutOpeningThem() throws {
    let paths = try mcpPaths()
    let server = MCPServer(paths: paths)
    let paused = try tool(server, "set_profile_routing", ["profile": "Work", "enabled": false])
    #expect((paused.value["snapshot"] as? [String: Any])?["profileRouting"] as? [String: Bool] == ["Profile 1": false])
    _ = try tool(server, "add_rule", ["pattern": "old.example", "profile": "Default", "targetURL": "https://new.example/"])
    _ = try tool(server, "add_rule", ["pattern": "new.example", "profile": "Work", "position": 2])
    let test = try tool(server, "test_url", ["url": "https://old.example/page"]).value
    #expect(test["outcome"] as? String == "matched")
    #expect(test["openURL"] as? String == "https://new.example/")
    #expect(test["profileDirectory"] as? String == "Default")
    #expect(test["rulePosition"] as? Int == 1)
    #expect(try tool(server, "test_url", ["url": "https://other.example/"]).value["outcome"] as? String == "noMatch")
    #expect(try tool(server, "test_url", ["url": "file:///tmp/a"]).error == "url must be an HTTP or HTTPS URL.")
    _ = try tool(server, "set_routing", ["enabled": false])
    #expect(try tool(server, "test_url", ["url": "https://old.example/"]).value["outcome"] as? String == "routingOff")
    // The fake paths have no Chrome, so opening reports the failure instead of launching.
    #expect(try tool(server, "open_url", ["url": "https://old.example/", "profile": "Work"]).error == "Google Chrome was not found.")
}

@Test func mcpNamesTheClientAppWhenMacOSBlocksBrowserData() throws {
    let paths = try mcpPaths()
    try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: paths.chromeLocalState.path)
    defer { try? FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: paths.chromeLocalState.path) }
    #expect(try tool(MCPServer(paths: paths), "list_profiles").error == MCPServer.accessGuidance)
}

@Test func findsConversionLoopsLikeTheExtension() {
    var a = rule("a.example"), b = rule("b.example"), c = rule("c.example")
    a.targetURL = "https://b.example/"
    b.targetURL = "https://a.example/"
    #expect(Matcher.firstConversionLoop([a, b])?.map(\.id) == [a.id, b.id, a.id])
    b.targetURL = "https://c.example/"
    #expect(Matcher.firstConversionLoop([a, b, c]) == nil)
    c.targetURL = "https://c.example/x"
    #expect(Matcher.conversionLoop([c], from: c)?.map(\.id) == [c.id, c.id])
    // A rule whose profile is missing is skipped, so it cannot close a loop.
    b.targetURL = "https://a.example/"
    b.targetProfileDirectory = "Gone"
    #expect(Matcher.firstConversionLoop([a, b], profiles: ["Default"]) == nil)
}
