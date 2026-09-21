use anyhow::{Context, Result};
use profile_traffic_control_core::{
    bundled_native_host_path, install_native_host, open_extension_setup, prepare_bundled_extension,
    AppPaths, ChromeLauncher, RouteEngine, EXTENSION_ORIGIN,
};
use tray_icon::{
    menu::{Menu, MenuEvent, MenuId, MenuItem, PredefinedMenuItem},
    Icon, TrayIcon, TrayIconBuilder,
};
use winit::{
    application::ApplicationHandler,
    event::StartCause,
    event_loop::{ActiveEventLoop, ControlFlow, EventLoop},
};

const OPEN_RULES_ID: &str = "open-rules";
const SETUP_EXTENSION_ID: &str = "setup-extension";
const REPAIR_ID: &str = "repair-connection";
const QUIT_ID: &str = "quit";

thread_local! {
    // GTK owns its menu on a dedicated thread; other platforms use the app thread.
    static TRAY_STATUS: std::cell::RefCell<Option<MenuItem>> = const { std::cell::RefCell::new(None) };
}

fn update_tray_status(message: String) {
    let update = move || {
        TRAY_STATUS.with(|status| {
            if let Some(item) = status.borrow().as_ref() {
                item.set_text(message);
            }
        })
    };
    #[cfg(target_os = "linux")]
    gtk::glib::MainContext::default().invoke(update);
    #[cfg(not(target_os = "linux"))]
    update();
}

#[derive(Debug)]
enum UserEvent {
    Menu(MenuEvent),
    OpenUrls(Vec<String>),
}

struct Application {
    tray_icon: Option<TrayIcon>,
    install_status: String,
}

impl Application {
    fn new(install_status: String) -> Self {
        Self {
            tray_icon: None,
            install_status,
        }
    }

    fn build_tray(install_status: &str) -> Result<TrayIcon> {
        let menu = Menu::new();
        let status = MenuItem::new(install_status, false, None);
        let setup = MenuItem::with_id(SETUP_EXTENSION_ID, "Set Up Chrome Extension…", true, None);
        let open_rules = MenuItem::with_id(OPEN_RULES_ID, "Open Extension Rules", true, None);
        let repair = MenuItem::with_id(REPAIR_ID, "Repair Chrome Connection", true, None);
        let separator = PredefinedMenuItem::separator();
        let quit = MenuItem::with_id(QUIT_ID, "Quit", true, None);
        menu.append_items(&[&status, &setup, &open_rules, &repair, &separator, &quit])?;
        TRAY_STATUS.with(|item| *item.borrow_mut() = Some(status));

        Ok(TrayIconBuilder::new()
            .with_menu(Box::new(menu))
            .with_tooltip("Profile Traffic Control")
            .with_icon(load_icon()?)
            .with_title("PTC")
            .build()?)
    }

    fn show_status(&mut self, message: String) {
        self.install_status = message.clone();
        update_tray_status(message);
    }

    fn handle_menu(&mut self, event_loop: &ActiveEventLoop, event: MenuEvent) {
        if event.id == MenuId::new(SETUP_EXTENSION_ID) {
            self.show_status("Preparing Chrome extension…".to_string());
            let message = match set_up_chrome_extension() {
                Ok(()) => "Extension files ready — load or reload in Chrome".to_string(),
                Err(error) => format!("Chrome extension setup failed: {error}"),
            };
            self.show_status(message);
        } else if event.id == MenuId::new(OPEN_RULES_ID) {
            let result = AppPaths::live().and_then(|paths| {
                ChromeLauncher::new(paths)
                    .open_extension_rules(&format!("{EXTENSION_ORIGIN}options.html"))
            });
            if let Err(error) = result {
                self.show_status(format!("Could not open extension rules: {error}"));
            }
        } else if event.id == MenuId::new(REPAIR_ID) {
            self.show_status("Repairing Chrome connection…".to_string());
            let message = match register_bundled_helper() {
                Ok(()) => "Chrome connection repaired — extension required".to_string(),
                Err(error) => format!("Chrome connection repair failed: {error}"),
            };
            self.show_status(message);
        } else if event.id == MenuId::new(QUIT_ID) {
            event_loop.exit();
        }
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
        if cause != StartCause::Init {
            return;
        }
        #[cfg(not(target_os = "linux"))]
        {
            match Self::build_tray(&self.install_status) {
                Ok(tray_icon) => self.tray_icon = Some(tray_icon),
                Err(error) => eprintln!("Could not create the menu-bar icon: {error:#}"),
            }
        }
    }

    fn user_event(&mut self, event_loop: &ActiveEventLoop, event: UserEvent) {
        match event {
            UserEvent::Menu(event) => self.handle_menu(event_loop, event),
            UserEvent::OpenUrls(urls) => route_external_urls(urls),
        }
    }
}

fn main() -> Result<()> {
    let setup = register_bundled_helper().and_then(|()| {
        prepare_bundled_extension(&std::env::current_exe()?, &AppPaths::live()?).map(|_| ())
    });
    let install_status = match setup {
        Ok(()) => "Chrome connection ready".to_string(),
        Err(error) => format!("Chrome setup failed: {error}"),
    };
    let event_loop = EventLoop::<UserEvent>::with_user_event().build()?;
    event_loop.set_control_flow(ControlFlow::Wait);
    let proxy = event_loop.create_proxy();
    #[cfg(target_os = "macos")]
    macos_url_handler::install(proxy.clone());
    MenuEvent::set_event_handler(Some(move |event| {
        let _ = proxy.send_event(UserEvent::Menu(event));
    }));

    #[cfg(target_os = "linux")]
    {
        let linux_status = install_status.clone();
        std::thread::spawn(move || {
            if gtk::init().is_ok() {
                let _tray_icon = Application::build_tray(&linux_status).ok();
                gtk::main();
            }
        });
    }

    let mut application = Application::new(install_status);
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

fn register_bundled_helper() -> Result<()> {
    let executable = std::env::current_exe()?;
    let helper = bundled_native_host_path(&executable)?;
    install_native_host(&AppPaths::live()?, &helper)
}

fn set_up_chrome_extension() -> Result<()> {
    register_bundled_helper()?;
    open_extension_setup(&std::env::current_exe()?, &AppPaths::live()?)
}

fn load_icon() -> Result<Icon> {
    let image = image::load_from_memory(include_bytes!("../../../extension/icons/icon-48.png"))?
        .into_rgba8();
    let (width, height) = image.dimensions();
    Icon::from_rgba(image.into_raw(), width, height).context("Could not load the tray icon.")
}

#[cfg(target_os = "macos")]
mod macos_url_handler {
    use super::UserEvent;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, ClassBuilder, Sel};
    use objc2::{class, msg_send_id, sel};
    use objc2_foundation::{MainThreadMarker, NSArray, NSURL};
    use std::sync::OnceLock;
    use winit::event_loop::EventLoopProxy;

    static EVENT_PROXY: OnceLock<EventLoopProxy<UserEvent>> = OnceLock::new();

    unsafe extern "C" fn application_open_urls(
        _delegate: *mut AnyObject,
        _selector: Sel,
        _application: *mut AnyObject,
        urls: *mut NSArray<NSURL>,
    ) {
        let Some(urls) = (unsafe { urls.as_ref() }) else {
            return;
        };
        let urls = urls
            .iter()
            .filter_map(|url| unsafe { url.absoluteString() })
            .map(|value| value.to_string())
            .collect::<Vec<_>>();
        if !urls.is_empty() {
            if let Some(proxy) = EVENT_PROXY.get() {
                eprintln!("macOS requested {} external URL(s)", urls.len());
                let _ = proxy.send_event(UserEvent::OpenUrls(urls));
            }
        }
    }

    pub fn install(proxy: EventLoopProxy<UserEvent>) {
        MainThreadMarker::new().expect("the event loop must run on the main thread");
        EVENT_PROXY
            .set(proxy)
            .expect("the macOS URL handler must only be installed once");

        let application: Retained<AnyObject> =
            unsafe { msg_send_id![class!(NSApplication), sharedApplication] };
        let delegate: Retained<AnyObject> = unsafe { msg_send_id![&*application, delegate] };
        let superclass = delegate.class();
        let mut builder = ClassBuilder::new("ProfileTrafficControlApplicationDelegate", superclass)
            .expect("the macOS URL handler class must only be registered once");
        unsafe {
            builder.add_method(
                sel!(application:openURLs:),
                application_open_urls
                    as unsafe extern "C" fn(
                        *mut AnyObject,
                        Sel,
                        *mut AnyObject,
                        *mut NSArray<NSURL>,
                    ),
            );
            AnyObject::set_class(&delegate, builder.register());
        }
    }
}
