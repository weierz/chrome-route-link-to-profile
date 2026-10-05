use anyhow::Result;

/// Opens the system pane where the user grants this app access to browser data.
#[cfg(target_os = "macos")]
pub fn open_privacy_settings() -> Result<()> {
    use anyhow::Context;
    use std::process::{Command, Stdio};
    Command::new("/usr/bin/open")
        .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .context("Could not open Privacy & Security settings.")?;
    Ok(())
}

#[cfg(not(target_os = "macos"))]
pub fn open_privacy_settings() -> Result<()> {
    anyhow::bail!("This system has no browser-data privacy setting to open.")
}
