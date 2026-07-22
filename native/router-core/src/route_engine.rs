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
        let config = self.config_store.load()?;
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
}
