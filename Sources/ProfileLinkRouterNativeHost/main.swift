import Foundation
import RouterCore

// Chrome starts this helper for one request, reads one reply, and closes it.
let probe = RouteProbe()
if let started = RouteLog.processStartTime() { probe.mark("helperStarted", at: started) }
probe.mark("helperMain")
let response: NativeResponse
var request: NativeRequest?
do {
    request = try NativeMessaging.read(NativeRequest.self, from: .standardInput)
    probe.mark("requestRead")
    response = NativeHost(paths: .live).respond(to: request!, probe: probe)
} catch {
    response = .failure((error as? RouterError)?.message ?? error.localizedDescription)
}
if !response.ok {
    FileHandle.standardError.write(Data("ProfileLinkRouterNativeHost: \(response.error ?? "")\n".utf8))
}
// The routed tab appears once this Chrome process hands the link to the running browser.
// Nothing waits on the reply after a successful route, so timing that handoff costs nothing visible.
RouteLog.waitForChrome(probe)
do {
    try FileHandle.standardOutput.write(contentsOf: NativeMessaging.frame(response))
} catch {
    FileHandle.standardError.write(Data("ProfileLinkRouterNativeHost: \(error)\n".utf8))
}
probe.mark("replied")
if let entry = RouteLog.entry(request: request, response: response, probe: probe) { RouteLog.write(entry) }
