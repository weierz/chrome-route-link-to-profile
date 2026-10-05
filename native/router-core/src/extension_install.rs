use crate::AppPaths;
use anyhow::{bail, Context, Result};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

// Only these app-owned files are deployed. The extension ID stays stable through
// the public key in manifest.json; Chrome still requires Load unpacked / Reload.
const EXTENSION_FILES: &[&str] = &[
    "background.js",
    "content.js",
    "options.js",
    "route.js",
    "options.html",
    "options.css",
    "route.html",
    "route.css",
    "icons/icon-16.png",
    "icons/icon-32.png",
    "icons/icon-48.png",
    "icons/icon-128.png",
    "manifest.json", // Publish the manifest after its referenced files.
];

fn bundled_extension_path(current_executable: &Path) -> Result<PathBuf> {
    let parent = current_executable
        .parent()
        .context("The application path has no parent directory.")?;
    #[cfg(target_os = "macos")]
    let parent = parent
        .parent()
        .context("The app is not inside a macOS bundle.")?
        .join("Resources");
    Ok(parent.join("extension"))
}

pub fn prepare_bundled_extension(current_executable: &Path, paths: &AppPaths) -> Result<PathBuf> {
    deploy_extension(
        &bundled_extension_path(current_executable)?,
        &paths.support_directory.join("extension"),
    )
}

fn deploy_extension(source: &Path, destination: &Path) -> Result<PathBuf> {
    // Read and validate the complete package before touching the installed copy.
    let contents: Vec<_> = EXTENSION_FILES
        .iter()
        .map(|relative| {
            fs::read(source.join(relative))
                .with_context(|| format!("The bundled Chrome extension is incomplete: {relative}."))
                .map(|bytes| (*relative, bytes))
        })
        .collect::<Result<_>>()?;
    let manifest: serde_json::Value = serde_json::from_slice(&contents.last().unwrap().1)
        .context("The bundled Chrome extension manifest is invalid.")?;
    if manifest["manifest_version"] != 3 || manifest["key"].as_str().is_none_or(str::is_empty) {
        bail!("The bundled Chrome extension manifest is missing its identity.");
    }
    if source == destination {
        bail!("The bundled and installed extension folders must be different.");
    }
    for (relative, bytes) in contents {
        let target = destination.join(relative);
        if fs::read(&target).is_ok_and(|installed| installed == bytes) {
            continue;
        }
        let parent = target
            .parent()
            .context("The extension file path is invalid.")?;
        fs::create_dir_all(parent).context("Could not create the Chrome extension folder.")?;
        let mut temporary = tempfile::NamedTempFile::new_in(parent)?;
        temporary.write_all(&bytes)?;
        temporary.as_file().sync_all()?;
        // Replace individual owned files; never remove the loaded directory.
        temporary
            .persist(&target)
            .map_err(|error| error.error)
            .with_context(|| format!("Could not update the Chrome extension file: {relative}."))?;
    }
    for stale in ["popup.html", "popup.css", "popup.js"] {
        match fs::remove_file(destination.join(stale)) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                return Err(error).context("Could not remove an obsolete extension popup.")
            }
        }
    }
    Ok(destination.to_path_buf())
}

pub fn open_extension_setup(current_executable: &Path, paths: &AppPaths) -> Result<()> {
    let directory = prepare_bundled_extension(current_executable, paths)?;
    #[cfg(target_os = "macos")]
    let mut reveal = Command::new("/usr/bin/open");
    #[cfg(target_os = "windows")]
    let mut reveal = Command::new("explorer.exe");
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut reveal = Command::new("xdg-open");
    reveal
        .arg(&directory)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .context("Could not show the Chrome extension folder.")?;
    Command::new(&paths.chrome_executable_path)
        .arg("chrome://extensions/")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .context("Could not open Chrome's extension settings.")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_package(source: &Path, value: &str) {
        for relative in EXTENSION_FILES {
            let file = source.join(relative);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(
                file,
                if *relative == "manifest.json" {
                    r#"{"manifest_version":3,"key":"stable-public-key"}"#
                } else {
                    value
                },
            )
            .unwrap();
        }
    }

    #[test]
    fn deploys_and_updates_owned_files_without_removing_the_directory_or_user_files() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("bundle");
        let destination = root.path().join("installed");
        write_package(&source, "old");
        deploy_extension(&source, &destination).unwrap();
        fs::write(destination.join("local-note.txt"), "keep").unwrap();
        fs::write(destination.join("popup.html"), "obsolete").unwrap();
        write_package(&source, "new");
        deploy_extension(&source, &destination).unwrap();
        assert_eq!(
            fs::read_to_string(destination.join("background.js")).unwrap(),
            "new"
        );
        assert_eq!(
            fs::read_to_string(destination.join("local-note.txt")).unwrap(),
            "keep"
        );
        for file in ["popup.html", "popup.css", "popup.js"] {
            assert!(!destination.join(file).exists());
        }
        assert!(destination.join("manifest.json").is_file());
    }

    #[test]
    fn incomplete_bundle_leaves_the_installed_copy_intact() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("bundle");
        let destination = root.path().join("installed");
        write_package(&source, "old");
        deploy_extension(&source, &destination).unwrap();
        write_package(&source, "new");
        fs::remove_file(source.join("route.js")).unwrap();
        assert!(deploy_extension(&source, &destination).is_err());
        assert_eq!(
            fs::read_to_string(destination.join("background.js")).unwrap(),
            "old"
        );
    }

    #[test]
    fn invalid_manifest_leaves_the_installed_copy_intact() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("bundle");
        let destination = root.path().join("installed");
        write_package(&source, "old");
        deploy_extension(&source, &destination).unwrap();
        write_package(&source, "new");
        fs::write(source.join("manifest.json"), r#"{"manifest_version":3}"#).unwrap();
        assert!(deploy_extension(&source, &destination).is_err());
        assert_eq!(
            fs::read_to_string(destination.join("background.js")).unwrap(),
            "old"
        );
    }
}
