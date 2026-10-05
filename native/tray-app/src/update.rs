//! Signed updates from a static manifest.
//!
//! The manifest only says where a release lives. Every archive must carry an Ed25519
//! signature from the release key whose public half is compiled into the app, so a
//! changed manifest or download host cannot deliver code the publisher did not sign.

use anyhow::{bail, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use ed25519_dalek::{Signature, VerifyingKey};
use serde::Deserialize;
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    process::Command,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateConfig {
    manifest_url: String,
    public_key: String,
}

fn config() -> UpdateConfig {
    serde_json::from_str(include_str!("../../../resources/update.json"))
        .expect("resources/update.json must be valid")
}

pub fn is_configured() -> bool {
    !config().manifest_url.is_empty()
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Release {
    pub version: String,
    pub notes: String,
    pub url: String,
    pub signature: String,
}

#[derive(Deserialize)]
struct Manifest {
    version: String,
    #[serde(default)]
    notes: String,
    platforms: BTreeMap<String, Asset>,
}

#[derive(Deserialize)]
struct Asset {
    url: String,
    signature: String,
}

/// The manifest key for this build, such as `macos-aarch64`.
pub fn platform_key() -> String {
    format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH)
}

/// True when `candidate` is a strictly newer dotted numeric version than `current`.
pub fn is_newer(candidate: &str, current: &str) -> bool {
    let parse = |value: &str| -> Vec<u64> {
        value
            .split('.')
            .map(|part| part.parse().unwrap_or(0))
            .collect()
    };
    let (candidate, current) = (parse(candidate), parse(current));
    for index in 0..candidate.len().max(current.len()) {
        let left = candidate.get(index).copied().unwrap_or(0);
        let right = current.get(index).copied().unwrap_or(0);
        if left != right {
            return left > right;
        }
    }
    false
}

pub fn parse_release(manifest: &[u8], current: &str, platform: &str) -> Result<Option<Release>> {
    let manifest: Manifest =
        serde_json::from_slice(manifest).context("The update manifest is malformed.")?;
    if !is_newer(&manifest.version, current) {
        return Ok(None);
    }
    let Some(asset) = manifest.platforms.get(platform) else {
        return Ok(None);
    };
    ensure!(
        asset.url.starts_with("https://"),
        "Updates must be downloaded over HTTPS."
    );
    Ok(Some(Release {
        version: manifest.version,
        notes: manifest.notes,
        url: asset.url.clone(),
        signature: asset.signature.clone(),
    }))
}

pub fn verify(archive: &[u8], signature: &str, public_key: &str) -> Result<()> {
    let key: [u8; 32] = STANDARD
        .decode(public_key)
        .ok()
        .and_then(|bytes| bytes.try_into().ok())
        .context("The update public key is invalid.")?;
    let signature: [u8; 64] = STANDARD
        .decode(signature)
        .ok()
        .and_then(|bytes| bytes.try_into().ok())
        .context("The update signature is malformed.")?;
    VerifyingKey::from_bytes(&key)
        .context("The update public key is invalid.")?
        .verify_strict(archive, &Signature::from_bytes(&signature))
        .context("The update signature does not match. The download was not installed.")
}

/// Looks for a release newer than `current`.
pub fn check(current: &str) -> Result<Option<Release>> {
    let config = config();
    if config.manifest_url.is_empty() {
        bail!("Updates aren’t set up for this build.");
    }
    parse_release(
        &fetch(&config.manifest_url, None)?,
        current,
        &platform_key(),
    )
}

/// Downloads a release into `directory` and returns the archive once its signature is valid.
pub fn download(release: &Release, directory: &Path) -> Result<PathBuf> {
    fs::create_dir_all(directory).context("Could not prepare the update folder.")?;
    let archive = directory.join(format!("{}.zip", release.version));
    fetch(&release.url, Some(&archive))?;
    let bytes = fs::read(&archive).context("Could not read the downloaded update.")?;
    if let Err(error) = verify(&bytes, &release.signature, &config().public_key) {
        let _ = fs::remove_file(&archive);
        return Err(error);
    }
    Ok(archive)
}

// curl ships with macOS, Windows 10+, and common Linux distributions, and uses the
// system's trust store and proxy settings.
fn fetch(url: &str, destination: Option<&Path>) -> Result<Vec<u8>> {
    ensure!(
        url.starts_with("https://"),
        "Updates must be downloaded over HTTPS."
    );
    let mut command = Command::new("curl");
    command.args([
        "--fail",
        "--silent",
        "--show-error",
        "--location",
        "--proto",
        "=https",
        "--max-time",
        "300",
    ]);
    if let Some(destination) = destination {
        command.arg("--output").arg(destination);
    }
    let output = command
        .arg(url)
        .output()
        .context("Could not start the update download.")?;
    if !output.status.success() {
        bail!(
            "Could not reach the update server: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        );
    }
    Ok(output.stdout)
}

/// Replaces the running app bundle with the signed release and returns its path.
#[cfg(target_os = "macos")]
pub fn install(archive: &Path, bundle: &Path, expected_version: &str) -> Result<PathBuf> {
    let work = archive.with_extension("extracted");
    let _ = fs::remove_dir_all(&work);
    run(
        Command::new("/usr/bin/ditto")
            .args(["-x", "-k"])
            .arg(archive)
            .arg(&work),
        "Could not unpack the update.",
    )?;
    let name = bundle.file_name().context("The app location is invalid.")?;
    let fresh = work.join(name);
    run(
        Command::new("/usr/bin/codesign")
            .args(["--verify", "--deep", "--strict"])
            .arg(&fresh),
        "The update's code signature is invalid.",
    )?;
    let plist = fresh.join("Contents/Info.plist");
    ensure!(
        plist_value(&plist, "CFBundleIdentifier")?
            == plist_value(&bundle.join("Contents/Info.plist"), "CFBundleIdentifier")?,
        "The update is for a different app."
    );
    ensure!(
        plist_value(&plist, "CFBundleShortVersionString")? == expected_version,
        "The update's version does not match its announcement."
    );
    let previous = work.join("previous.app");
    fs::rename(bundle, &previous).with_context(|| {
        format!(
            "Could not replace {}. Move the app to a folder you can write to, then try again.",
            bundle.display()
        )
    })?;
    if let Err(error) = fs::rename(&fresh, bundle) {
        let _ = fs::rename(&previous, bundle);
        return Err(error).context("Could not install the update.");
    }
    let _ = fs::remove_file(archive);
    Ok(bundle.to_path_buf())
}

#[cfg(target_os = "macos")]
fn plist_value(plist: &Path, key: &str) -> Result<String> {
    let output = Command::new("/usr/bin/plutil")
        .args(["-extract", key, "raw", "-o", "-"])
        .arg(plist)
        .output()
        .context("Could not read the app's Info.plist.")?;
    ensure!(
        output.status.success(),
        "The app's Info.plist is missing {key}."
    );
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned())
}

#[cfg(target_os = "macos")]
fn run(command: &mut Command, failure: &'static str) -> Result<()> {
    let status = command.status().context(failure)?;
    ensure!(status.success(), failure);
    Ok(())
}

/// Opens the new bundle once this process has exited.
#[cfg(target_os = "macos")]
pub fn relaunch_after_exit(bundle: &Path) -> Result<()> {
    Command::new("/bin/sh")
        .args([
            "-c",
            r#"while kill -0 "$PLR_PID" 2>/dev/null; do sleep 0.2; done; /usr/bin/open "$PLR_APP""#,
        ])
        .env("PLR_PID", std::process::id().to_string())
        .env("PLR_APP", bundle)
        .spawn()
        .context("Could not relaunch Profile Link Router.")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    #[test]
    fn compares_dotted_versions_numerically() {
        assert!(is_newer("0.10.0", "0.9.9"));
        assert!(is_newer("1.0.1", "1.0"));
        assert!(!is_newer("1.0", "1.0.0"));
        assert!(!is_newer("0.2.1", "0.2.2"));
    }

    #[test]
    fn offers_only_newer_https_releases_for_this_platform() {
        let manifest = br#"{"version":"0.3.0","notes":"Faster routing.","platforms":{
            "macos-aarch64":{"url":"https://example.com/plr-0.3.0.zip","signature":"sig"}}}"#;
        let release = parse_release(manifest, "0.2.2", "macos-aarch64")
            .unwrap()
            .unwrap();
        assert_eq!(release.version, "0.3.0");
        assert_eq!(release.notes, "Faster routing.");
        assert_eq!(
            parse_release(manifest, "0.3.0", "macos-aarch64").unwrap(),
            None
        );
        assert_eq!(
            parse_release(manifest, "0.2.2", "windows-x86_64").unwrap(),
            None
        );
        let insecure = br#"{"version":"0.3.0","platforms":{
            "macos-aarch64":{"url":"http://example.com/plr.zip","signature":"sig"}}}"#;
        assert!(parse_release(insecure, "0.2.2", "macos-aarch64").is_err());
    }

    #[test]
    fn accepts_only_archives_signed_by_the_release_key() {
        let key = SigningKey::from_bytes(&[7; 32]);
        let public = STANDARD.encode(key.verifying_key().to_bytes());
        let archive = b"release archive";
        let signature = STANDARD.encode(key.sign(archive).to_bytes());
        verify(archive, &signature, &public).unwrap();
        assert!(verify(b"tampered archive", &signature, &public).is_err());
        let other = STANDARD.encode(SigningKey::from_bytes(&[8; 32]).verifying_key().to_bytes());
        assert!(verify(archive, &signature, &other).is_err());
        assert!(verify(archive, "not base64", &public).is_err());
    }

    #[cfg(target_os = "macos")]
    fn fake_bundle(root: &Path, version: &str) -> PathBuf {
        let bundle = root.join("Profile Link Router.app");
        fs::create_dir_all(bundle.join("Contents/MacOS")).unwrap();
        fs::write(
            bundle.join("Contents/MacOS/ProfileLinkRouter"),
            b"#!/bin/sh\n",
        )
        .unwrap();
        fs::write(
            bundle.join("Contents/Info.plist"),
            format!(
                r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>ProfileLinkRouter</string>
<key>CFBundleIdentifier</key><string>com.weierz.ProfileLinkRouter.Test</string>
<key>CFBundleShortVersionString</key><string>{version}</string>
</dict></plist>"#
            ),
        )
        .unwrap();
        let signed = Command::new("/usr/bin/codesign")
            .args(["--force", "--sign", "-"])
            .arg(&bundle)
            .status()
            .unwrap();
        assert!(signed.success());
        bundle
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn installs_a_signed_bundle_in_place_and_rejects_a_version_mismatch() {
        let root = tempfile::tempdir().unwrap();
        let installed = fake_bundle(&root.path().join("Applications"), "0.2.2");
        let release = fake_bundle(&root.path().join("release"), "0.3.0");
        let archive = root.path().join("updates/0.3.0.zip");
        fs::create_dir_all(archive.parent().unwrap()).unwrap();
        run(
            Command::new("/usr/bin/ditto")
                .args(["-c", "-k", "--keepParent"])
                .arg(&release)
                .arg(&archive),
            "zip",
        )
        .unwrap();
        let mismatch = root.path().join("updates/copy.zip");
        fs::copy(&archive, &mismatch).unwrap();
        assert!(install(&mismatch, &installed, "0.4.0").is_err());
        assert_eq!(
            plist_value(
                &installed.join("Contents/Info.plist"),
                "CFBundleShortVersionString"
            )
            .unwrap(),
            "0.2.2"
        );
        assert_eq!(install(&archive, &installed, "0.3.0").unwrap(), installed);
        assert_eq!(
            plist_value(
                &installed.join("Contents/Info.plist"),
                "CFBundleShortVersionString"
            )
            .unwrap(),
            "0.3.0"
        );
    }

    #[test]
    fn the_bundled_configuration_is_valid() {
        let config = config();
        assert!(config.manifest_url.is_empty() || config.manifest_url.starts_with("https://"));
        let key = STANDARD.decode(config.public_key).unwrap();
        assert_eq!(key.len(), 32);
    }
}
