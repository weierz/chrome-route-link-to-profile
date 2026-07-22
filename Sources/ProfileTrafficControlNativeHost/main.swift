import Foundation
import RouterCore

@main
struct ProfileTrafficControlNativeHost {
    static func main() {
        let response: NativeResponse
        do {
            let payload = try NativeMessageIO.readFramedMessage(from: .standardInput)
            let request = try JSONDecoder().decode(NativeRequest.self, from: payload)
            response = try handle(request)
        } catch {
            writeDiagnostic(error.localizedDescription)
            response = .failure(error)
        }

        do {
            try NativeMessageIO.writeFramedMessage(response, to: .standardOutput)
        } catch {
            writeDiagnostic(error.localizedDescription)
        }
    }

    private static func handle(_ request: NativeRequest) throws -> NativeResponse {
        let paths = AppPaths.live()
        let store = ConfigStore(paths: paths)
        let discovery = ProfileDiscovery(paths: paths)

        switch request.operation {
        case "health":
            _ = try store.load()
            return NativeResponse(ok: true, appVersion: "0.1.0")

        case "listProfiles":
            return NativeResponse(ok: true, profiles: try discovery.profiles())

        case "getRuleSnapshot":
            return NativeResponse(ok: true, snapshot: RuleSnapshot(config: try store.load()))

        case "routeUrl":
            guard
                let rawURL = request.url,
                let url = URL(string: rawURL),
                let source = request.sourceProfileDirectory,
                let target = request.targetProfileDirectory
            else {
                return .failure("routeUrl requires url, sourceProfileDirectory, and targetProfileDirectory.")
            }
            let outcome = try RouteEngine(paths: paths).routeFromExtension(
                url: url,
                sourceProfileDirectory: source,
                expectedTargetProfileDirectory: target
            )
            return NativeResponse(
                ok: true,
                routed: outcome.opened,
                reason: outcome.reason,
                targetProfileDirectory: outcome.targetProfileDirectory
            )

        case "openApp":
            guard let appURL = containingAppURL() else {
                return .failure("The Profile Traffic Control app bundle could not be located.")
            }
            let process = Process()
            process.executableURL = URL(fileURLWithPath: "/usr/bin/open")
            process.arguments = [appURL.path]
            try process.run()
            return NativeResponse(ok: true)

        default:
            return .failure("Unsupported native operation: \(request.operation)")
        }
    }

    private static func containingAppURL() -> URL? {
        guard let executable = CommandLine.arguments.first else { return nil }
        let appURL = URL(fileURLWithPath: executable)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        return appURL.pathExtension == "app" ? appURL : nil
    }

    private static func writeDiagnostic(_ message: String) {
        guard let data = "ProfileTrafficControlNativeHost: \(message)\n".data(using: .utf8) else { return }
        try? FileHandle.standardError.write(contentsOf: data)
    }
}
