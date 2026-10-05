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
        // Windows locates everything through its known folders instead.
        #[cfg_attr(windows, allow(unused_variables))]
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
                application_support.join(crate::APP_NAME),
                chrome.clone(),
                chrome.join(format!(
                    "NativeMessagingHosts/{}.json",
                    crate::NATIVE_HOST_NAME
                )),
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
            let support = local_data.join(crate::APP_NAME);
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
                data.join("profile-link-router"),
                config.join("google-chrome"),
                config.join(format!(
                    "google-chrome/NativeMessagingHosts/{}.json",
                    crate::NATIVE_HOST_NAME
                )),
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

impl AppPaths {
    // Where the app kept its configuration when it was named Profile Traffic Control.
    pub fn legacy_config_path(&self) -> PathBuf {
        #[cfg(all(unix, not(target_os = "macos")))]
        let directory = "profile-traffic-control";
        #[cfg(not(all(unix, not(target_os = "macos"))))]
        let directory = "Profile Traffic Control";
        self.support_directory
            .with_file_name(directory)
            .join("config.json")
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
