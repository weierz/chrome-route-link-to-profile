import AppKit
import Combine
import Foundation
import RouterCore

@MainActor
final class AppModel: ObservableObject {
    static let shared = AppModel()

    @Published var config: RouterConfig = .initial
    @Published private(set) var profiles: [ChromeProfile] = []
    @Published private(set) var isDefaultHandler = false
    @Published private(set) var nativeHostInstalled = false
    @Published private(set) var hasUnsavedChanges = false
    @Published private(set) var statusMessage = "Starting…"
    @Published var errorMessage: String?

    private let paths: AppPaths
    private let store: ConfigStore
    private let discovery: ProfileDiscovery
    private let engine: RouteEngine
    private let installer: NativeHostInstaller
    private var savedConfig: RouterConfig = .initial
    private var hasStarted = false

    private init(paths: AppPaths = .live()) {
        self.paths = paths
        store = ConfigStore(paths: paths)
        discovery = ProfileDiscovery(paths: paths)
        engine = RouteEngine(paths: paths)
        installer = NativeHostInstaller(paths: paths)
    }

    func start() {
        guard !hasStarted else { return }
        hasStarted = true
        reloadFromDisk()
        installNativeHost()
        refreshDefaultHandlerStatus()
    }

    func reloadFromDisk() {
        do {
            let loaded = try store.load()
            config = loaded
            savedConfig = loaded
            profiles = try discovery.profiles()
            hasUnsavedChanges = false
            statusMessage = profiles.isEmpty ? "No Chrome profiles found" : "Ready"
            errorMessage = nil
        } catch {
            statusMessage = "Setup needs attention"
            errorMessage = error.localizedDescription
        }
    }

    func refreshProfiles() {
        do {
            profiles = try discovery.profiles()
            errorMessage = nil
        } catch {
            profiles = []
            errorMessage = error.localizedDescription
        }
    }

    func markDirty() {
        var comparableConfig = config
        comparableConfig.revision = savedConfig.revision
        hasUnsavedChanges = comparableConfig != savedConfig
    }

    func save() {
        do {
            let saved = try store.save(config)
            config = saved
            savedConfig = saved
            hasUnsavedChanges = false
            statusMessage = "Rules saved"
            errorMessage = nil
        } catch {
            statusMessage = "Could not save rules"
            errorMessage = error.localizedDescription
        }
    }

    func setEnabled(_ enabled: Bool) {
        config.enabled = enabled
        markDirty()
        save()
    }

    func addRule() {
        guard let target = profiles.first else {
            errorMessage = "Open Google Chrome and create a profile before adding routes."
            return
        }
        config.rules.append(
            RouteRule(
                name: "New route",
                pattern: "example.com",
                targetProfileDirectory: target.directory
            )
        )
        markDirty()
    }

    func removeRule(id: UUID) {
        config.rules.removeAll { $0.id == id }
        markDirty()
    }

    func moveRule(id: UUID, offset: Int) {
        guard
            let source = config.rules.firstIndex(where: { $0.id == id }),
            config.rules.indices.contains(source + offset)
        else {
            return
        }
        let rule = config.rules.remove(at: source)
        config.rules.insert(rule, at: source + offset)
        markDirty()
    }

    func installNativeHost() {
        do {
            try installer.install(appBundleURL: Bundle.main.bundleURL)
            nativeHostInstalled = true
        } catch {
            nativeHostInstalled = false
            errorMessage = error.localizedDescription
        }
    }

    func refreshDefaultHandlerStatus() {
        guard let probe = URL(string: "https://profile-traffic-control.invalid/") else { return }
        let handlerURL = NSWorkspace.shared.urlForApplication(toOpen: probe)
        isDefaultHandler = handlerURL?.standardizedFileURL == Bundle.main.bundleURL.standardizedFileURL
    }

    func requestDefaultHandler() {
        let appURL = Bundle.main.bundleURL
        NSWorkspace.shared.setDefaultApplication(
            at: appURL,
            toOpenURLsWithScheme: "http"
        ) { [weak self] httpError in
            DispatchQueue.main.async {
                guard let self else { return }
                if let httpError {
                    self.errorMessage = httpError.localizedDescription
                    return
                }
                NSWorkspace.shared.setDefaultApplication(
                    at: appURL,
                    toOpenURLsWithScheme: "https"
                ) { [weak self] httpsError in
                    DispatchQueue.main.async {
                        guard let self else { return }
                        self.errorMessage = httpsError?.localizedDescription
                        self.refreshDefaultHandlerStatus()
                        if httpsError == nil {
                            self.statusMessage = "Links from other apps enabled"
                        }
                    }
                }
            }
        }
    }

    func routeIncoming(_ urls: [URL]) {
        for url in urls where RouteMatcher.isSupportedWebURL(url) {
            do {
                let outcome = try engine.routeExternal(url: url)
                statusMessage = outcome.targetProfileDirectory.map { "Opened in \($0)" } ?? "Opened in Chrome"
                errorMessage = nil
            } catch {
                statusMessage = "Could not open link"
                errorMessage = error.localizedDescription
            }
        }
    }
}
