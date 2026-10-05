import Foundation
import RouterCore

// Chrome starts this helper for one request, reads one reply, and closes it.
let response: NativeResponse
do {
    let request = try NativeMessaging.read(NativeRequest.self, from: .standardInput)
    response = NativeHost(paths: .live).respond(to: request)
} catch {
    response = .failure((error as? RouterError)?.message ?? error.localizedDescription)
}
if !response.ok {
    FileHandle.standardError.write(Data("ProfileLinkRouterNativeHost: \(response.error ?? "")\n".utf8))
}
do {
    try FileHandle.standardOutput.write(contentsOf: NativeMessaging.frame(response))
} catch {
    FileHandle.standardError.write(Data("ProfileLinkRouterNativeHost: \(error)\n".utf8))
}
