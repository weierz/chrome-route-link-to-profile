import Foundation
import Testing
@testable import RouterCore

struct Fixture: Decodable {
    struct Case: Decodable {
        var url: String
        var expectedRuleId: String?
    }
    var rules: [RouteRule]
    var cases: [Case]
}

@Test func sharedMatchingFixturesAgreeWithTheExtension() throws {
    let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        .appendingPathComponent("../../fixtures/matching.json")
    let fixture = try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
    let config = RouterConfig(rules: fixture.rules)
    for item in fixture.cases {
        #expect(Matcher.findMatchingRule(item.url, in: config)?.id == item.expectedRuleId, "\(item.url)")
    }
}

@Test func normalizesURLsLikeBrowsers() {
    #expect(Matcher.normalizedWebURL("https://EXAMPLE.com:443") == "https://example.com/")
    #expect(Matcher.normalizedWebURL("HTTP://Example.com:8080/Path?q=1#top") == "http://example.com:8080/Path?q=1#top")
    #expect(Matcher.normalizedWebURL(" https://example.com/a ") == "https://example.com/a")
    #expect(Matcher.normalizedWebURL("file:///tmp/a") == nil)
    #expect(Matcher.normalizedWebURL("not a url") == nil)
}

@Test func disabledRoutingMatchesNothing() {
    var config = RouterConfig(rules: [rule("example.com")])
    #expect(Matcher.findMatchingRule("https://example.com/", in: config) != nil)
    config.enabled = false
    #expect(Matcher.findMatchingRule("https://example.com/", in: config) == nil)
}
