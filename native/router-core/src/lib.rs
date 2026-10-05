mod config;
mod extension_install;
mod launcher;
mod matcher;
mod models;
mod paths;
mod privacy;
mod profiles;
mod protocol;
mod registration;
mod route_engine;

pub use config::ConfigStore;
pub use extension_install::{open_extension_setup, prepare_bundled_extension};
pub use launcher::ChromeLauncher;
pub use matcher::{find_matching_rule, is_supported_web_url, matches_rule};
pub use models::*;
pub use paths::AppPaths;
pub use privacy::open_privacy_settings;
pub use profiles::{
    browser_access_guidance, is_access_denied, ProfileDiscovery, CHROME_DISPLAY_NAME,
};
pub use protocol::{read_framed_message, write_framed_message, MAXIMUM_MESSAGE_SIZE};
pub use registration::{bundled_native_host_path, install_native_host};
pub use route_engine::RouteEngine;

pub const APP_NAME: &str = "Profile Link Router";
pub const NATIVE_HOST_NAME: &str = "com.weierz.profilelinkrouter";
// Registered by releases named Profile Traffic Control; removed on install.
pub const LEGACY_NATIVE_HOST_NAME: &str = "dev.profiletrafficcontrol.nativehost";
pub const EXTENSION_ID: &str = "mfkmhfnhilbgkpjjahamepgciodlagin";
pub const EXTENSION_ORIGIN: &str = "chrome-extension://mfkmhfnhilbgkpjjahamepgciodlagin/";
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
