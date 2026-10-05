use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use uuid::Uuid;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum MatchType {
    Contains,
    Equals,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum DefaultAction {
    ChromeNormal,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteRule {
    pub id: Uuid,
    pub name: String,
    pub enabled: bool,
    pub match_type: MatchType,
    pub pattern: String,
    pub target_profile_directory: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RouterConfig {
    pub schema_version: u32,
    pub revision: i64,
    pub enabled: bool,
    pub rules: Vec<RouteRule>,
    #[serde(default)]
    pub profile_routing: BTreeMap<String, bool>,
    pub default_action: DefaultAction,
}

impl Default for RouterConfig {
    fn default() -> Self {
        Self {
            schema_version: 1,
            revision: 0,
            enabled: true,
            rules: Vec::new(),
            profile_routing: BTreeMap::new(),
            default_action: DefaultAction::ChromeNormal,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleSnapshot {
    pub schema_version: u32,
    pub revision: i64,
    pub enabled: bool,
    pub rules: Vec<RouteRule>,
    #[serde(default)]
    pub profile_routing: BTreeMap<String, bool>,
}

impl From<&RouterConfig> for RuleSnapshot {
    fn from(config: &RouterConfig) -> Self {
        Self {
            schema_version: config.schema_version,
            revision: config.revision,
            enabled: config.enabled,
            rules: config.rules.clone(),
            profile_routing: config.profile_routing.clone(),
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChromeProfile {
    pub directory: String,
    pub display_name: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeRequest {
    pub operation: String,
    pub profile_directory: Option<String>,
    pub enabled: Option<bool>,
    pub only_if_unset: Option<bool>,
    pub url: Option<String>,
    pub source_profile_directory: Option<String>,
    pub target_profile_directory: Option<String>,
    pub profile_account_id: Option<String>,
    pub profile_account_email: Option<String>,
    pub config: Option<RouterConfig>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// A stable identifier for errors the extension can help the user resolve.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profiles: Option<Vec<ChromeProfile>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub snapshot: Option<RuleSnapshot>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub routed: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_profile_directory: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profile_directory: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app_version: Option<String>,
}

impl NativeResponse {
    pub fn success() -> Self {
        Self {
            ok: true,
            error: None,
            error_code: None,
            profiles: None,
            snapshot: None,
            routed: None,
            reason: None,
            target_profile_directory: None,
            profile_directory: None,
            app_version: None,
        }
    }

    pub fn failure(error: impl Into<String>) -> Self {
        Self {
            ok: false,
            error: Some(error.into()),
            ..Self::success()
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RouteOutcome {
    pub opened: bool,
    pub target_profile_directory: Option<String>,
    pub reason: String,
}
