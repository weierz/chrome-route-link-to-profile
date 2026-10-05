use crate::{AppPaths, MatchType, RouteRule, RouterConfig};
use anyhow::{bail, Context, Result};
use std::collections::{HashMap, HashSet};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Clone, Debug)]
pub struct ConfigStore {
    path: PathBuf,
    legacy_path: Option<PathBuf>,
}

impl ConfigStore {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            legacy_path: None,
        }
    }

    // The live store imports the configuration saved under the app's previous
    // name the first time it is read.
    pub fn for_app(paths: &AppPaths) -> Self {
        Self {
            path: paths.config_path.clone(),
            legacy_path: Some(paths.legacy_config_path()),
        }
    }

    pub fn load(&self) -> Result<RouterConfig> {
        let _lock = self.lock()?;
        let mut config = self.read_or_default()?;
        if remove_duplicate_rules(&mut config) {
            let revision = config.revision;
            return self.save_revision(config, revision);
        }
        if !self.path.exists() {
            self.write(&config)?;
        }
        Ok(config)
    }

    fn read_or_default(&self) -> Result<RouterConfig> {
        let source = if self.path.exists() {
            &self.path
        } else {
            match self.legacy_path.as_ref().filter(|path| path.exists()) {
                Some(legacy) => legacy,
                None => return Ok(RouterConfig::default()),
            }
        };
        let bytes = fs::read(source).context("Could not read the routing configuration.")?;
        let config =
            serde_json::from_slice(&bytes).context("The routing configuration is malformed.")?;
        validate(&config)?;
        Ok(config)
    }

    // All native-host processes share this lock; profile edits and rule edits
    // must not overwrite one another's read-modify-write updates.
    fn lock(&self) -> Result<fs::File> {
        let parent = self
            .path
            .parent()
            .context("Missing configuration directory.")?;
        fs::create_dir_all(parent)?;
        let lock = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(self.path.with_extension("lock"))?;
        lock.lock()?;
        Ok(lock)
    }

    // With `known` profiles, a rule may only keep a missing destination it already had.
    pub fn save(
        &self,
        mut proposed: RouterConfig,
        known: Option<&HashSet<String>>,
    ) -> Result<RouterConfig> {
        let _lock = self.lock()?;
        let current = self.read_or_default()?;
        if let Some(known) = known {
            for rule in &proposed.rules {
                if known.contains(&rule.target_profile_directory) {
                    continue;
                }
                let retained = current.rules.iter().any(|old| {
                    old.id == rule.id
                        && old.target_profile_directory == rule.target_profile_directory
                });
                if !retained {
                    bail!("New destinations must be existing Chrome profiles.");
                }
            }
        }
        // Profile preferences are changed only through their dedicated operation.
        proposed.profile_routing = current.profile_routing;
        self.save_revision(proposed, current.revision)
    }

    pub fn set_profile_routing(
        &self,
        directory: &str,
        enabled: bool,
        only_if_unset: bool,
    ) -> Result<RouterConfig> {
        if directory.trim().is_empty() {
            bail!("A profile is required.");
        }
        let _lock = self.lock()?;
        let mut current = self.read_or_default()?;
        if only_if_unset && current.profile_routing.contains_key(directory) {
            return Ok(current);
        }
        current
            .profile_routing
            .insert(directory.to_owned(), enabled);
        let revision = current.revision;
        self.save_revision(current, revision)
    }

    fn save_revision(&self, mut proposed: RouterConfig, revision: i64) -> Result<RouterConfig> {
        let clock_revision = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as i64;
        proposed.schema_version = 1;
        proposed.revision = (revision + 1).max(clock_revision);
        validate(&proposed)?;
        remove_duplicate_rules(&mut proposed);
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

// Use the same normalization as matching; destination and ID do not change
// which URLs a condition matches. Exact URL paths remain case-sensitive.
fn condition_key(rule: &RouteRule) -> (bool, String) {
    let pattern = rule.pattern.trim();
    match rule.match_type {
        MatchType::Contains => (false, pattern.to_lowercase()),
        MatchType::Equals => (
            true,
            url::Url::parse(pattern)
                .map(|url| url.to_string())
                .unwrap_or_else(|_| pattern.to_owned()),
        ),
    }
}

fn remove_duplicate_rules(config: &mut RouterConfig) -> bool {
    let mut winners = HashMap::new();
    for (index, rule) in config.rules.iter().enumerate() {
        let winner = winners.entry(condition_key(rule)).or_insert(index);
        if !config.rules[*winner].enabled && rule.enabled {
            *winner = index;
        }
    }
    if winners.len() == config.rules.len() {
        return false;
    }
    let mut index = 0;
    // Retain winners in their original positions, so overlapping rules keep
    // their existing priority even when a disabled duplicate came first.
    config.rules.retain(|rule| {
        let keep = winners[&condition_key(rule)] == index;
        index += 1;
        keep
    });
    true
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

    fn rule(pattern: &str, kind: MatchType, enabled: bool, target: &str) -> RouteRule {
        RouteRule {
            id: Uuid::new_v4(),
            name: String::new(),
            enabled,
            match_type: kind,
            pattern: pattern.into(),
            target_profile_directory: target.into(),
        }
    }

    #[test]
    fn missing_destinations_do_not_block_unrelated_edits_but_new_unknown_targets_are_rejected() {
        let directory = tempfile::tempdir().unwrap();
        let store = ConfigStore::new(directory.path().join("config.json"));
        let missing = rule("missing.example", MatchType::Contains, true, "Deleted");
        let valid = rule("valid.example", MatchType::Contains, true, "Default");
        let initial = store
            .save(
                RouterConfig {
                    rules: vec![missing.clone(), valid],
                    ..RouterConfig::default()
                },
                None,
            )
            .unwrap();
        let known = HashSet::from(["Default".to_string()]);
        let mut draft = initial.clone();
        draft.rules[1].pattern = "updated.example".into();
        let saved = store.save(draft, Some(&known)).unwrap();
        assert_eq!(saved.rules[0], missing);
        assert_eq!(store.load().unwrap().rules[1].pattern, "updated.example");
        let mut invalid = saved.clone();
        invalid
            .rules
            .push(rule("new.example", MatchType::Contains, false, "Deleted"));
        assert!(store.save(invalid, Some(&known)).is_err());
        let mut invalid = saved.clone();
        invalid.rules[1].target_profile_directory = "Deleted".into();
        assert!(store.save(invalid, Some(&known)).is_err());
        assert_eq!(store.load().unwrap(), saved);
        let mut reassigned = saved;
        reassigned.rules[0].target_profile_directory = "Default".into();
        let saved = store.save(reassigned, Some(&known)).unwrap();
        assert_eq!(saved.rules[0].target_profile_directory, "Default");
        assert!(saved.rules[0].enabled);
    }

    #[test]
    fn duplicate_conditions_are_removed_on_save_regardless_of_destination() {
        let directory = tempfile::tempdir().unwrap();
        let store = ConfigStore::new(directory.path().join("config.json"));
        let first = rule("example.com", MatchType::Contains, true, "Profile 1");
        let saved = store
            .save(
                RouterConfig {
                    rules: vec![
                        first.clone(),
                        rule(" EXAMPLE.com ", MatchType::Contains, true, "Default"),
                    ],
                    ..RouterConfig::default()
                },
                None,
            )
            .unwrap();
        assert_eq!(saved.rules, vec![first]);
        assert_eq!(store.load().unwrap(), saved);
    }

    #[test]
    fn duplicate_migration_is_persisted_once_and_preserves_active_rule_priority() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("config.json");
        let active = rule("example.com", MatchType::Contains, true, "Profile 1");
        let earlier = rule("example.com/path", MatchType::Contains, true, "Default");
        let original = RouterConfig {
            revision: 7,
            rules: vec![
                rule("example.com", MatchType::Contains, false, "Default"),
                earlier.clone(),
                active.clone(),
                rule("EXAMPLE.COM", MatchType::Contains, true, "Default"),
            ],
            ..RouterConfig::default()
        };
        fs::write(&path, serde_json::to_vec(&original).unwrap()).unwrap();
        let store = ConfigStore::new(path.clone());
        let migrated = store.load().unwrap();
        assert_eq!(migrated.rules, vec![earlier, active]);
        assert!(migrated.revision > 7);
        let persisted: RouterConfig = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
        assert_eq!(persisted, migrated);
        assert_eq!(store.load().unwrap(), migrated);
    }

    #[test]
    fn duplicate_identity_matches_url_semantics_without_merging_distinct_conditions() {
        let directory = tempfile::tempdir().unwrap();
        let store = ConfigStore::new(directory.path().join("config.json"));
        let exact = rule(
            "https://EXAMPLE.com:443",
            MatchType::Equals,
            true,
            "Default",
        );
        let path = rule(
            "https://example.com/Path",
            MatchType::Equals,
            true,
            "Default",
        );
        let lower_path = rule(
            "https://example.com/path",
            MatchType::Equals,
            true,
            "Default",
        );
        let contains = rule("https://example.com/", MatchType::Contains, true, "Default");
        let disabled = rule("disabled.com", MatchType::Contains, false, "Default");
        let saved = store
            .save(
                RouterConfig {
                    rules: vec![
                        exact.clone(),
                        rule("https://example.com/", MatchType::Equals, true, "Profile 1"),
                        path.clone(),
                        lower_path.clone(),
                        contains.clone(),
                        disabled.clone(),
                        rule("DISABLED.com", MatchType::Contains, false, "Profile 1"),
                    ],
                    ..RouterConfig::default()
                },
                None,
            )
            .unwrap();
        assert_eq!(
            saved.rules,
            vec![exact, path, lower_path, contains, disabled]
        );
    }

    #[test]
    fn profile_preferences_survive_loading_an_existing_file() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("config.json");
        fs::write(&path, r#"{"schemaVersion":1,"revision":1,"enabled":true,"rules":[],"defaultAction":"chrome-normal","profileRouting":{"Default":false}}"#).unwrap();
        let config = ConfigStore::new(path).load().unwrap();
        let json = serde_json::to_value(config).unwrap();
        assert_eq!(json["profileRouting"]["Default"], false);
    }

    #[test]
    fn rule_saves_preserve_profile_edits_and_migration_cannot_overwrite_them() {
        let directory = tempfile::tempdir().unwrap();
        let store = ConfigStore::new(directory.path().join("config.json"));
        let mut draft = store.load().unwrap();
        store.set_profile_routing("Default", false, false).unwrap();
        draft.enabled = false;
        let saved = store.save(draft, None).unwrap();
        assert!(!saved.enabled);
        assert_eq!(saved.profile_routing.get("Default"), Some(&false));
        store.set_profile_routing("Default", true, false).unwrap();
        store.set_profile_routing("Default", false, true).unwrap();
        assert_eq!(
            store.load().unwrap().profile_routing.get("Default"),
            Some(&true)
        );
    }

    #[test]
    fn concurrent_profile_updates_preserve_both_preferences() {
        let directory = tempfile::tempdir().unwrap();
        let store = ConfigStore::new(directory.path().join("config.json"));
        store.load().unwrap();
        let workers: Vec<_> = ["Default", "Profile 1"]
            .into_iter()
            .map(|name| {
                let store = store.clone();
                std::thread::spawn(move || store.set_profile_routing(name, false, false).unwrap())
            })
            .collect();
        for worker in workers {
            worker.join().unwrap();
        }
        let config = store.load().unwrap();
        assert_eq!(config.profile_routing.get("Default"), Some(&false));
        assert_eq!(config.profile_routing.get("Profile 1"), Some(&false));
    }

    #[test]
    fn imports_the_legacy_configuration_once_without_changing_it() {
        let directory = tempfile::tempdir().unwrap();
        let legacy = directory.path().join("legacy/config.json");
        fs::create_dir_all(legacy.parent().unwrap()).unwrap();
        let original = RouterConfig {
            revision: 3,
            rules: vec![rule("example.com", MatchType::Contains, true, "Default")],
            ..RouterConfig::default()
        };
        fs::write(&legacy, serde_json::to_vec(&original).unwrap()).unwrap();
        let store = ConfigStore {
            path: directory.path().join("current/config.json"),
            legacy_path: Some(legacy.clone()),
        };
        assert_eq!(store.load().unwrap(), original);
        assert!(directory.path().join("current/config.json").is_file());
        store.set_profile_routing("Default", false, false).unwrap();
        let untouched: RouterConfig = serde_json::from_slice(&fs::read(&legacy).unwrap()).unwrap();
        assert_eq!(untouched, original);
        assert_eq!(
            store.load().unwrap().profile_routing.get("Default"),
            Some(&false)
        );
    }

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
        let saved = store.save(proposed, None).unwrap();
        assert!(saved.revision > initial.revision);
        assert_eq!(store.load().unwrap(), saved);
    }
}
