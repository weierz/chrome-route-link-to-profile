use anyhow::{anyhow, bail, Result};
use profile_link_router_core::{
    is_access_denied, is_supported_web_url, open_privacy_settings, read_framed_message,
    write_framed_message, AppPaths, ConfigStore, NativeRequest, NativeResponse, ProfileDiscovery,
    RouteEngine, RuleSnapshot, VERSION,
};
use std::io::{stdin, stdout};
use url::Url;

fn main() {
    let response = run().unwrap_or_else(|error| {
        eprintln!("ProfileLinkRouterNativeHost: {error:#}");
        NativeResponse {
            error_code: is_access_denied(&error).then(|| "browserAccessDenied".to_owned()),
            ..NativeResponse::failure(native_error_message(&error))
        }
    });
    if let Err(error) = write_framed_message(&mut stdout().lock(), &response) {
        eprintln!("ProfileLinkRouterNativeHost: {error:#}");
    }
}

fn native_error_message(error: &anyhow::Error) -> String {
    // Preserve useful OS details without exposing arbitrary parser/error payloads.
    let io_error = error
        .chain()
        .skip(1)
        .find_map(|cause| cause.downcast_ref::<std::io::Error>());
    match io_error {
        Some(cause) => format!("{error} ({cause})"),
        None => error.to_string(),
    }
}

fn run() -> Result<NativeResponse> {
    let request: NativeRequest = read_framed_message(&mut stdin().lock())?;
    handle(request)
}

fn handle(request: NativeRequest) -> Result<NativeResponse> {
    let paths = AppPaths::live()?;
    let store = ConfigStore::for_app(&paths);
    let discovery = ProfileDiscovery::new(paths.clone());

    match request.operation.as_str() {
        "health" => {
            store.load()?;
            Ok(NativeResponse {
                app_version: Some(VERSION.into()),
                ..NativeResponse::success()
            })
        }
        "openPrivacySettings" => {
            open_privacy_settings()?;
            Ok(NativeResponse::success())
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
        "setProfileRouting" => {
            let directory = request
                .profile_directory
                .ok_or_else(|| anyhow!("A profile is required."))?;
            let enabled = request
                .enabled
                .ok_or_else(|| anyhow!("A routing preference is required."))?;
            if !discovery.contains(&directory) {
                bail!("The Chrome profile is unavailable.");
            }
            let saved = store.set_profile_routing(
                &directory,
                enabled,
                request.only_if_unset.unwrap_or(false),
            )?;
            Ok(NativeResponse {
                snapshot: Some(RuleSnapshot::from(&saved)),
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
            let saved = store.save(config, Some(&known))?;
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_error_retains_the_underlying_os_code() {
        let error = anyhow::Error::new(std::io::Error::from_raw_os_error(1))
            .context("Access to Chrome profile data was denied.");
        let message = native_error_message(&error);
        assert!(message.starts_with("Access to Chrome profile data was denied."));
        assert!(message.contains("os error 1"));
    }

    #[test]
    fn native_error_does_not_expand_non_io_payloads() {
        let error =
            anyhow!("private parser content").context("Chrome profile metadata is malformed.");
        assert_eq!(
            native_error_message(&error),
            "Chrome profile metadata is malformed."
        );
    }
}
