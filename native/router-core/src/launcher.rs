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

    pub fn launch_normally(&self, url: &Url) -> Result<()> {
        if !is_browser_openable_url(url) {
            bail!("Only HTTP, HTTPS, and local file URLs can be opened.");
        }
        if !self.paths.chrome_executable_path.is_file() {
            bail!("Google Chrome was not found.");
        }
        Command::new(&self.paths.chrome_executable_path)
            .arg(url.as_str())
            .spawn()
            .context("Chrome could not open the link.")?;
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

fn is_browser_openable_url(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https" | "file")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normal_launch_accepts_web_and_local_file_urls_only() {
        for raw_url in [
            "https://example.com/page",
            "http://example.com/page",
            "file:///tmp/example.html",
            "file:///tmp/example.pdf",
        ] {
            assert!(is_browser_openable_url(&Url::parse(raw_url).unwrap()));
        }

        for raw_url in [
            "chrome://settings",
            "javascript:alert(1)",
            "data:text/plain,hello",
        ] {
            assert!(!is_browser_openable_url(&Url::parse(raw_url).unwrap()));
        }
    }
}
