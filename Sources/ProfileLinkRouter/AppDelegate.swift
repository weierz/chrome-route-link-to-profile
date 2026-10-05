import AppKit
import RouterCore
import Sparkle

enum Health: Equatable {
    case ready
    case needsBrowserAccess(String)
    case problem(String)
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate, SPUStandardUserDriverDelegate {
    private static let hideIconKey = "HideMenuBarIcon"

    private let paths = AppPaths.live
    private var statusItem: NSStatusItem!
    private var setupError: String?
    private var health: Health = .ready
    private lazy var updater = SPUStandardUpdaterController(startingUpdater: false, updaterDelegate: nil, userDriverDelegate: self)

    private var iconHidden: Bool {
        get { UserDefaults.standard.bool(forKey: Self.hideIconKey) }
        set {
            UserDefaults.standard.set(newValue, forKey: Self.hideIconKey)
            statusItem.isVisible = !newValue
        }
    }

    // MARK: Lifecycle

    func applicationDidFinishLaunching(_ notification: Notification) {
        setupError = setUpNativeFiles()
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        statusItem.button?.image = menuBarImage()
        statusItem.button?.toolTip = Product.name
        let menu = NSMenu()
        menu.delegate = self
        statusItem.menu = menu
        // macOS also launches the app to open links when it is the default browser. Only a
        // launch the user started brings a hidden icon back.
        let userLaunch = notification.userInfo?[NSApplication.launchIsDefaultUserInfoKey] as? Bool ?? false
        if userLaunch { iconHidden = false }
        statusItem.isVisible = !iconHidden
        if Bundle.main.object(forInfoDictionaryKey: "SUFeedURL") != nil {
            updater.startUpdater()
        }
    }

    // Opening the app from Finder, Spotlight, or Launchpad while it runs.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        iconHidden = false
        return true
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        let router = RouteEngine(paths: paths)
        for url in urls {
            do {
                _ = try router.routeExternal(url)
            } catch {
                NSLog("Could not open an external link: %@", error.localizedDescription)
            }
        }
    }

    // MARK: Menu

    func menuNeedsUpdate(_ menu: NSMenu) {
        health = checkHealth()
        menu.removeAllItems()
        let status: String
        switch health {
        case .ready: status = "Routing links to Chrome profiles"
        case .needsBrowserAccess(let browser): status = "Needs access to \(browser) data"
        case .problem: status = "Needs attention — show details"
        }
        let statusItem = item(status, health == .ready ? nil : #selector(showStatus))
        menu.addItem(statusItem)
        menu.addItem(.separator())
        menu.addItem(item("Open Rules…", #selector(openRules), key: ","))
        if case .needsBrowserAccess(let browser) = health {
            menu.addItem(item("Allow Access to \(browser) Data…", #selector(showStatus)))
        }
        menu.addItem(item("Set Up Chrome Extension…", #selector(setUpExtension)))
        menu.addItem(.separator())
        let update = item("Check for Updates…", #selector(checkForUpdates))
        menu.addItem(update)
        menu.addItem(item("Hide Menu Bar Icon…", #selector(hideIcon)))
        let troubleshooting = NSMenuItem(title: "Troubleshooting", action: nil, keyEquivalent: "")
        let submenu = NSMenu()
        submenu.addItem(item("Repair Browser Connection", #selector(repair)))
        submenu.addItem(item("Show Extension Folder", #selector(showExtensionFolder)))
        submenu.addItem(item("Open Privacy & Security Settings…", #selector(openPrivacy)))
        troubleshooting.submenu = submenu
        menu.addItem(troubleshooting)
        menu.addItem(.separator())
        menu.addItem(item("About \(Product.name)", #selector(showAbout)))
        menu.addItem(item("Quit \(Product.name)", #selector(NSApplication.terminate(_:)), key: "q", target: NSApp))
    }

    private func item(_ title: String, _ action: Selector?, key: String = "", target: AnyObject? = nil) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
        item.target = action == nil ? nil : (target ?? self)
        item.isEnabled = action != nil
        return item
    }

    @objc private func showStatus() {
        switch health {
        case .ready: break
        case .needsBrowserAccess(let browser): grantAccess(browser)
        case .problem(let detail):
            if ask("\(Product.name) needs attention", detail, ["Repair Browser Connection", "OK"]) == 0 { repair() }
        }
    }

    private func grantAccess(_ browser: String) {
        let message = """
        \(Product.name) reads \(browser)’s list of profiles to route each link to the right one. macOS needs your permission first.

        1. Click Open Privacy & Security.
        2. Under Files & Folders, expand \(Product.name).
        3. Turn on \(browser).

        The menu shows “Routing links” once access is allowed.
        """
        if ask("Allow access to \(browser) data", message, ["Open Privacy & Security", "Cancel"]) == 0 {
            openPrivacy()
        }
    }

    @objc private func openRules() {
        report("Couldn’t open the rules") { try ChromeLauncher(paths: paths).openExtensionRules() }
    }

    @objc private func setUpExtension() {
        let message = """
        Chrome opens its Extensions page and Finder shows the extension folder.

        In each Chrome profile you use:
        1. Turn on Developer mode.
        2. Click Load unpacked and choose the folder that opened.
        3. Pin \(Product.name) to the toolbar.
        """
        guard ask("Set up the Chrome extension", message, ["Continue", "Cancel"]) == 0 else { return }
        setupError = setUpNativeFiles()
        if let setupError { return tell("Couldn’t set up the extension", setupError) }
        NSWorkspace.shared.open(paths.extensionDirectory)
        report("Couldn’t open Chrome") { try ChromeLauncher(paths: paths).openExtensionsPage() }
    }

    @objc private func checkForUpdates() {
        guard Bundle.main.object(forInfoDictionaryKey: "SUFeedURL") != nil else {
            return tell("Updates aren’t set up", "This build has no update address. Download the newest version manually.")
        }
        updater.checkForUpdates(nil)
    }

    @objc private func hideIcon() {
        let message = "\(Product.name) keeps routing links while its icon is hidden. To show the icon again, open \(Product.name) from your Applications folder."
        if ask("Hide the menu bar icon?", message, ["Hide Icon", "Cancel"]) == 0 { iconHidden = true }
    }

    @objc private func repair() {
        setupError = setUpNativeFiles()
        if let setupError {
            tell("Couldn’t repair the browser connection", setupError)
        } else {
            tell("Browser connection repaired", "The extension can reach \(Product.name) again.")
        }
    }

    @objc private func showExtensionFolder() {
        report("Couldn’t show the extension folder") {
            NSWorkspace.shared.open(try deployExtension())
        }
    }

    @objc private func openPrivacy() {
        report("Couldn’t open Privacy & Security") { try openPrivacySettings() }
    }

    @objc private func showAbout() {
        NSApp.activate(ignoringOtherApps: true)
        NSApp.orderFrontStandardAboutPanel(nil)
    }

    // MARK: Sparkle

    var supportsGentleScheduledUpdateReminders: Bool { true }

    func standardUserDriverWillHandleShowingUpdate(_ handleShowingUpdate: Bool, forUpdate update: SUAppcastItem, state: SPUUserUpdateState) {
        // A menu bar app has no window of its own; bring the update window forward.
        NSApp.activate(ignoringOtherApps: true)
    }

    // MARK: Helpers

    private func checkHealth() -> Health {
        if let setupError { return .problem(setupError) }
        do {
            _ = try ProfileDiscovery(paths: paths).profiles()
            return .ready
        } catch where isAccessDenied(error) {
            return .needsBrowserAccess(Product.chromeDisplayName)
        } catch {
            return .problem(error.localizedDescription)
        }
    }

    /// Registers the native helper and deploys the bundled extension. Returns a problem, if any.
    private func setUpNativeFiles() -> String? {
        do {
            let helper = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/ProfileLinkRouterNativeHost")
            try Installation.installNativeHost(paths: paths, helper: helper)
            try deployExtension()
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    @discardableResult
    private func deployExtension() throws -> URL {
        guard let bundled = Bundle.main.resourceURL?.appendingPathComponent("extension") else {
            throw RouterError("The bundled Chrome extension is missing.")
        }
        return try Installation.deployExtension(from: bundled, to: paths.extensionDirectory)
    }

    private func menuBarImage() -> NSImage? {
        guard let url = Bundle.main.url(forResource: "MenuBarIcon", withExtension: "png"),
              let image = NSImage(contentsOf: url) else { return nil }
        image.size = NSSize(width: 18, height: 18)
        // macOS tints a template image to match the other menu bar icons.
        image.isTemplate = true
        return image
    }

    private func report(_ title: String, _ action: () throws -> Void) {
        do { try action() } catch { tell(title, error.localizedDescription) }
    }

    private func ask(_ title: String, _ message: String, _ buttons: [String]) -> Int {
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = message
        buttons.forEach { alert.addButton(withTitle: $0) }
        return alert.runModal().rawValue - NSApplication.ModalResponse.alertFirstButtonReturn.rawValue
    }

    private func tell(_ title: String, _ message: String) {
        _ = ask(title, message, ["OK"])
    }
}
