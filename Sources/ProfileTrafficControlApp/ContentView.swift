import AppKit
import RouterCore
import SwiftUI

struct ContentView: View {
    @ObservedObject var model: AppModel

    var body: some View {
        VStack(spacing: 0) {
            header
            Divider()
            statusStrip
            Divider()
            rulesEditor
            Divider()
            footer
        }
        .frame(minWidth: 760, idealWidth: 860, minHeight: 560, idealHeight: 680)
        .background(Color(nsColor: .windowBackgroundColor))
        .onChange(of: model.config) { _ in
            model.markDirty()
        }
        .alert(
            "Profile Traffic Control",
            isPresented: Binding(
                get: { model.errorMessage != nil },
                set: { if !$0 { model.errorMessage = nil } }
            ),
            actions: {
                Button("OK", role: .cancel) { model.errorMessage = nil }
            },
            message: {
                Text(model.errorMessage ?? "Unknown error")
            }
        )
    }

    private var header: some View {
        HStack(spacing: 14) {
            ZStack {
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(
                        LinearGradient(
                            colors: [Color.indigo, Color.blue],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        )
                    )
                Image(systemName: "arrow.triangle.branch")
                    .font(.system(size: 24, weight: .semibold))
                    .foregroundStyle(.white)
            }
            .frame(width: 50, height: 50)

            VStack(alignment: .leading, spacing: 3) {
                Text("Profile Traffic Control")
                    .font(.title2.weight(.semibold))
                Text("Send every link to the Chrome profile where it belongs.")
                    .foregroundStyle(.secondary)
            }
            Spacer()
            Toggle("Routing enabled", isOn: $model.config.enabled)
                .toggleStyle(.switch)
                .labelsHidden()
                .help("Enable or pause all routing rules")
        }
        .padding(20)
    }

    private var statusStrip: some View {
        HStack(spacing: 18) {
            statusPill(
                title: model.isDefaultHandler ? "Other apps connected" : "Chrome clicks only",
                systemImage: model.isDefaultHandler ? "checkmark.circle.fill" : "info.circle.fill",
                color: model.isDefaultHandler ? .green : .secondary
            )
            statusPill(
                title: model.nativeHostInstalled ? "Extension bridge ready" : "Bridge unavailable",
                systemImage: model.nativeHostInstalled ? "checkmark.circle.fill" : "xmark.circle.fill",
                color: model.nativeHostInstalled ? .green : .red
            )
            statusPill(
                title: "\(model.profiles.count) Chrome profile\(model.profiles.count == 1 ? "" : "s")",
                systemImage: "person.2.fill",
                color: .blue
            )
            Spacer()
            if !model.isDefaultHandler {
                Button("Route Links from Other Apps") {
                    model.requestDefaultHandler()
                }
                .buttonStyle(.borderedProminent)
                .help("Optional: make this app the HTTP/HTTPS handler for links from Mail, Slack, Notion, and other apps")
            } else {
                Button("Recheck") {
                    model.refreshDefaultHandlerStatus()
                }
            }
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 12)
        .background(Color(nsColor: .controlBackgroundColor).opacity(0.6))
    }

    private func statusPill(title: String, systemImage: String, color: Color) -> some View {
        Label(title, systemImage: systemImage)
            .font(.callout.weight(.medium))
            .foregroundStyle(color)
    }

    private var rulesEditor: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                VStack(alignment: .leading, spacing: 3) {
                    Text("Routing rules")
                        .font(.headline)
                    Text("Rules are evaluated from top to bottom. The first match wins.")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Button {
                    model.refreshProfiles()
                } label: {
                    Label("Refresh profiles", systemImage: "arrow.clockwise")
                }
                Button {
                    model.addRule()
                } label: {
                    Label("New route", systemImage: "plus")
                }
                .buttonStyle(.borderedProminent)
                .disabled(model.profiles.isEmpty)
            }

            if model.config.rules.isEmpty {
                VStack(spacing: 10) {
                    Image(systemName: "signpost.right.and.left")
                        .font(.system(size: 34, weight: .medium))
                        .foregroundStyle(.secondary)
                    Text("No routes yet")
                        .font(.title3.weight(.semibold))
                    Text("Add a route to send matching links to a Chrome profile.")
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ScrollView {
                    LazyVStack(spacing: 10) {
                        ForEach($model.config.rules) { $rule in
                            RuleCard(
                                rule: $rule,
                                profiles: model.profiles,
                                canMoveUp: model.config.rules.first?.id != rule.id,
                                canMoveDown: model.config.rules.last?.id != rule.id,
                                moveUp: { model.moveRule(id: rule.id, offset: -1) },
                                moveDown: { model.moveRule(id: rule.id, offset: 1) },
                                remove: { model.removeRule(id: rule.id) }
                            )
                        }
                    }
                    .padding(.vertical, 2)
                }
            }
        }
        .padding(20)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var footer: some View {
        HStack {
            Circle()
                .fill(model.hasUnsavedChanges ? Color.orange : Color.green)
                .frame(width: 8, height: 8)
            Text(model.hasUnsavedChanges ? "Unsaved changes" : model.statusMessage)
                .font(.callout)
                .foregroundStyle(.secondary)
            Spacer()
            Button("Reload") {
                model.reloadFromDisk()
            }
            .disabled(!model.hasUnsavedChanges)
            Button("Save Changes") {
                model.save()
            }
            .buttonStyle(.borderedProminent)
            .keyboardShortcut("s", modifiers: .command)
            .disabled(!model.hasUnsavedChanges)
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 14)
    }
}

private struct RuleCard: View {
    @Binding var rule: RouteRule
    let profiles: [ChromeProfile]
    let canMoveUp: Bool
    let canMoveDown: Bool
    let moveUp: () -> Void
    let moveDown: () -> Void
    let remove: () -> Void

    var body: some View {
        VStack(spacing: 12) {
            HStack(spacing: 10) {
                Toggle("", isOn: $rule.enabled)
                    .labelsHidden()
                    .toggleStyle(.switch)
                TextField("Route name", text: $rule.name)
                    .font(.headline)
                    .textFieldStyle(.plain)
                Spacer()
                Button(action: moveUp) {
                    Image(systemName: "arrow.up")
                }
                .disabled(!canMoveUp)
                .help("Move rule up")
                Button(action: moveDown) {
                    Image(systemName: "arrow.down")
                }
                .disabled(!canMoveDown)
                .help("Move rule down")
                Button(role: .destructive, action: remove) {
                    Image(systemName: "trash")
                }
                .help("Delete rule")
            }

            HStack(spacing: 10) {
                Picker("Match", selection: $rule.matchType) {
                    ForEach(MatchType.allCases) { type in
                        Text(type.label).tag(type)
                    }
                }
                .labelsHidden()
                .frame(width: 110)

                TextField("example.com", text: $rule.pattern)
                    .textFieldStyle(.roundedBorder)

                Image(systemName: "arrow.right")
                    .foregroundStyle(.tertiary)

                Picker("Chrome profile", selection: $rule.targetProfileDirectory) {
                    ForEach(profiles) { profile in
                        Text("\(profile.displayName) · \(profile.directory)")
                            .tag(profile.directory)
                    }
                }
                .labelsHidden()
                .frame(width: 220)
            }
        }
        .padding(14)
        .background(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(Color(nsColor: .controlBackgroundColor))
        )
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(Color.primary.opacity(0.08))
        )
        .opacity(rule.enabled ? 1 : 0.55)
    }
}
