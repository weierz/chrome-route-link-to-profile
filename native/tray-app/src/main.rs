use anyhow::{Context, Result};
use profile_traffic_control_core::{
    bundled_native_host_path, install_native_host, AppPaths, ChromeLauncher, EXTENSION_ORIGIN,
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
const REINSTALL_ID: &str = "reinstall-helper";
const QUIT_ID: &str = "quit";

#[derive(Debug)]
enum UserEvent {
    Menu(MenuEvent),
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
        let open_rules = MenuItem::with_id(OPEN_RULES_ID, "Open Extension Rules", true, None);
        let reinstall = MenuItem::with_id(REINSTALL_ID, "Reinstall Chrome Helper", true, None);
        let separator = PredefinedMenuItem::separator();
        let quit = MenuItem::with_id(QUIT_ID, "Quit", true, None);
        menu.append_items(&[&status, &open_rules, &reinstall, &separator, &quit])?;

        Ok(TrayIconBuilder::new()
            .with_menu(Box::new(menu))
            .with_tooltip("Profile Traffic Control")
            .with_icon(load_icon()?)
            .build()?)
    }

    fn handle_menu(event_loop: &ActiveEventLoop, event: MenuEvent) {
        if event.id == MenuId::new(OPEN_RULES_ID) {
            if let Ok(paths) = AppPaths::live() {
                let _ = ChromeLauncher::new(paths)
                    .open_extension_rules(&format!("{EXTENSION_ORIGIN}options.html"));
            }
        } else if event.id == MenuId::new(REINSTALL_ID) {
            let _ = register_bundled_helper();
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
            self.tray_icon = Self::build_tray(&self.install_status).ok();
        }
    }

    fn user_event(&mut self, event_loop: &ActiveEventLoop, event: UserEvent) {
        match event {
            UserEvent::Menu(event) => Self::handle_menu(event_loop, event),
        }
    }
}

fn main() -> Result<()> {
    let install_status = match register_bundled_helper() {
        Ok(()) => "Chrome helper installed".to_string(),
        Err(error) => format!("Helper setup failed: {error}"),
    };
    let event_loop = EventLoop::<UserEvent>::with_user_event().build()?;
    event_loop.set_control_flow(ControlFlow::Wait);
    let proxy = event_loop.create_proxy();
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

fn register_bundled_helper() -> Result<()> {
    let executable = std::env::current_exe()?;
    let helper = bundled_native_host_path(&executable)?;
    install_native_host(&AppPaths::live()?, &helper)
}

fn load_icon() -> Result<Icon> {
    let image = image::load_from_memory(include_bytes!("../../../extension/icons/icon-48.png"))?
        .into_rgba8();
    let (width, height) = image.dimensions();
    Icon::from_rgba(image.into_raw(), width, height).context("Could not load the tray icon.")
}
