use crate::{MatchType, RouteRule, RouterConfig};
use url::Url;

pub fn is_supported_web_url(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
}

pub fn matches_rule(rule: &RouteRule, url: &Url) -> bool {
    if !rule.enabled || !is_supported_web_url(url) {
        return false;
    }
    let pattern = rule.pattern.trim();
    if pattern.is_empty() {
        return false;
    }
    match rule.match_type {
        MatchType::Contains => url
            .as_str()
            .to_lowercase()
            .contains(&pattern.to_lowercase()),
        MatchType::Equals => Url::parse(pattern)
            .is_ok_and(|value| is_supported_web_url(&value) && value.as_str() == url.as_str()),
    }
}

pub fn find_matching_rule<'a>(url: &Url, config: &'a RouterConfig) -> Option<&'a RouteRule> {
    config
        .enabled
        .then(|| config.rules.iter().find(|rule| matches_rule(rule, url)))
        .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;
    use uuid::Uuid;

    #[derive(Deserialize)]
    struct Fixture {
        rules: Vec<RouteRule>,
        cases: Vec<Case>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Case {
        url: String,
        expected_rule_id: Option<Uuid>,
    }

    #[test]
    fn shared_matching_fixtures() {
        let fixture: Fixture =
            serde_json::from_slice(include_bytes!("../../../fixtures/matching.json")).unwrap();
        let config = RouterConfig {
            rules: fixture.rules,
            ..RouterConfig::default()
        };
        for case in fixture.cases {
            let url = Url::parse(&case.url).unwrap();
            assert_eq!(
                find_matching_rule(&url, &config).map(|rule| rule.id),
                case.expected_rule_id,
                "{}",
                case.url
            );
        }
    }
}
