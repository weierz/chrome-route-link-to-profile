use crate::{
    find_matching_rule, AppPaths, ChromeLauncher, ConfigStore, ProfileDiscovery, RouteOutcome,
};
use anyhow::Result;
use url::Url;

#[derive(Clone, Debug)]
pub struct RouteEngine {
    config_store: ConfigStore,
    profile_discovery: ProfileDiscovery,
    chrome_launcher: ChromeLauncher,
}

impl RouteEngine {
    pub fn new(paths: AppPaths) -> Self {
        Self {
            config_store: ConfigStore::new(paths.config_path.clone()),
            profile_discovery: ProfileDiscovery::new(paths.clone()),
            chrome_launcher: ChromeLauncher::new(paths),
        }
    }

    pub fn route_from_extension(
        &self,
        url: &Url,
        source: &str,
        expected_target: &str,
    ) -> Result<RouteOutcome> {
        let mut config = self.config_store.load()?;
        if config.profile_routing.get(source) == Some(&false) {
            return Ok(RouteOutcome {
                opened: false,
                target_profile_directory: None,
                reason: "profilePaused".into(),
            });
        }
        let profiles = self.profile_discovery.profiles()?;
        config.rules.retain(|rule| {
            profiles
                .iter()
                .any(|profile| profile.directory == rule.target_profile_directory)
        });
        let Some(rule) = find_matching_rule(url, &config) else {
            return Ok(RouteOutcome {
                opened: false,
                target_profile_directory: None,
                reason: "noMatch".into(),
            });
        };
        if rule.target_profile_directory != expected_target {
            return Ok(RouteOutcome {
                opened: false,
                target_profile_directory: None,
                reason: "staleSnapshot".into(),
            });
        }
        if source == rule.target_profile_directory {
            return Ok(RouteOutcome {
                opened: false,
                target_profile_directory: Some(rule.target_profile_directory.clone()),
                reason: "sameProfile".into(),
            });
        }
        if !self
            .profile_discovery
            .contains(&rule.target_profile_directory)
        {
            return Ok(RouteOutcome {
                opened: false,
                target_profile_directory: None,
                reason: "profileMissing".into(),
            });
        }
        self.chrome_launcher
            .launch(url, &rule.target_profile_directory)?;
        Ok(RouteOutcome {
            opened: true,
            target_profile_directory: Some(rule.target_profile_directory.clone()),
            reason: "matched".into(),
        })
    }

    pub fn route_external(&self, url: &Url) -> Result<RouteOutcome> {
        let target = self.config_store.load().ok().and_then(|mut config| {
            let profiles = self.profile_discovery.profiles().ok()?;
            config.rules.retain(|rule| {
                profiles
                    .iter()
                    .any(|profile| profile.directory == rule.target_profile_directory)
            });
            find_matching_rule(url, &config)
                .filter(|rule| {
                    self.profile_discovery
                        .contains(&rule.target_profile_directory)
                })
                .map(|rule| rule.target_profile_directory.clone())
        });

        if let Some(target_profile_directory) = target {
            if self
                .chrome_launcher
                .launch(url, &target_profile_directory)
                .is_ok()
            {
                return Ok(RouteOutcome {
                    opened: true,
                    target_profile_directory: Some(target_profile_directory),
                    reason: "matched".into(),
                });
            }
        }

        self.chrome_launcher.launch_normally(url)?;
        Ok(RouteOutcome {
            opened: true,
            target_profile_directory: None,
            reason: "chromeNormal".into(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unavailable_rule_does_not_mask_an_available_later_rule() {
        let root = tempfile::tempdir().unwrap();
        let base = root.path().to_path_buf();
        std::fs::create_dir(base.join("Default")).unwrap();
        std::fs::write(
            base.join("Local State"),
            r#"{"profile":{"info_cache":{"Default":{"name":"Personal"}}}}"#,
        )
        .unwrap();
        let paths = AppPaths {
            support_directory: base.clone(),
            config_path: base.join("config.json"),
            chrome_user_data_directory: base.clone(),
            chrome_local_state_path: base.join("Local State"),
            native_host_manifest_path: base.join("manifest.json"),
            chrome_executable_path: base.join("no-chrome"),
        };
        let missing = crate::RouteRule {
            id: uuid::Uuid::new_v4(),
            name: String::new(),
            enabled: true,
            match_type: crate::MatchType::Contains,
            pattern: "example.com".into(),
            target_profile_directory: "Deleted".into(),
        };
        let valid = crate::RouteRule {
            id: uuid::Uuid::new_v4(),
            pattern: "example".into(),
            target_profile_directory: "Default".into(),
            ..missing.clone()
        };
        let store = ConfigStore::new(paths.config_path.clone());
        store
            .save(crate::RouterConfig {
                rules: vec![missing.clone(), valid],
                ..crate::RouterConfig::default()
            })
            .unwrap();
        let engine = RouteEngine::new(paths);
        let url = Url::parse("https://example.com/").unwrap();
        let outcome = engine
            .route_from_extension(&url, "Default", "Default")
            .unwrap();
        assert_eq!(outcome.reason, "sameProfile");
        assert!(!outcome.opened);
        assert_eq!(store.load().unwrap().rules.len(), 2);
        store
            .save(crate::RouterConfig {
                rules: vec![missing],
                ..crate::RouterConfig::default()
            })
            .unwrap();
        assert_eq!(
            engine
                .route_from_extension(&url, "Default", "Deleted")
                .unwrap()
                .reason,
            "noMatch"
        );
    }

    #[test]
    fn paused_source_is_rejected_before_launching_or_discovering_profiles() {
        let root = tempfile::tempdir().unwrap();
        let base = root.path().to_path_buf();
        let paths = AppPaths {
            support_directory: base.clone(),
            config_path: base.join("config.json"),
            chrome_user_data_directory: base.clone(),
            chrome_local_state_path: base.join("Local State"),
            native_host_manifest_path: base.join("manifest.json"),
            chrome_executable_path: base.join("no-chrome"),
        };
        ConfigStore::new(paths.config_path.clone())
            .set_profile_routing("Default", false, false)
            .unwrap();
        let outcome = RouteEngine::new(paths)
            .route_from_extension(
                &Url::parse("https://example.com/").unwrap(),
                "Default",
                "Profile 1",
            )
            .unwrap();
        assert!(!outcome.opened);
        assert_eq!(outcome.reason, "profilePaused");
    }
}
