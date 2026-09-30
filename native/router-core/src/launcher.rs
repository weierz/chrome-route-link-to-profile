use crate::{is_supported_web_url, profiles::is_safe_directory_name, AppPaths};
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
        if !is_supported_web_url(url) {
            bail!("Only HTTP and HTTPS links can be routed.");
        }
        if !is_safe_directory_name(profile_directory) {
            bail!("The destination Chrome profile is invalid.");
        }
        self.spawn_chrome(
            &[
                &format!("--profile-directory={profile_directory}"),
                url.as_str(),
            ],
            "Chrome could not open the routed link.",
        )
    }

    pub fn launch_normally(&self, url: &Url) -> Result<()> {
        if !is_browser_openable_url(url) {
            bail!("Only HTTP, HTTPS, and local file URLs can be opened.");
        }
        self.spawn_chrome(&[url.as_str()], "Chrome could not open the link.")
    }

    fn spawn_chrome(&self, arguments: &[&str], failure: &'static str) -> Result<()> {
        if !self.paths.chrome_executable_path.is_file() {
            bail!("Google Chrome was not found.");
        }
        Command::new(&self.paths.chrome_executable_path)
            .args(arguments)
            .spawn()
            .context(failure)?;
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
