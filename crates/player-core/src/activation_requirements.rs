//! What a projected presentation needs from the renderer, as the explicit
//! requirements every native host attaches to an activation. The renderer
//! never infers them from item content or provider names.

use player_types::bounded::ShortToken;
use serde_json::Value;

use crate::{MAX_RENDERER_REQUIREMENTS, RendererRequirement};

/// A projected presentation or its projection manifest states a
/// requirement that is not a valid contract token or version, or states
/// more requirements than an activation can carry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
#[error("invalid renderer requirements")]
pub struct InvalidRendererRequirements;

/// The renderer features one item kind needs.
fn item_features(kind: &str) -> &'static [&'static str] {
    match kind {
        "image" => &["image"],
        "video" => &["video"],
        "website" => &["website", "remote-web-v1"],
        "widget" => &["render-tree-v1"],
        "layout" => &["layout-v1"],
        "youtube" => &["youtube", "remote-web-v1"],
        _ => &[],
    }
}

/// The remote web features a Widget needs, from its server-compiled
/// presentation and provider.
fn widget_features(widget: &Value) -> &'static [&'static str] {
    if widget.get("provider").and_then(Value::as_str) == Some("youtube") {
        &["remote-web-v1", "youtube"]
    } else if widget.get("presentation").and_then(|presentation| presentation.get("kind")).and_then(Value::as_str)
        == Some("web")
    {
        &["remote-web-v1", "website"]
    } else {
        &[]
    }
}

struct Requirements(Vec<RendererRequirement>);

impl Requirements {
    fn push(&mut self, requirement: RendererRequirement) -> Result<(), InvalidRendererRequirements> {
        if !self.0.contains(&requirement) {
            self.0.push(requirement);
        }
        if self.0.len() > MAX_RENDERER_REQUIREMENTS {
            return Err(InvalidRendererRequirements);
        }
        Ok(())
    }

    fn feature(&mut self, name: &str) -> Result<(), InvalidRendererRequirements> {
        self.push(RendererRequirement::Feature(ShortToken::new(name).map_err(|_| InvalidRendererRequirements)?))
    }
}

/// The Widget asset ids the playing items show: directly, or through the
/// placements of a Layout they show.
fn referenced_widgets<'a>(items: &'a [Value], layouts: &'a [Value]) -> Vec<&'a str> {
    let mut referenced = Vec::new();
    for item in items {
        if let Some(id) = item.get("widget").and_then(|widget| widget.get("widgetAssetId")).and_then(Value::as_str) {
            referenced.push(id);
        }
        let Some(layout_id) = item.get("layout").and_then(|layout| layout.get("layoutId")).and_then(Value::as_str)
        else {
            continue;
        };
        let placements = layouts
            .iter()
            .find(|layout| layout.get("id").and_then(Value::as_str) == Some(layout_id))
            .and_then(|layout| layout.get("document"))
            .and_then(|document| document.get("placements"))
            .and_then(Value::as_array);
        for placement in placements.into_iter().flatten() {
            if placement.get("type").and_then(Value::as_str) == Some("widget")
                && let Some(id) = placement.get("widgetId").and_then(Value::as_str)
            {
                referenced.push(id);
            }
        }
    }
    referenced
}

/// Every requirement of a projected `presentation` (the Runtime document a
/// host activates), with the Widget and Layout presentations of its
/// projection `manifest`:
///
/// - `status-surfaces-v1` for every surface;
/// - the features of each item kind, of each referenced remote web or
///   YouTube Widget, and of the presentation's explicit `requires` list;
/// - `synchronized-playback-v1` for a synchronized presentation, and
///   `span-viewport-v1` for a presentation with a viewport;
/// - the presentation schema and the declarative and Widget component
///   capabilities of each Widget and Layout presentation in the manifest.
///
/// Requirements keep their first position, so the result is the same on
/// every host for the same documents.
pub fn presentation_requirements(
    presentation: &Value,
    manifest: Option<&Value>,
) -> Result<Vec<RendererRequirement>, InvalidRendererRequirements> {
    let mut requirements = Requirements(Vec::new());
    requirements.feature("status-surfaces-v1")?;
    let items = presentation.get("items").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
    for item in items {
        for feature in item_features(item.get("kind").and_then(Value::as_str).unwrap_or("")) {
            requirements.feature(feature)?;
        }
    }
    for feature in presentation.get("requires").and_then(Value::as_array).into_iter().flatten() {
        requirements.feature(feature.as_str().ok_or(InvalidRendererRequirements)?)?;
    }
    if presentation.get("synchronized").and_then(Value::as_bool) == Some(true) {
        requirements.feature("synchronized-playback-v1")?;
    }
    let has_viewport = |value: &Value| value.get("viewport").is_some_and(|viewport| !viewport.is_null());
    if has_viewport(presentation) || items.iter().any(has_viewport) {
        requirements.feature("span-viewport-v1")?;
    }
    let Some(manifest) = manifest else { return Ok(requirements.0) };
    let widgets = manifest.get("widgets").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
    let layouts = manifest.get("layouts").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
    let referenced = referenced_widgets(items, layouts);
    for widget in widgets {
        if widget.get("assetId").and_then(Value::as_str).is_some_and(|id| referenced.contains(&id)) {
            for feature in widget_features(widget) {
                requirements.feature(feature)?;
            }
        }
    }
    let presentations = widgets
        .iter()
        .filter_map(|widget| widget.get("presentation").filter(|value| !value.is_null()))
        .chain(layouts.iter().filter_map(|layout| layout.get("document")));
    for document in presentations {
        let version = document
            .get("schemaVersion")
            .and_then(Value::as_u64)
            .and_then(|version| u32::try_from(version).ok())
            .filter(|version| *version > 0)
            .ok_or(InvalidRendererRequirements)?;
        requirements.push(RendererRequirement::PresentationSchema(version))?;
        let Some(required) = document.get("requiredCapabilities") else { continue };
        for (name, version) in required.as_object().ok_or(InvalidRendererRequirements)? {
            let name = ShortToken::new(name).map_err(|_| InvalidRendererRequirements)?;
            let version = version
                .as_u64()
                .and_then(|version| u32::try_from(version).ok())
                .filter(|version| *version > 0)
                .ok_or(InvalidRendererRequirements)?;
            requirements.push(if name.as_str().starts_with("widget.") {
                RendererRequirement::WidgetComponent { name, version }
            } else {
                RendererRequirement::Declarative { name, version }
            })?;
        }
    }
    Ok(requirements.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn feature(name: &str) -> RendererRequirement {
        RendererRequirement::Feature(ShortToken::new(name).unwrap())
    }

    #[test]
    fn every_surface_needs_the_status_vocabulary() {
        let requirements = presentation_requirements(&json!({"state": "idle"}), None).unwrap();
        assert_eq!(requirements, vec![feature("status-surfaces-v1")]);
    }

    #[test]
    fn items_explicit_features_sync_and_span_become_features() {
        let presentation = json!({
            "state": "playing",
            "synchronized": true,
            "requires": ["span-viewport-v1"],
            "items": [
                {"id": "a", "kind": "image"},
                {"id": "b", "kind": "website", "viewport": null},
                {"id": "c", "kind": "video", "viewport": {"x": 0}},
            ],
        });
        let requirements = presentation_requirements(&presentation, None).unwrap();
        assert_eq!(
            requirements,
            [
                "status-surfaces-v1",
                "image",
                "website",
                "remote-web-v1",
                "video",
                "span-viewport-v1",
                "synchronized-playback-v1"
            ]
            .map(feature)
        );
    }

    #[test]
    fn only_referenced_remote_widgets_need_remote_web() {
        let manifest = json!({
            "widgets": [
                {"assetId": "w-web", "presentation": {"kind": "web", "schemaVersion": 1}},
                {"assetId": "w-yt", "provider": "youtube", "presentation": null},
                {"assetId": "w-unused", "provider": "youtube"},
            ],
            "layouts": [
                {"id": "l1", "document": {"schemaVersion": 2, "placements": [{"type": "widget", "widgetId": "w-yt"}]}},
            ],
        });
        let presentation = json!({
            "state": "playing",
            "items": [
                {"id": "a", "kind": "widget", "widget": {"widgetAssetId": "w-web"}},
                {"id": "b", "kind": "layout", "layout": {"layoutId": "l1"}},
            ],
        });
        let requirements = presentation_requirements(&presentation, Some(&manifest)).unwrap();
        assert_eq!(
            requirements,
            vec![
                feature("status-surfaces-v1"),
                feature("render-tree-v1"),
                feature("layout-v1"),
                feature("remote-web-v1"),
                feature("website"),
                feature("youtube"),
                RendererRequirement::PresentationSchema(1),
                RendererRequirement::PresentationSchema(2),
            ]
        );
    }

    #[test]
    fn capabilities_keep_their_namespaces() {
        let manifest = json!({"widgets": [{"assetId": "w", "presentation": {
            "schemaVersion": 3,
            "requiredCapabilities": {"widget.tilecast.clock": 2, "content.text": 1},
        }}]});
        let requirements = presentation_requirements(&json!({}), Some(&manifest)).unwrap();
        assert!(requirements.contains(&RendererRequirement::WidgetComponent {
            name: ShortToken::new("widget.tilecast.clock").unwrap(),
            version: 2,
        }));
        assert!(requirements.contains(&RendererRequirement::Declarative {
            name: ShortToken::new("content.text").unwrap(),
            version: 1,
        }));
    }

    #[test]
    fn malformed_requirements_refuse_the_activation() {
        let bad_schema = json!({"widgets": [{"presentation": {"schemaVersion": 0}}]});
        let bad_version = json!({"layouts": [{"document": {"schemaVersion": 1, "requiredCapabilities": {"x": 0}}}]});
        let bad_table = json!({"layouts": [{"document": {"schemaVersion": 1, "requiredCapabilities": []}}]});
        for manifest in [bad_schema, bad_version, bad_table] {
            assert_eq!(presentation_requirements(&json!({}), Some(&manifest)), Err(InvalidRendererRequirements));
        }
        assert_eq!(presentation_requirements(&json!({"requires": [1]}), None), Err(InvalidRendererRequirements));
        let many: serde_json::Map<String, Value> =
            (0..=MAX_RENDERER_REQUIREMENTS).map(|index| (format!("c{index}"), json!(1))).collect();
        let manifest = json!({"layouts": [{"document": {"schemaVersion": 1, "requiredCapabilities": many}}]});
        assert_eq!(presentation_requirements(&json!({}), Some(&manifest)), Err(InvalidRendererRequirements));
    }
}
