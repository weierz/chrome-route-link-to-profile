import AppKit
import SwiftUI

struct MenuBarView: View {
    @ObservedObject var model: AppModel

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Image(systemName: "arrow.triangle.branch")
                    .foregroundStyle(.blue)
                VStack(alignment: .leading, spacing: 1) {
                    Text("Profile Traffic Control")
                        .font(.headline)
                    Text(model.statusMessage)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }

            Divider()

            Toggle(
                "Routing enabled",
                isOn: Binding(
                    get: { model.config.enabled },
                    set: { model.setEnabled($0) }
                )
            )

            Button("Open Routing Rules…") {
                RulesWindowController.shared.show()
            }
            .keyboardShortcut(",", modifiers: .command)

            if !model.isDefaultHandler {
                Button("Route Links from Other Apps…") {
                    model.requestDefaultHandler()
                }
            }

            Divider()

            Button("Quit") {
                NSApplication.shared.terminate(nil)
            }
            .keyboardShortcut("q", modifiers: .command)
        }
        .padding(12)
        .frame(width: 270)
    }
}
