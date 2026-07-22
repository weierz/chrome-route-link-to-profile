import SwiftUI

@main
@MainActor
struct ProfileTrafficControlApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @StateObject private var model = AppModel.shared

    var body: some Scene {
        MenuBarExtra {
            MenuBarView(model: model)
        } label: {
            Label("Profile Traffic Control", systemImage: model.config.enabled ? "arrow.triangle.branch" : "pause.circle")
        }
        .menuBarExtraStyle(.window)

        Window("Profile Traffic Control", id: "rules") {
            ContentView(model: model)
        }
        .defaultSize(width: 860, height: 680)
    }
}
