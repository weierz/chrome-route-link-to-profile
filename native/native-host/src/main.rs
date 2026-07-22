use anyhow::{anyhow, bail, Result};
use profile_traffic_control_core::{
    is_supported_web_url, read_framed_message, write_framed_message, AppPaths, ConfigStore,
    NativeRequest, NativeResponse, ProfileDiscovery, RouteEngine, RuleSnapshot, VERSION,
};
use std::io::{stdin, stdout};
use url::Url;

fn main() {
    let response = run().unwrap_or_else(|error| {
        eprintln!("ProfileTrafficControlNativeHost: {error:#}");
        NativeResponse::failure(error.to_string())
    });
    if let Err(error) = write_framed_message(&mut stdout().lock(), &response) {
        eprintln!("ProfileTrafficControlNativeHost: {error:#}");
    }
}

fn run() -> Result<NativeResponse> {
    let request: NativeRequest = read_framed_message(&mut stdin().lock())?;
    handle(request)
}

fn handle(request: NativeRequest) -> Result<NativeResponse> {
    let paths = AppPaths::live()?;
    let store = ConfigStore::new(paths.config_path.clone());
    let discovery = ProfileDiscovery::new(paths.clone());

    match request.operation.as_str() {
        "health" => {
            store.load()?;
            Ok(NativeResponse {
                app_version: Some(VERSION.into()),
                ..NativeResponse::success()
            })
        }
        "listProfiles" => Ok(NativeResponse {
            profiles: Some(discovery.profiles()?),
            ..NativeResponse::success()
        }),
        "getRuleSnapshot" => {
            let config = store.load()?;
            Ok(NativeResponse {
                snapshot: Some(RuleSnapshot::from(&config)),
                ..NativeResponse::success()
            })
        }
        "saveConfig" => {
            let config = request
                .config
                .ok_or_else(|| anyhow!("saveConfig requires a configuration."))?;
            let known: std::collections::HashSet<_> = discovery
                .profiles()?
                .into_iter()
                .map(|profile| profile.directory)
                .collect();
            if config
                .rules
                .iter()
                .any(|rule| !known.contains(&rule.target_profile_directory))
            {
                bail!("Every rule must target an existing Chrome profile.");
            }
            let saved = store.save(config)?;
            Ok(NativeResponse {
                snapshot: Some(RuleSnapshot::from(&saved)),
                ..NativeResponse::success()
            })
        }
        "identifyProfile" => {
            let profile = discovery.profile_matching(
                request.profile_account_id.as_deref(),
                request.profile_account_email.as_deref(),
            )?;
            Ok(NativeResponse {
                profile_directory: profile.map(|profile| profile.directory),
                ..NativeResponse::success()
            })
        }
        "routeUrl" => {
            let raw_url = request
                .url
                .ok_or_else(|| anyhow!("routeUrl requires a URL."))?;
            let url = Url::parse(&raw_url)?;
            if !is_supported_web_url(&url) {
                bail!("Only HTTP and HTTPS links can be routed.");
            }
            let source = request
                .source_profile_directory
                .ok_or_else(|| anyhow!("routeUrl requires a source profile."))?;
            let target = request
                .target_profile_directory
                .ok_or_else(|| anyhow!("routeUrl requires a destination profile."))?;
            let outcome = RouteEngine::new(paths).route_from_extension(&url, &source, &target)?;
            Ok(NativeResponse {
                routed: Some(outcome.opened),
                reason: Some(outcome.reason),
                target_profile_directory: outcome.target_profile_directory,
                ..NativeResponse::success()
            })
        }
        operation => Ok(NativeResponse::failure(format!(
            "Unsupported native operation: {operation}"
        ))),
    }
}
