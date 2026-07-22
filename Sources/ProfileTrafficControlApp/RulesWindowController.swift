import AppKit
import SwiftUI

@MainActor
final class RulesWindowController: NSObject, NSWindowDelegate {
    static let shared = RulesWindowController()

    private var window: NSWindow?

    func show() {
        let rulesWindow = window ?? makeWindow()
        rulesWindow.makeKeyAndOrderFront(nil)
        NSApplication.shared.activate(ignoringOtherApps: true)
    }

    private func makeWindow() -> NSWindow {
        let hostingController = NSHostingController(rootView: ContentView(model: AppModel.shared))
        let window = NSWindow(contentViewController: hostingController)
        window.title = "Profile Traffic Control"
        window.styleMask = [.titled, .closable, .miniaturizable, .resizable]
        window.setContentSize(NSSize(width: 860, height: 680))
        window.minSize = NSSize(width: 760, height: 560)
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.center()
        window.setFrameAutosaveName("RoutingRulesWindow")
        self.window = window
        return window
    }
}
