use crate::RouterConfig;
use anyhow::{bail, Context, Result};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Clone, Debug)]
pub struct ConfigStore {
    path: PathBuf,
}

impl ConfigStore {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    pub fn load(&self) -> Result<RouterConfig> {
        if !self.path.exists() {
            let initial = RouterConfig::default();
            self.write(&initial)?;
            return Ok(initial);
        }
        let bytes = fs::read(&self.path).context("Could not read the routing configuration.")?;
        let config =
            serde_json::from_slice(&bytes).context("The routing configuration is malformed.")?;
        validate(&config)?;
        Ok(config)
    }

    pub fn save(&self, mut proposed: RouterConfig) -> Result<RouterConfig> {
        let current_revision = self
            .load()
            .map(|config| config.revision)
            .unwrap_or(proposed.revision);
        let clock_revision = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as i64;
        proposed.schema_version = 1;
        proposed.revision = (current_revision + 1).max(clock_revision);
        validate(&proposed)?;
        self.write(&proposed)?;
        Ok(proposed)
    }

    fn write(&self, config: &RouterConfig) -> Result<()> {
        let parent = self
            .path
            .parent()
            .context("The configuration path has no parent directory.")?;
        fs::create_dir_all(parent).context("Could not create the configuration directory.")?;
        let bytes = serde_json::to_vec_pretty(config)?;
        let mut temporary = tempfile::NamedTempFile::new_in(parent)?;
        temporary.write_all(&bytes)?;
        temporary.as_file().sync_all()?;
        persist_replacing(temporary, &self.path)?;
        set_private_permissions(&self.path)?;
        Ok(())
    }
}

fn validate(config: &RouterConfig) -> Result<()> {
    if config.schema_version != 1 {
        bail!(
            "Unsupported configuration schema: {}.",
            config.schema_version
        );
    }
    for rule in &config.rules {
        if rule.pattern.trim().is_empty() {
            bail!("Rule '{}' needs a URL pattern.", rule.name);
        }
        if rule.target_profile_directory.trim().is_empty() {
            bail!("Rule '{}' needs a destination profile.", rule.name);
        }
    }
    Ok(())
}

#[cfg(not(windows))]
fn persist_replacing(file: tempfile::NamedTempFile, path: &Path) -> Result<()> {
    file.persist(path)
        .map(|_| ())
        .map_err(|error| error.error.into())
}

#[cfg(windows)]
fn persist_replacing(file: tempfile::NamedTempFile, path: &Path) -> Result<()> {
    if path.exists() {
        fs::remove_file(path)?;
    }
    file.persist(path)
        .map(|_| ())
        .map_err(|error| error.error.into())
}

#[cfg(unix)]
fn set_private_permissions(path: &Path) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
    Ok(())
}

#[cfg(not(unix))]
fn set_private_permissions(_path: &Path) -> Result<()> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{DefaultAction, MatchType, RouteRule};
    use uuid::Uuid;

    #[test]
    fn persists_and_advances_configuration() {
        let directory = tempfile::tempdir().unwrap();
        let store = ConfigStore::new(directory.path().join("config.json"));
        let initial = store.load().unwrap();
        let proposed = RouterConfig {
            rules: vec![RouteRule {
                id: Uuid::new_v4(),
                name: "Work".into(),
                enabled: true,
                match_type: MatchType::Contains,
                pattern: "example.com".into(),
                target_profile_directory: "Profile 1".into(),
            }],
            default_action: DefaultAction::ChromeNormal,
            ..initial.clone()
        };
        let saved = store.save(proposed).unwrap();
        assert!(saved.revision > initial.revision);
        assert_eq!(store.load().unwrap(), saved);
    }
}
