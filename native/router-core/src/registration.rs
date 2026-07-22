use crate::{AppPaths, EXTENSION_ORIGIN, NATIVE_HOST_NAME};
use anyhow::{bail, Context, Result};
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
};

#[derive(Serialize)]
struct NativeHostManifest<'a> {
    name: &'a str,
    description: &'a str,
    path: &'a str,
    #[serde(rename = "type")]
    host_type: &'a str,
    allowed_origins: [&'a str; 1],
}

pub fn bundled_native_host_path(current_executable: &Path) -> Result<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        let contents = current_executable
            .parent()
            .and_then(Path::parent)
            .context("The menu-bar app is not inside a macOS app bundle.")?;
        return Ok(contents.join("Helpers/ProfileTrafficControlNativeHost"));
    }
    #[cfg(not(target_os = "macos"))]
    {
        let parent = current_executable
            .parent()
            .context("The application path has no parent directory.")?;
        let filename = if cfg!(windows) {
            "ProfileTrafficControlNativeHost.exe"
        } else {
            "ProfileTrafficControlNativeHost"
        };
        Ok(parent.join(filename))
    }
}

pub fn install_native_host(paths: &AppPaths, helper_path: &Path) -> Result<()> {
    if !helper_path.is_file() {
        bail!("The bundled native helper is missing.");
    }
    let absolute = helper_path
        .canonicalize()
        .context("Could not resolve the native helper path.")?;
    let path_string = absolute.to_string_lossy();
    let manifest = NativeHostManifest {
        name: NATIVE_HOST_NAME,
        description: "Routes Chrome links through Profile Traffic Control",
        path: &path_string,
        host_type: "stdio",
        allowed_origins: [EXTENSION_ORIGIN],
    };
    if let Some(parent) = paths.native_host_manifest_path.parent() {
        fs::create_dir_all(parent).context("Could not create the native host directory.")?;
    }
    fs::write(
        &paths.native_host_manifest_path,
        serde_json::to_vec_pretty(&manifest)?,
    )
    .context("Could not install the Chrome native host manifest.")?;

    #[cfg(windows)]
    install_windows_registry(&paths.native_host_manifest_path)?;

    Ok(())
}

#[cfg(windows)]
fn install_windows_registry(manifest_path: &Path) -> Result<()> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let key_path = format!(
        r"Software\Google\Chrome\NativeMessagingHosts\{}",
        NATIVE_HOST_NAME
    );
    let (key, _) = hkcu.create_subkey(key_path)?;
    key.set_value("", &manifest_path.to_string_lossy().to_string())?;
    Ok(())
}

#[cfg(all(test, not(windows)))]
mod tests {
    use super::*;

    #[test]
    fn writes_a_manifest_for_the_exact_helper() {
        let directory = tempfile::tempdir().unwrap();
        let helper = directory.path().join("ProfileTrafficControlNativeHost");
        fs::write(&helper, b"helper").unwrap();
        let paths = AppPaths {
            support_directory: directory.path().join("support"),
            config_path: directory.path().join("support/config.json"),
            chrome_user_data_directory: directory.path().join("chrome"),
            chrome_local_state_path: directory.path().join("chrome/Local State"),
            native_host_manifest_path: directory.path().join("native/manifest.json"),
            chrome_executable_path: directory.path().join("chrome-bin"),
        };
        install_native_host(&paths, &helper).unwrap();
        let manifest: serde_json::Value =
            serde_json::from_slice(&fs::read(&paths.native_host_manifest_path).unwrap()).unwrap();
        assert_eq!(manifest["name"], NATIVE_HOST_NAME);
        assert_eq!(manifest["allowed_origins"][0], EXTENSION_ORIGIN);
        assert_eq!(
            manifest["path"],
            helper.canonicalize().unwrap().to_string_lossy().as_ref()
        );
    }
}
