use crate::{profiles::is_safe_directory_name, AppPaths};
use anyhow::{bail, Context, Result};
use std::process::Command;
use url::Url;

#[derive(Clone, Debug)]
pub struct ChromeLauncher {
    paths: AppPaths,
}

impl ChromeLauncher {
    pub fn new(paths: AppPaths) -> Self {
        Self { paths }
    }

    pub fn launch(&self, url: &Url, profile_directory: &str) -> Result<()> {
        if !matches!(url.scheme(), "http" | "https") {
            bail!("Only HTTP and HTTPS links can be routed.");
        }
        if !is_safe_directory_name(profile_directory) {
            bail!("The destination Chrome profile is invalid.");
        }
        if !self.paths.chrome_executable_path.is_file() {
            bail!("Google Chrome was not found.");
        }
        Command::new(&self.paths.chrome_executable_path)
            .arg(format!("--profile-directory={profile_directory}"))
            .arg(url.as_str())
            .spawn()
            .context("Chrome could not open the routed link.")?;
        Ok(())
    }

    pub fn open_extension_rules(&self, extension_url: &str) -> Result<()> {
        Command::new(&self.paths.chrome_executable_path)
            .arg(extension_url)
            .spawn()
            .context("Chrome could not open the extension rules.")?;
        Ok(())
    }
}
