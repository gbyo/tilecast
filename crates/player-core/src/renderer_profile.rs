//! Separate installed-release and live-session support; no transport or host names.
use std::collections::{BTreeMap, BTreeSet};

use player_types::bounded::ShortToken;

const MAX_ENTRIES: usize = 256;

/// Existing capability namespaces remain separate even when identifiers overlap.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RendererSupport {
    features: BTreeSet<ShortToken>,
    presentation_schemas: BTreeSet<u32>,
    declarative: BTreeMap<ShortToken, u32>,
    widget_components: BTreeMap<ShortToken, u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum RendererProfileError {
    #[error("renderer profile exceeds its bound")]
    TooLarge,
    #[error("renderer profile has a zero version")]
    ZeroVersion,
}

impl RendererSupport {
    /// Construct a checked profile from host-provided facts. An absent namespace
    /// is empty, not inherited from the installed release.
    pub fn new(
        features: BTreeSet<ShortToken>,
        presentation_schemas: BTreeSet<u32>,
        declarative: BTreeMap<ShortToken, u32>,
        widget_components: BTreeMap<ShortToken, u32>,
    ) -> Result<Self, RendererProfileError> {
        if features.len() > MAX_ENTRIES
            || presentation_schemas.len() > MAX_ENTRIES
            || declarative.len() > MAX_ENTRIES
            || widget_components.len() > MAX_ENTRIES
        {
            return Err(RendererProfileError::TooLarge);
        }
        if presentation_schemas.contains(&0)
            || declarative.values().chain(widget_components.values()).any(|version| *version == 0)
        {
            return Err(RendererProfileError::ZeroVersion);
        }
        Ok(Self { features, presentation_schemas, declarative, widget_components })
    }

    pub fn supports_feature(&self, feature: &str) -> bool {
        self.features.iter().any(|entry| entry.as_str() == feature)
    }

    fn supports(&self, requirement: &RendererRequirement) -> bool {
        match requirement {
            RendererRequirement::Feature(name) => self.features.contains(name),
            RendererRequirement::PresentationSchema(version) => self.presentation_schemas.contains(version),
            RendererRequirement::Declarative { name, version } => {
                *version > 0 && self.declarative.get(name).is_some_and(|offered| offered >= version)
            }
            RendererRequirement::WidgetComponent { name, version } => {
                *version > 0 && self.widget_components.get(name).is_some_and(|offered| offered >= version)
            }
        }
    }
}

/// Requirements belong to their existing contract namespace.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RendererRequirement {
    Feature(ShortToken),
    PresentationSchema(u32),
    Declarative { name: ShortToken, version: u32 },
    WidgetComponent { name: ShortToken, version: u32 },
}

/// Support declared by the installed release, used before preparation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PackagedRendererProfile(pub RendererSupport);

/// Support actually advertised by the current connection, used before activation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConnectedRendererProfile(pub RendererSupport);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RendererProfileMismatch {
    Packaged,
    Connected,
}

impl PackagedRendererProfile {
    /// The installed release's support as a stable JSON document: sorted
    /// lists and maps in the four contract namespaces. Hosts compare it with
    /// the committed cross-player snapshot that the support matrix is
    /// generated from, so the documentation cannot drift from the code.
    pub fn describe(&self) -> serde_json::Value {
        let support = &self.0;
        let table = |entries: &BTreeMap<ShortToken, u32>| {
            entries
                .iter()
                .map(|(name, version)| (name.as_str().to_owned(), serde_json::Value::from(*version)))
                .collect::<serde_json::Map<_, _>>()
        };
        serde_json::json!({
            "features": support.features.iter().map(ShortToken::as_str).collect::<Vec<_>>(),
            "presentationSchemas": support.presentation_schemas.iter().copied().collect::<Vec<_>>(),
            "declarativeCapabilities": table(&support.declarative),
            "widgetComponents": table(&support.widget_components),
        })
    }

    pub fn check(&self, requirement: &RendererRequirement) -> Result<(), RendererProfileMismatch> {
        self.0.supports(requirement).then_some(()).ok_or(RendererProfileMismatch::Packaged)
    }

    /// Both checks are required; a live process cannot extend release support,
    /// and release metadata cannot substitute for an actual advertisement.
    pub fn check_connected(
        &self,
        connected: &ConnectedRendererProfile,
        requirement: &RendererRequirement,
    ) -> Result<(), RendererProfileMismatch> {
        self.check(requirement)?;
        connected.check(requirement)
    }
}

impl ConnectedRendererProfile {
    pub fn check(&self, requirement: &RendererRequirement) -> Result<(), RendererProfileMismatch> {
        self.0.supports(requirement).then_some(()).ok_or(RendererProfileMismatch::Connected)
    }

    /// The advertised presentation schemas, ascending. Hosts report
    /// these so the server negotiates only what the live renderer
    /// proved it can show.
    pub fn presentation_schemas(&self) -> Vec<u32> {
        self.0.presentation_schemas.iter().copied().collect()
    }

    /// The advertised declarative capabilities, by name. Hosts merge
    /// these with [`Self::widget_components`] for the heartbeat's
    /// single capability table.
    pub fn declarative_capabilities(&self) -> Vec<(String, u32)> {
        self.0.declarative.iter().map(|(name, version)| (name.as_str().to_owned(), *version)).collect()
    }

    /// The advertised Widget component capabilities, by name.
    pub fn widget_components(&self) -> Vec<(String, u32)> {
        self.0.widget_components.iter().map(|(name, version)| (name.as_str().to_owned(), *version)).collect()
    }

    /// This connection's support inside the installed release. A live
    /// process cannot extend release support, so anything the release does
    /// not ship is dropped, and a capability version above the release's is
    /// lowered to the release's version. This is what a host advertises.
    pub fn within(&self, packaged: &PackagedRendererProfile) -> Self {
        let clip = |live: &BTreeMap<ShortToken, u32>, release: &BTreeMap<ShortToken, u32>| {
            live.iter()
                .filter_map(|(name, version)| release.get(name).map(|ceiling| (name.clone(), (*version).min(*ceiling))))
                .collect()
        };
        let release = &packaged.0;
        Self(RendererSupport {
            features: self.0.features.intersection(&release.features).cloned().collect(),
            presentation_schemas: self
                .0
                .presentation_schemas
                .intersection(&release.presentation_schemas)
                .copied()
                .collect(),
            declarative: clip(&self.0.declarative, &release.declarative),
            widget_components: clip(&self.0.widget_components, &release.widget_components),
        })
    }

    /// The heartbeat's single capability table: the declarative
    /// capabilities with the Widget components on top of them. `web.remote`
    /// is not in it, because the heartbeat reports remote web as
    /// `webRuntimeVersion`.
    pub fn capability_table(&self) -> BTreeMap<String, u32> {
        self.0
            .declarative
            .iter()
            .chain(&self.0.widget_components)
            .filter(|(name, _)| name.as_str() != WEB_REMOTE_CAPABILITY)
            .map(|(name, version)| (name.as_str().to_owned(), *version))
            .collect()
    }

    /// The `web.remote` version this connection supports, if any.
    pub fn web_remote_version(&self) -> Option<u32> {
        self.0.declarative.iter().find(|(name, _)| name.as_str() == WEB_REMOTE_CAPABILITY).map(|(_, version)| *version)
    }
}

/// The declarative capability of remote web in an isolated helper or view.
pub const WEB_REMOTE_CAPABILITY: &str = "web.remote";

#[cfg(test)]
mod tests {
    use super::*;

    fn name() -> ShortToken {
        ShortToken::new("widget.tilecast.clock").unwrap()
    }

    fn support(version: u32) -> RendererSupport {
        RendererSupport::new(
            BTreeSet::from([ShortToken::new("render-tree-v1").unwrap()]),
            BTreeSet::from([2]),
            BTreeMap::new(),
            BTreeMap::from([(name(), version)]),
        )
        .unwrap()
    }

    #[test]
    fn release_and_session_are_checked_independently() {
        let requirement = RendererRequirement::WidgetComponent { name: name(), version: 2 };
        let packaged = PackagedRendererProfile(support(2));
        let old = ConnectedRendererProfile(support(1));
        assert_eq!(packaged.check_connected(&old, &requirement), Err(RendererProfileMismatch::Connected));
        let current = ConnectedRendererProfile(support(2));
        assert_eq!(packaged.check_connected(&current, &requirement), Ok(()));
        assert_eq!(
            PackagedRendererProfile(support(1)).check_connected(&current, &requirement),
            Err(RendererProfileMismatch::Packaged)
        );
        assert_eq!(
            packaged.check_connected(&ConnectedRendererProfile(RendererSupport::default()), &requirement),
            Err(RendererProfileMismatch::Connected)
        );
    }

    #[test]
    fn release_description_is_sorted_and_keeps_namespaces_apart() {
        let packaged = PackagedRendererProfile(
            RendererSupport::new(
                BTreeSet::from([ShortToken::new("video").unwrap(), ShortToken::new("image").unwrap()]),
                BTreeSet::from([2, 1]),
                BTreeMap::from([(ShortToken::new("content.text").unwrap(), 1)]),
                BTreeMap::from([(name(), 2)]),
            )
            .unwrap(),
        );
        assert_eq!(
            packaged.describe(),
            serde_json::json!({
                "features": ["image", "video"],
                "presentationSchemas": [1, 2],
                "declarativeCapabilities": {"content.text": 1},
                "widgetComponents": {"widget.tilecast.clock": 2},
            })
        );
    }

    #[test]
    fn namespaces_and_schema_versions_are_not_interchangeable() {
        let packaged = PackagedRendererProfile(support(2));
        assert!(packaged.check(&RendererRequirement::Declarative { name: name(), version: 1 }).is_err());
        assert!(packaged.check(&RendererRequirement::PresentationSchema(1)).is_err());
        assert!(packaged.check(&RendererRequirement::PresentationSchema(2)).is_ok());
        assert!(packaged.check(&RendererRequirement::WidgetComponent { name: name(), version: 0 }).is_err());
    }

    #[test]
    fn bounds_and_zero_versions_are_checked_at_construction() {
        assert_eq!(
            RendererSupport::new(BTreeSet::new(), BTreeSet::from([0]), BTreeMap::new(), BTreeMap::new()),
            Err(RendererProfileError::ZeroVersion)
        );
        assert_eq!(
            RendererSupport::new(BTreeSet::new(), (1..=257).collect(), BTreeMap::new(), BTreeMap::new()),
            Err(RendererProfileError::TooLarge)
        );
    }

    #[test]
    fn advertised_support_stays_inside_the_release() {
        let token = |name: &str| ShortToken::new(name).unwrap();
        let release = PackagedRendererProfile(
            RendererSupport::new(
                BTreeSet::from([token("image"), token("video")]),
                BTreeSet::from([1, 2]),
                BTreeMap::from([(token("content.text"), 1), (token("web.remote"), 3)]),
                BTreeMap::from([(name(), 2)]),
            )
            .unwrap(),
        );
        let live = ConnectedRendererProfile(
            RendererSupport::new(
                BTreeSet::from([token("image"), token("youtube")]),
                BTreeSet::from([1, 2, 99]),
                BTreeMap::from([(token("content.text"), 4), (token("web.remote"), 3), (token("future"), 1)]),
                BTreeMap::from([(name(), 1)]),
            )
            .unwrap(),
        );
        let advertised = live.within(&release);
        assert!(advertised.0.supports_feature("image") && !advertised.0.supports_feature("youtube"));
        assert_eq!(advertised.presentation_schemas(), vec![1, 2]);
        // A newer live version is lowered to the release; an older one stays.
        assert_eq!(advertised.declarative_capabilities(), vec![("content.text".into(), 1), ("web.remote".into(), 3)]);
        assert_eq!(advertised.widget_components(), vec![(name().as_str().to_owned(), 1)]);
        // The heartbeat reports remote web on its own.
        assert_eq!(
            advertised.capability_table(),
            BTreeMap::from([("content.text".to_owned(), 1), (name().as_str().to_owned(), 1)])
        );
        assert_eq!(advertised.web_remote_version(), Some(3));
        assert_eq!(ConnectedRendererProfile(RendererSupport::default()).web_remote_version(), None);
    }
}
