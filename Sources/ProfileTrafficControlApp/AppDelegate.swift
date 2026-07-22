import AppKit
import RouterCore

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApplication.shared.setActivationPolicy(.accessory)
        AppModel.shared.start()
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        var webURLs: [URL] = []

        for url in urls {
            switch IncomingURLDispatcher.action(for: url) {
            case .showRules:
                RulesWindowController.shared.show()
            case let .route(webURL):
                webURLs.append(webURL)
            case .ignore:
                break
            }
        }

        if !webURLs.isEmpty {
            AppModel.shared.routeIncoming(webURLs)
        }
    }
}
