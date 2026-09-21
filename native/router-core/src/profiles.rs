use crate::{AppPaths, ChromeProfile};
use anyhow::{Context, Result};
use serde_json::Value;
use std::io;

#[cfg(target_os = "macos")]
const PROFILE_ACCESS_DENIED: &str = "macOS blocked access to Chrome profile data. Restore Profile Traffic Control’s permission to read Google Chrome data, then try again.";
#[cfg(not(target_os = "macos"))]
const PROFILE_ACCESS_DENIED: &str = "Access to Chrome profile data was denied. Restore permission to read Google Chrome data, then try again.";

fn profile_read_error(error: io::Error) -> anyhow::Error {
    let message = match error.kind() {
        io::ErrorKind::PermissionDenied => PROFILE_ACCESS_DENIED,
        io::ErrorKind::NotFound => "Google Chrome profile metadata was not found.",
        _ => "Could not read Chrome profile metadata.",
    };
    anyhow::Error::new(error).context(message)
}

#[derive(Clone, Debug)]
struct ProfileRecord {
    profile: ChromeProfile,
    account_id: Option<String>,
    account_email: Option<String>,
}

#[derive(Clone, Debug)]
pub struct ProfileDiscovery {
    paths: AppPaths,
}

impl ProfileDiscovery {
    pub fn new(paths: AppPaths) -> Self {
        Self { paths }
    }

    pub fn profiles(&self) -> Result<Vec<ChromeProfile>> {
        let mut profiles: Vec<_> = self
            .records()?
            .into_iter()
            .map(|record| record.profile)
            .collect();
        profiles.sort_by(|left, right| {
            if left.directory == "Default" {
                return std::cmp::Ordering::Less;
            }
            if right.directory == "Default" {
                return std::cmp::Ordering::Greater;
            }
            left.display_name
                .to_lowercase()
                .cmp(&right.display_name.to_lowercase())
        });
        Ok(profiles)
    }

    pub fn profile_matching(
        &self,
        account_id: Option<&str>,
        email: Option<&str>,
    ) -> Result<Option<ChromeProfile>> {
        let records = self.records()?;
        if let Some(account_id) = normalized(account_id) {
            let matches: Vec<_> = records
                .iter()
                .filter(|record| record.account_id.as_deref() == Some(account_id))
                .collect();
            if matches.len() == 1 {
                return Ok(Some(matches[0].profile.clone()));
            }
            if matches.len() > 1 {
                // A shared account cannot distinguish two Chrome profiles.
                return Ok(None);
            }
        }
        if let Some(email) = normalized(email) {
            let matches: Vec<_> = records
                .iter()
                .filter(|record| {
                    record
                        .account_email
                        .as_deref()
                        .is_some_and(|value| value.eq_ignore_ascii_case(email))
                })
                .collect();
            if matches.len() == 1 {
                return Ok(Some(matches[0].profile.clone()));
            }
        }
        Ok(None)
    }

    pub fn contains(&self, directory: &str) -> bool {
        is_safe_directory_name(directory)
            && self.profiles().is_ok_and(|profiles| {
                profiles
                    .iter()
                    .any(|profile| profile.directory == directory)
            })
    }

    fn records(&self) -> Result<Vec<ProfileRecord>> {
        // Read directly: is_file() hides permission errors as a missing file.
        let root: Value = serde_json::from_slice(
            &std::fs::read(&self.paths.chrome_local_state_path).map_err(profile_read_error)?,
        )
        .context("Chrome profile metadata is malformed.")?;
        let info_cache = root
            .pointer("/profile/info_cache")
            .and_then(Value::as_object)
            .context("Chrome profile metadata is malformed.")?;

        Ok(info_cache
            .iter()
            .filter_map(|(directory, raw)| {
                if !is_safe_directory_name(directory)
                    || !self
                        .paths
                        .chrome_user_data_directory
                        .join(directory)
                        .is_dir()
                {
                    return None;
                }
                let display_name = raw
                    .get("name")
                    .and_then(Value::as_str)
                    .and_then(nonempty)
                    .unwrap_or(directory);
                Some(ProfileRecord {
                    profile: ChromeProfile {
                        directory: directory.clone(),
                        display_name: display_name.to_string(),
                    },
                    account_id: raw
                        .get("gaia_id")
                        .and_then(Value::as_str)
                        .and_then(nonempty)
                        .map(str::to_string),
                    account_email: raw
                        .get("user_name")
                        .and_then(Value::as_str)
                        .and_then(nonempty)
                        .map(str::to_string),
                })
            })
            .collect())
    }
}

fn normalized(value: Option<&str>) -> Option<&str> {
    value.and_then(nonempty)
}

fn nonempty(value: &str) -> Option<&str> {
    let value = value.trim();
    (!value.is_empty()).then_some(value)
}

pub fn is_safe_directory_name(value: &str) -> bool {
    !value.is_empty()
        && value != "."
        && value != ".."
        && !value.contains('/')
        && !value.contains('\\')
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn discovery_for_profiles(info_cache: Value) -> (tempfile::TempDir, ProfileDiscovery) {
        let directory = tempfile::tempdir().unwrap();
        let chrome = directory.path().join("chrome");
        std::fs::create_dir_all(chrome.join("Default")).unwrap();
        std::fs::create_dir_all(chrome.join("Profile 1")).unwrap();
        std::fs::write(
            chrome.join("Local State"),
            serde_json::to_vec(&serde_json::json!({
                "profile": { "info_cache": info_cache }
            }))
            .unwrap(),
        )
        .unwrap();
        let paths = AppPaths {
            support_directory: directory.path().join("support"),
            config_path: directory.path().join("support/config.json"),
            chrome_user_data_directory: chrome.clone(),
            chrome_local_state_path: chrome.join("Local State"),
            native_host_manifest_path: directory.path().join("manifest.json"),
            chrome_executable_path: PathBuf::from("/fake/chrome"),
        };
        (directory, ProfileDiscovery::new(paths))
    }

    #[test]
    fn discovers_and_identifies_local_profiles() {
        let (_directory, discovery) = discovery_for_profiles(serde_json::json!({
            "Default": { "name": "Personal", "gaia_id": "personal", "user_name": "me@example.com" },
            "Profile 1": { "name": "Work", "gaia_id": "work", "user_name": "work@example.com" }
        }));
        assert_eq!(discovery.profiles().unwrap()[0].directory, "Default");
        assert_eq!(
            discovery
                .profile_matching(Some("work"), None)
                .unwrap()
                .unwrap()
                .directory,
            "Profile 1"
        );
        assert_eq!(
            discovery
                .profile_matching(None, Some("ME@EXAMPLE.COM"))
                .unwrap()
                .unwrap()
                .directory,
            "Default"
        );
    }

    #[test]
    fn ambiguous_account_does_not_fall_back_to_email() {
        let (_directory, discovery) = discovery_for_profiles(serde_json::json!({
            "Default": { "name": "Personal", "gaia_id": "shared", "user_name": "me@example.com" },
            "Profile 1": { "name": "Work", "gaia_id": "shared" }
        }));
        assert!(discovery
            .profile_matching(Some("shared"), Some("me@example.com"))
            .unwrap()
            .is_none());
    }

    #[test]
    fn duplicate_emails_and_missing_identity_are_not_guessed() {
        let (_directory, discovery) = discovery_for_profiles(serde_json::json!({
            "Default": { "name": "Personal", "user_name": "me@example.com" },
            "Profile 1": { "name": "Work", "user_name": "ME@example.com" }
        }));
        assert!(discovery
            .profile_matching(None, Some("me@example.com"))
            .unwrap()
            .is_none());
        assert!(discovery.profile_matching(None, None).unwrap().is_none());
    }

    #[test]
    fn permission_denial_preserves_the_cause_and_explains_recovery() {
        let error = profile_read_error(io::Error::from(io::ErrorKind::PermissionDenied));
        assert_eq!(error.to_string(), PROFILE_ACCESS_DENIED);
        assert_eq!(
            error.downcast_ref::<io::Error>().unwrap().kind(),
            io::ErrorKind::PermissionDenied
        );
        assert!(error.to_string().contains("Restore"));
        assert!(!error.to_string().contains("not found"));
        #[cfg(unix)]
        for code in [1, 13] {
            assert_eq!(
                profile_read_error(io::Error::from_raw_os_error(code)).to_string(),
                PROFILE_ACCESS_DENIED
            );
        }
    }

    #[test]
    fn missing_and_malformed_metadata_remain_distinct_from_access_denial() {
        let (_directory, discovery) = discovery_for_profiles(serde_json::json!({}));
        std::fs::write(&discovery.paths.chrome_local_state_path, b"not-json").unwrap();
        assert_eq!(
            discovery.profiles().unwrap_err().to_string(),
            "Chrome profile metadata is malformed."
        );
        std::fs::remove_file(&discovery.paths.chrome_local_state_path).unwrap();
        let missing = discovery.profiles().unwrap_err();
        assert_eq!(
            missing.to_string(),
            "Google Chrome profile metadata was not found."
        );
        assert_eq!(
            missing.downcast_ref::<io::Error>().unwrap().kind(),
            io::ErrorKind::NotFound
        );
    }
}
