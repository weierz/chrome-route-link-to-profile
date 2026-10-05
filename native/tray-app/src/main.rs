#[cfg(target_os = "macos")]
mod macos;
mod settings;
mod update;

use anyhow::{Context, Result};
use profile_link_router_core::{
    bundled_native_host_path, install_native_host, is_access_denied, open_extension_setup,
    open_privacy_settings, prepare_bundled_extension, AppPaths, ChromeLauncher, ProfileDiscovery,
    RouteEngine, APP_NAME, CHROME_DISPLAY_NAME, EXTENSION_ORIGIN, VERSION,
};
use settings::AppSettings;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tray_icon::{
    menu::{
        accelerator::{Accelerator, Code, Modifiers},
        Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu,
    },
    Icon, TrayIcon, TrayIconBuilder,
};
use update::Release;
use winit::{
    application::ApplicationHandler,
    event::StartCause,
    event_loop::{ActiveEventLoop, ControlFlow, EventLoop, EventLoopProxy},
};

mod item {
    pub const STATUS: &str = "status";
    pub const OPEN_RULES: &str = "open-rules";
    pub const GRANT_ACCESS: &str = "grant-access";
    pub const SET_UP_EXTENSION: &str = "set-up-extension";
    pub const UPDATE: &str = "update";
    pub const HIDE_ICON: &str = "hide-icon";
    pub const REPAIR: &str = "repair-connection";
    pub const SHOW_EXTENSION_FOLDER: &str = "show-extension-folder";
    pub const PRIVACY_SETTINGS: &str = "privacy-settings";
    pub const ABOUT: &str = "about";
}

const READY_REFRESH: Duration = Duration::from_secs(5 * 60);
// While the user is fixing a problem, notice the fix quickly.
const PROBLEM_REFRESH: Duration = Duration::from_secs(15);
const UPDATE_INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);
const FIRST_UPDATE_CHECK: Duration = Duration::from_secs(20);

#[derive(Clone, Debug, PartialEq)]
enum Health {
    Ready,
    NeedsBrowserAccess(&'static str),
    Problem(String),
}

#[derive(Clone, Debug, PartialEq)]
enum UpdateState {
    Idle,
    Checking,
    Available(Release),
    Installing,
}

/// Everything the menu shows, so it can be rebuilt on whichever thread owns the tray.
#[derive(Clone, Debug)]
struct MenuView {
    health: Health,
    update: UpdateState,
    visible: bool,
}

#[derive(Debug)]
enum UserEvent {
    Menu(MenuEvent),
    /// Links macOS hands over when the app is the default browser.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    OpenUrls(Vec<String>),
    /// The user opened the app from Finder, Spotlight, or Launchpad.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    OpenedByUser,
    UpdateChecked {
        result: Result<Option<Release>, String>,
        manual: bool,
    },
    UpdateInstalled(Result<PathBuf, String>),
}

fn build_menu(view: &MenuView) -> Result<Menu> {
    let menu = Menu::new();
    let (status, actionable) = match &view.health {
        Health::Ready => ("Routing links to Chrome profiles".to_owned(), false),
        Health::NeedsBrowserAccess(browser) => (format!("Needs access to {browser} data"), true),
        Health::Problem(_) => ("Needs attention — show details".to_owned(), true),
    };
    menu.append(&MenuItem::with_id(item::STATUS, status, actionable, None))?;
    menu.append(&PredefinedMenuItem::separator())?;
    menu.append(&MenuItem::with_id(
        item::OPEN_RULES,
        "Open Rules…",
        true,
        Some(Accelerator::new(Some(Modifiers::SUPER), Code::Comma)),
    ))?;
    if let Health::NeedsBrowserAccess(browser) = view.health {
        menu.append(&MenuItem::with_id(
            item::GRANT_ACCESS,
            format!("Allow Access to {browser} Data…"),
            true,
            None,
        ))?;
    }
    menu.append(&MenuItem::with_id(
        item::SET_UP_EXTENSION,
        "Set Up Chrome Extension…",
        true,
        None,
    ))?;
    menu.append(&PredefinedMenuItem::separator())?;
    let (update, enabled) = match &view.update {
        UpdateState::Idle => ("Check for Updates…".to_owned(), true),
        UpdateState::Checking => ("Checking for Updates…".to_owned(), false),
        UpdateState::Available(release) => (format!("Install Update {}…", release.version), true),
        UpdateState::Installing => ("Installing Update…".to_owned(), false),
    };
    menu.append(&MenuItem::with_id(item::UPDATE, update, enabled, None))?;
    menu.append(&MenuItem::with_id(
        item::HIDE_ICON,
        if cfg!(target_os = "macos") {
            "Hide Menu Bar Icon…"
        } else {
            "Hide Tray Icon…"
        },
        true,
        None,
    ))?;
    menu.append(&Submenu::with_items(
        "Troubleshooting",
        true,
        &[
            &MenuItem::with_id(item::REPAIR, "Repair Browser Connection", true, None),
            &MenuItem::with_id(
                item::SHOW_EXTENSION_FOLDER,
                "Show Extension Folder",
                true,
                None,
            ),
            &MenuItem::with_id(
                item::PRIVACY_SETTINGS,
                "Open Privacy & Security Settings…",
                cfg!(target_os = "macos"),
                None,
            ),
        ],
    )?)?;
    menu.append(&PredefinedMenuItem::separator())?;
    menu.append(&MenuItem::with_id(
        item::ABOUT,
        format!("About {APP_NAME}"),
        true,
        None,
    ))?;
    menu.append(&PredefinedMenuItem::quit(Some(&format!("Quit {APP_NAME}"))))?;
    Ok(menu)
}

fn apply_view(slot: &mut Option<TrayIcon>, view: &MenuView) {
    let menu = match build_menu(view) {
        Ok(menu) => menu,
        Err(error) => return eprintln!("Could not build the menu: {error:#}"),
    };
    if let Some(icon) = slot {
        icon.set_menu(Some(Box::new(menu)));
        let _ = icon.set_visible(view.visible);
        return;
    }
    let built = load_icon().and_then(|image| {
        TrayIconBuilder::new()
            .with_menu(Box::new(menu))
            .with_tooltip(APP_NAME)
            .with_icon(image)
            .with_icon_as_template(cfg!(target_os = "macos"))
            .build()
            .context("Could not create the menu bar icon.")
    });
    match built {
        Ok(icon) => {
            let _ = icon.set_visible(view.visible);
            *slot = Some(icon);
        }
        Err(error) => eprintln!("{error:#}"),
    }
}

#[cfg(target_os = "linux")]
thread_local! {
    // GTK owns the tray on its own thread.
    static LINUX_TRAY: std::cell::RefCell<Option<TrayIcon>> = const { std::cell::RefCell::new(None) };
}

/// The tray lives on the GTK thread on Linux and on the main thread elsewhere.
#[derive(Default)]
struct Tray {
    #[cfg(not(target_os = "linux"))]
    icon: Option<TrayIcon>,
}

impl Tray {
    fn show(&mut self, view: MenuView) {
        #[cfg(target_os = "linux")]
        gtk::glib::MainContext::default()
            .invoke(move || LINUX_TRAY.with(|tray| apply_view(&mut tray.borrow_mut(), &view)));
        #[cfg(not(target_os = "linux"))]
        apply_view(&mut self.icon, &view);
    }
}

/// Shows a dialog and returns the chosen button. Other platforms take the first action.
fn ask(title: &str, message: &str, buttons: &[&str]) -> Option<usize> {
    #[cfg(target_os = "macos")]
    return macos::alert(title, message, buttons);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = buttons;
        eprintln!("{title}: {message}");
        Some(0)
    }
}

fn tell(title: &str, message: &str) {
    ask(title, message, &["OK"]);
}

fn now_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs())
}

struct Application {
    tray: Tray,
    proxy: EventLoopProxy<UserEvent>,
    settings: AppSettings,
    support_directory: Option<PathBuf>,
    setup_error: Option<String>,
    health: Health,
    update: UpdateState,
    next_health_check: Instant,
    next_update_check: Option<Instant>,
}

impl Application {
    fn new(proxy: EventLoopProxy<UserEvent>, setup_error: Option<String>) -> Self {
        let support_directory = AppPaths::live().ok().map(|paths| paths.support_directory);
        let settings = support_directory
            .as_ref()
            .map(|directory| AppSettings::load(&directory.join("app-settings.json")))
            .unwrap_or_default();
        let next_update_check = update::is_configured().then(|| {
            let since = now_seconds().saturating_sub(settings.last_update_check);
            let wait = UPDATE_INTERVAL.saturating_sub(Duration::from_secs(since));
            Instant::now() + wait.max(FIRST_UPDATE_CHECK)
        });
        let health = check_health(&setup_error);
        Self {
            tray: Tray::default(),
            proxy,
            settings,
            support_directory,
            setup_error,
            next_health_check: Instant::now() + refresh_interval(&health),
            health,
            update: UpdateState::Idle,
            next_update_check,
        }
    }

    fn render(&mut self) {
        self.tray.show(MenuView {
            health: self.health.clone(),
            update: self.update.clone(),
            visible: !self.settings.hide_menu_bar_icon,
        });
    }

    fn save_settings(&self) {
        if let Some(directory) = &self.support_directory {
            if let Err(error) = self.settings.save(&directory.join("app-settings.json")) {
                eprintln!("{error:#}");
            }
        }
    }

    fn refresh_health(&mut self) {
        self.health = check_health(&self.setup_error);
        self.next_health_check = Instant::now() + refresh_interval(&self.health);
    }

    fn handle_menu(&mut self, id: &str) {
        match id {
            item::STATUS => match self.health.clone() {
                Health::NeedsBrowserAccess(browser) => self.grant_access(browser),
                Health::Problem(detail) => self.show_problem(&detail),
                Health::Ready => {}
            },
            item::GRANT_ACCESS => {
                if let Health::NeedsBrowserAccess(browser) = self.health {
                    self.grant_access(browser);
                }
            }
            item::OPEN_RULES => {
                let result = AppPaths::live().and_then(|paths| {
                    ChromeLauncher::new(paths)
                        .open_extension_rules(&format!("{EXTENSION_ORIGIN}options.html"))
                });
                if let Err(error) = result {
                    tell("Couldn’t open the rules", &format!("{error:#}"));
                }
            }
            item::SET_UP_EXTENSION => self.set_up_extension(),
            item::UPDATE => match self.update.clone() {
                UpdateState::Idle => self.start_update_check(true),
                UpdateState::Available(release) => self.offer_update(release, true),
                UpdateState::Checking | UpdateState::Installing => {}
            },
            item::HIDE_ICON => self.hide_icon(),
            item::REPAIR => self.repair(),
            item::SHOW_EXTENSION_FOLDER => {
                let result = AppPaths::live().and_then(|paths| {
                    reveal(&prepare_bundled_extension(
                        &std::env::current_exe()?,
                        &paths,
                    )?)
                });
                if let Err(error) = result {
                    tell("Couldn’t show the extension folder", &format!("{error:#}"));
                }
            }
            item::PRIVACY_SETTINGS => {
                if let Err(error) = open_privacy_settings() {
                    tell("Couldn’t open Privacy & Security", &format!("{error:#}"));
                }
            }
            item::ABOUT => {
                #[cfg(target_os = "macos")]
                macos::show_about();
                #[cfg(not(target_os = "macos"))]
                tell(APP_NAME, &format!("Version {VERSION}"));
            }
            _ => {}
        }
    }

    fn grant_access(&mut self, browser: &str) {
        let message = format!(
            "{APP_NAME} reads {browser}’s list of profiles to route each link to the right one. \
             macOS needs your permission first.\n\n\
             1. Click Open Privacy & Security.\n\
             2. Under Files & Folders, expand {APP_NAME}.\n\
             3. Turn on {browser}.\n\n\
             The menu updates within a few seconds."
        );
        let title = format!("Allow access to {browser} data");
        if ask(&title, &message, &["Open Privacy & Security", "Cancel"]) == Some(0) {
            if let Err(error) = open_privacy_settings() {
                tell("Couldn’t open Privacy & Security", &format!("{error:#}"));
            }
            self.next_health_check = Instant::now() + PROBLEM_REFRESH;
        }
    }

    fn show_problem(&mut self, detail: &str) {
        let title = format!("{APP_NAME} needs attention");
        if ask(&title, detail, &["Repair Browser Connection", "OK"]) == Some(0) {
            self.repair();
        }
    }

    fn repair(&mut self) {
        self.setup_error = set_up_native_files()
            .err()
            .map(|error| format!("{error:#}"));
        self.refresh_health();
        match &self.setup_error {
            None => tell(
                "Browser connection repaired",
                "The extension can reach Profile Link Router again.",
            ),
            Some(error) => tell("Couldn’t repair the browser connection", error),
        }
    }

    fn set_up_extension(&mut self) {
        let message = format!(
            "Chrome opens its Extensions page and a folder window shows the extension.\n\n\
             In each Chrome profile you use:\n\
             1. Turn on Developer mode.\n\
             2. Click Load unpacked and choose the folder that opened.\n\
             3. Pin {APP_NAME} to the toolbar."
        );
        if ask(
            "Set up the Chrome extension",
            &message,
            &["Continue", "Cancel"],
        ) != Some(0)
        {
            return;
        }
        let result = set_up_native_files()
            .and_then(|()| open_extension_setup(&std::env::current_exe()?, &AppPaths::live()?));
        self.setup_error = result.as_ref().err().map(|error| format!("{error:#}"));
        self.refresh_health();
        if let Err(error) = result {
            tell("Couldn’t set up the extension", &format!("{error:#}"));
        }
    }

    fn hide_icon(&mut self) {
        let (title, again) = if cfg!(target_os = "macos") {
            (
                "Hide the menu bar icon?",
                "open Profile Link Router from your Applications folder",
            )
        } else {
            ("Hide the tray icon?", "start Profile Link Router again")
        };
        let message = format!(
            "{APP_NAME} keeps routing links while its icon is hidden. To show the icon again, {again}."
        );
        if ask(title, &message, &["Hide Icon", "Cancel"]) == Some(0) {
            self.settings.hide_menu_bar_icon = true;
            self.save_settings();
        }
    }

    fn show_icon(&mut self) {
        if self.settings.hide_menu_bar_icon {
            self.settings.hide_menu_bar_icon = false;
            self.save_settings();
        }
        self.refresh_health();
        self.render();
    }

    fn start_update_check(&mut self, manual: bool) {
        if !update::is_configured() {
            if manual {
                tell(
                    "Updates aren’t set up",
                    "This build has no update address. Download the newest version manually.",
                );
            }
            return;
        }
        self.update = UpdateState::Checking;
        self.render();
        let proxy = self.proxy.clone();
        std::thread::spawn(move || {
            let result = update::check(VERSION).map_err(|error| format!("{error:#}"));
            let _ = proxy.send_event(UserEvent::UpdateChecked { result, manual });
        });
    }

    fn finish_update_check(&mut self, result: Result<Option<Release>, String>, manual: bool) {
        self.settings.last_update_check = now_seconds();
        self.next_update_check = Some(Instant::now() + UPDATE_INTERVAL);
        self.update = UpdateState::Idle;
        match result {
            Ok(Some(release)) => {
                self.update = UpdateState::Available(release.clone());
                let quiet = [
                    &self.settings.skipped_version,
                    &self.settings.announced_version,
                ]
                .iter()
                .any(|version| version.as_deref() == Some(release.version.as_str()));
                self.render();
                if manual || !quiet {
                    self.settings.announced_version = Some(release.version.clone());
                    self.offer_update(release, manual);
                }
            }
            Ok(None) if manual => tell(
                "You’re up to date",
                &format!("{APP_NAME} {VERSION} is the newest version."),
            ),
            Err(error) if manual => tell("Couldn’t check for updates", &error),
            Ok(None) => {}
            Err(error) => eprintln!("Update check failed: {error}"),
        }
        self.save_settings();
        self.render();
    }

    fn offer_update(&mut self, release: Release, manual: bool) {
        let mut message = format!(
            "Version {} is available. You have {VERSION}.",
            release.version
        );
        if !release.notes.is_empty() {
            message.push_str("\n\n");
            message.push_str(&release.notes);
        }
        let buttons: &[&str] = if manual {
            &["Install and Relaunch", "Later"]
        } else {
            &["Install and Relaunch", "Later", "Skip This Version"]
        };
        let title = format!("A new version of {APP_NAME} is available");
        match ask(&title, &message, buttons) {
            Some(0) => self.start_install(release),
            Some(2) => {
                self.settings.skipped_version = Some(release.version);
                self.save_settings();
            }
            _ => {}
        }
    }

    fn start_install(&mut self, release: Release) {
        if !cfg!(target_os = "macos") {
            // Windows and Linux builds are portable; their archives replace the app by hand.
            if let Err(error) = open_in_browser(&release.url) {
                tell("Couldn’t open the download", &format!("{error:#}"));
            }
            return;
        }
        let Some(directory) = self
            .support_directory
            .as_ref()
            .map(|directory| directory.join("updates"))
        else {
            return tell(
                "Couldn’t install the update",
                "The app folder is unavailable.",
            );
        };
        self.update = UpdateState::Installing;
        self.render();
        let proxy = self.proxy.clone();
        std::thread::spawn(move || {
            let result =
                install_release(&release, &directory).map_err(|error| format!("{error:#}"));
            let _ = proxy.send_event(UserEvent::UpdateInstalled(result));
        });
    }

    fn run_due_tasks(&mut self) {
        let now = Instant::now();
        if now >= self.next_health_check {
            self.refresh_health();
            self.render();
        }
        if self.next_update_check.is_some_and(|due| now >= due) && self.update == UpdateState::Idle
        {
            self.next_update_check = Some(now + UPDATE_INTERVAL);
            self.start_update_check(false);
        }
    }

    fn next_deadline(&self) -> Instant {
        self.next_update_check
            .map_or(self.next_health_check, |due| {
                due.min(self.next_health_check)
            })
    }
}

impl ApplicationHandler<UserEvent> for Application {
    fn resumed(&mut self, _event_loop: &ActiveEventLoop) {}

    fn window_event(
        &mut self,
        _event_loop: &ActiveEventLoop,
        _window_id: winit::window::WindowId,
        _event: winit::event::WindowEvent,
    ) {
    }

    fn new_events(&mut self, _event_loop: &ActiveEventLoop, cause: StartCause) {
        match cause {
            StartCause::Init => self.render(),
            StartCause::ResumeTimeReached { .. } => self.run_due_tasks(),
            _ => {}
        }
    }

    fn user_event(&mut self, event_loop: &ActiveEventLoop, event: UserEvent) {
        match event {
            UserEvent::Menu(event) => {
                self.handle_menu(event.id.as_ref());
                self.render();
            }
            UserEvent::OpenUrls(urls) => route_external_urls(urls),
            UserEvent::OpenedByUser => self.show_icon(),
            UserEvent::UpdateChecked { result, manual } => self.finish_update_check(result, manual),
            UserEvent::UpdateInstalled(Ok(bundle)) => self.relaunch(event_loop, &bundle),
            UserEvent::UpdateInstalled(Err(error)) => {
                self.update = UpdateState::Idle;
                self.render();
                tell("Couldn’t install the update", &error);
            }
        }
    }

    fn about_to_wait(&mut self, event_loop: &ActiveEventLoop) {
        event_loop.set_control_flow(ControlFlow::WaitUntil(self.next_deadline()));
    }
}

impl Application {
    fn relaunch(&mut self, event_loop: &ActiveEventLoop, bundle: &Path) {
        #[cfg(target_os = "macos")]
        match update::relaunch_after_exit(bundle) {
            Ok(()) => event_loop.exit(),
            Err(error) => tell(
                "Update installed",
                &format!("{error:#} Open {APP_NAME} again to finish."),
            ),
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (event_loop, bundle);
    }
}

fn refresh_interval(health: &Health) -> Duration {
    if *health == Health::Ready {
        READY_REFRESH
    } else {
        PROBLEM_REFRESH
    }
}

fn check_health(setup_error: &Option<String>) -> Health {
    if let Some(error) = setup_error {
        return Health::Problem(error.clone());
    }
    match AppPaths::live().and_then(|paths| ProfileDiscovery::new(paths).profiles()) {
        Ok(_) => Health::Ready,
        Err(error) if is_access_denied(&error) => Health::NeedsBrowserAccess(CHROME_DISPLAY_NAME),
        Err(error) => Health::Problem(format!("{error:#}")),
    }
}

fn install_release(release: &Release, directory: &Path) -> Result<PathBuf> {
    let archive = update::download(release, directory)?;
    #[cfg(target_os = "macos")]
    {
        let executable = std::env::current_exe()?;
        let bundle = executable
            .ancestors()
            .nth(3)
            .filter(|path| path.extension().is_some_and(|extension| extension == "app"))
            .context("Updates install only into an app bundle.")?;
        update::install(&archive, bundle, &release.version)
    }
    #[cfg(not(target_os = "macos"))]
    Ok(archive)
}

fn main() -> Result<()> {
    let setup_error = set_up_native_files()
        .err()
        .map(|error| format!("{error:#}"));
    let event_loop = EventLoop::<UserEvent>::with_user_event().build()?;
    let proxy = event_loop.create_proxy();
    #[cfg(target_os = "macos")]
    macos::install(proxy.clone());
    let menu_proxy = proxy.clone();
    MenuEvent::set_event_handler(Some(move |event| {
        let _ = menu_proxy.send_event(UserEvent::Menu(event));
    }));

    #[cfg(target_os = "linux")]
    std::thread::spawn(|| {
        if gtk::init().is_ok() {
            gtk::main();
        }
    });

    let mut application = Application::new(proxy, setup_error);
    event_loop.run_app(&mut application)?;
    Ok(())
}

fn route_external_urls(urls: Vec<String>) {
    let paths = match AppPaths::live() {
        Ok(paths) => paths,
        Err(error) => {
            eprintln!("Could not prepare external URL routing: {error:#}");
            return;
        }
    };
    let router = RouteEngine::new(paths);
    for raw_url in urls {
        match url::Url::parse(&raw_url) {
            Ok(url) => match router.route_external(&url) {
                Ok(outcome) => eprintln!("External URL opened: {}", outcome.reason),
                Err(error) => eprintln!("Could not open an external URL: {error:#}"),
            },
            Err(error) => eprintln!("Ignored an invalid external URL: {error}"),
        }
    }
}

/// Registers the native helper and deploys the bundled extension files.
fn set_up_native_files() -> Result<()> {
    let executable = std::env::current_exe()?;
    let paths = AppPaths::live()?;
    install_native_host(&paths, &bundled_native_host_path(&executable)?)?;
    prepare_bundled_extension(&executable, &paths).map(|_| ())
}

fn reveal(folder: &Path) -> Result<()> {
    #[cfg(target_os = "macos")]
    let program = "/usr/bin/open";
    #[cfg(target_os = "windows")]
    let program = "explorer.exe";
    #[cfg(all(unix, not(target_os = "macos")))]
    let program = "xdg-open";
    std::process::Command::new(program)
        .arg(folder)
        .spawn()
        .context("Could not open the folder.")?;
    Ok(())
}

#[cfg_attr(target_os = "macos", allow(dead_code))]
fn open_in_browser(url: &str) -> Result<()> {
    #[cfg(target_os = "windows")]
    let mut command = {
        let mut command = std::process::Command::new("cmd");
        command.args(["/C", "start", ""]);
        command
    };
    #[cfg(target_os = "macos")]
    let mut command = std::process::Command::new("/usr/bin/open");
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut command = std::process::Command::new("xdg-open");
    command
        .arg(url)
        .spawn()
        .context("Could not open the browser.")?;
    Ok(())
}

fn load_icon() -> Result<Icon> {
    // macOS tints a monochrome template glyph to match other menu-bar icons.
    #[cfg(target_os = "macos")]
    let bytes = include_bytes!("../assets/menu-bar-template.png").as_slice();
    #[cfg(not(target_os = "macos"))]
    let bytes = include_bytes!("../../../extension/icons/icon-48.png").as_slice();
    let image = image::load_from_memory(bytes)?.into_rgba8();
    let (width, height) = image.dimensions();
    Icon::from_rgba(image.into_raw(), width, height).context("Could not load the tray icon.")
}
