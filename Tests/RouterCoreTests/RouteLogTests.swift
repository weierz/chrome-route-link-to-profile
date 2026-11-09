import Foundation
import Testing
@testable import RouterCore

@Test func routeLogNamesTheSlowestStageAndKeepsOnlyTheHost() throws {
    var request = NativeRequest(operation: "routeUrl")
    request.url = "https://example.com/private/path?token=secret"
    request.sourceProfileDirectory = "Default"
    request.targetProfileDirectory = "Profile 1"
    var trace = RouteTrace()
    trace.routeId = "route-1"
    trace.kind = "link"
    trace.clickedAt = 1_000
    trace.workerStartedAt = 1_010
    trace.workerReceivedAt = 1_020
    trace.sentAt = 1_030
    request.trace = trace
    let probe = RouteProbe()
    probe.mark("helperStarted", at: 1_040)
    probe.mark("requestRead", at: 1_050)
    probe.mark("chromeStarted", at: 1_060)
    probe.mark("chromeExited", at: 6_060)
    var response = NativeResponse.success
    response.routed = true
    let entry = try #require(RouteLog.entry(request: request, response: response, probe: probe))
    #expect(entry["totalMs"] as? Int == 5_060)
    #expect(entry["slowest"] as? String == "chromeStarted→chromeExited 5000ms")
    #expect(entry["workerAgeMs"] as? Int == 10)
    #expect(entry["host"] as? String == "example.com")
    #expect((entry["ms"] as? [String: Int])?["nativeSent"] == 30)
    let data = try JSONSerialization.data(withJSONObject: entry)
    #expect(!String(decoding: data, as: UTF8.self).contains("secret"))

    let directory = try temporaryDirectory()
    RouteLog.write(entry, to: directory)
    RouteLog.write(entry, to: directory)
    let lines = try String(contentsOf: directory.appendingPathComponent("routes.log"), encoding: .utf8).split(separator: "\n")
    #expect(lines.count == 2)
}

@Test func routeLogSkipsFastBackgroundRequests() {
    var request = NativeRequest(operation: "health")
    var trace = RouteTrace()
    trace.sentAt = 1_000
    request.trace = trace
    let probe = RouteProbe()
    probe.mark("replied", at: 1_040)
    #expect(RouteLog.entry(request: request, response: .success, probe: probe) == nil)
    probe.mark("replied", at: 2_000)
    #expect(RouteLog.entry(request: request, response: .success, probe: probe)?["operation"] as? String == "health")
}

@Test func routeLogRecordsEveryPlacementClaim() {
    var request = NativeRequest(operation: "claimPlacements")
    request.profileDirectory = "Default"
    request.urls = ["https://example.com/", "https://example.org/"]
    var response = NativeResponse.success
    response.claimedUrls = ["https://example.com/"]
    response.display = DisplayPreference.builtIn
    let probe = RouteProbe()
    probe.mark("replied", at: 1_010)
    let entry = RouteLog.entry(request: request, response: response, probe: probe)
    #expect(entry?["profile"] as? String == "Default")
    #expect(entry?["tabs"] as? Int == 2)
    #expect(entry?["claimed"] as? Int == 1)
    #expect(entry?["display"] as? String == "builtIn")
    #expect(!(entry?.description.contains("example") ?? true))
}
