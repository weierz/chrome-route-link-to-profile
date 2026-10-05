use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf};

/// Preferences that belong to the menu-bar app rather than to the shared routing rules.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    pub hide_menu_bar_icon: bool,
    /// Seconds since the Unix epoch.
    pub last_update_check: u64,
    /// A version the user chose to skip; automatic checks stay quiet about it.
    pub skipped_version: Option<String>,
    /// The newest version already announced, so each release prompts only once.
    pub announced_version: Option<String>,
}

impl AppSettings {
    pub fn load(path: &PathBuf) -> Self {
        fs::read(path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, path: &PathBuf) -> Result<()> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).context("Could not create the settings folder.")?;
        }
        fs::write(path, serde_json::to_vec_pretty(self)?).context("Could not save settings.")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_or_partial_files_fall_back_to_defaults() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("settings/app-settings.json");
        assert_eq!(AppSettings::load(&path), AppSettings::default());
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, br#"{"hideMenuBarIcon":true}"#).unwrap();
        let settings = AppSettings::load(&path);
        assert!(settings.hide_menu_bar_icon);
        assert_eq!(settings.skipped_version, None);
        let changed = AppSettings {
            skipped_version: Some("1.2.0".into()),
            ..settings
        };
        changed.save(&path).unwrap();
        assert_eq!(AppSettings::load(&path), changed);
    }
}
