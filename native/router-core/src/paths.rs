use crate::APP_NAME;
use anyhow::{anyhow, Result};
use std::path::PathBuf;

#[derive(Clone, Debug)]
pub struct AppPaths {
    pub support_directory: PathBuf,
    pub config_path: PathBuf,
    pub chrome_user_data_directory: PathBuf,
    pub chrome_local_state_path: PathBuf,
    pub native_host_manifest_path: PathBuf,
    pub chrome_executable_path: PathBuf,
}

impl AppPaths {
    pub fn live() -> Result<Self> {
        let home =
            dirs::home_dir().ok_or_else(|| anyhow!("Could not locate the user home directory."))?;

        #[cfg(target_os = "macos")]
        let (
            support_directory,
            chrome_user_data_directory,
            native_host_manifest_path,
            chrome_executable_path,
        ) = {
            let application_support = home.join("Library/Application Support");
            let chrome = application_support.join("Google/Chrome");
            (
                application_support.join(APP_NAME),
                chrome.clone(),
                chrome.join("NativeMessagingHosts/dev.profiletrafficcontrol.nativehost.json"),
                PathBuf::from("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
            )
        };

        #[cfg(target_os = "windows")]
        let (
            support_directory,
            chrome_user_data_directory,
            native_host_manifest_path,
            chrome_executable_path,
        ) = {
            let local_data = dirs::data_local_dir()
                .ok_or_else(|| anyhow!("Could not locate local application data."))?;
            let support = local_data.join(APP_NAME);
            let chrome = local_data.join("Google/Chrome/User Data");
            let executable = chrome_windows_executable(&local_data)?;
            (
                support.clone(),
                chrome,
                support.join("native-host-manifest.json"),
                executable,
            )
        };

        #[cfg(all(unix, not(target_os = "macos")))]
        let (
            support_directory,
            chrome_user_data_directory,
            native_host_manifest_path,
            chrome_executable_path,
        ) = {
            let config = dirs::config_dir()
                .ok_or_else(|| anyhow!("Could not locate the configuration directory."))?;
            let data = dirs::data_local_dir().unwrap_or_else(|| home.join(".local/share"));
            (
                data.join("profile-traffic-control"),
                config.join("google-chrome"),
                config.join(
                    "google-chrome/NativeMessagingHosts/dev.profiletrafficcontrol.nativehost.json",
                ),
                chrome_linux_executable()?,
            )
        };

        Ok(Self {
            config_path: support_directory.join("config.json"),
            chrome_local_state_path: chrome_user_data_directory.join("Local State"),
            support_directory,
            chrome_user_data_directory,
            native_host_manifest_path,
            chrome_executable_path,
        })
    }
}

#[cfg(target_os = "windows")]
fn chrome_windows_executable(local_data: &std::path::Path) -> Result<PathBuf> {
    let mut candidates = vec![local_data.join("Google/Chrome/Application/chrome.exe")];
    for variable in ["PROGRAMFILES", "PROGRAMFILES(X86)"] {
        if let Some(value) = std::env::var_os(variable) {
            candidates.push(PathBuf::from(value).join("Google/Chrome/Application/chrome.exe"));
        }
    }
    candidates
        .into_iter()
        .find(|path| path.is_file())
        .ok_or_else(|| anyhow!("Google Chrome was not found."))
}

#[cfg(all(unix, not(target_os = "macos")))]
fn chrome_linux_executable() -> Result<PathBuf> {
    [
        "/usr/bin/google-chrome-stable",
        "/usr/bin/google-chrome",
        "/usr/bin/chromium",
        "/snap/bin/chromium",
    ]
    .into_iter()
    .map(PathBuf::from)
    .find(|path| path.is_file())
    .ok_or_else(|| anyhow!("Google Chrome was not found."))
}
