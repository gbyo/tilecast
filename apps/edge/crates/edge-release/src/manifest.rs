//! The signed release manifest (M7).
//!
//! A release is a directory tree plus `tilecast-edge-release.json`, which
//! lists every file with its size, SHA-256 and mode, and
//! `tilecast-edge-release.json.sig`, a detached Ed25519 signature over the
//! exact bytes of the JSON. This is the signing model of the Linux Player
//! update manifest (`scripts/build-linux-player-release.sh`): the same key,
//! the same `openssl pkeyutl -sign -rawin` step and base64 signature. The
//! `product` field is `tilecast-edge`, so a Linux Player manifest can never
//! be accepted as an Edge release.

use std::collections::BTreeSet;
use std::io::Read as _;
use std::os::unix::fs::MetadataExt as _;
use std::path::Path;

use base64::Engine as _;
use serde::Deserialize;
use sha2::{Digest as _, Sha256};

/// Tilecast's public Ed25519 release-signing key: the key the server trusts
/// for Player update manifests (`apps/server/internal/config/trusted_update_key.go`).
pub const DEFAULT_PUBLIC_KEY: &str = "pqsc4g9DNHwgHYeiqhbmjV9IFzkNPBy/WUbBRij4zdk=";
/// A root-owned override for custom builds, like the server's
/// `TILECAST_UPDATE_MANIFEST_PUBLIC_KEY`.
pub const KEY_OVERRIDE_FILE: &str = "/etc/tilecast-edge/release-signing-key";
pub const MANIFEST_NAME: &str = "tilecast-edge-release.json";
pub const SIGNATURE_NAME: &str = "tilecast-edge-release.json.sig";
pub const PRODUCT: &str = "tilecast-edge";
pub const SBOM_PATH: &str = "share/doc/tilecast-edge/sbom.cdx.json";

pub const MAX_MANIFEST_BYTES: u64 = 1024 * 1024;
pub const MAX_SIGNATURE_BYTES: u64 = player_release::MAX_SIGNATURE_BYTES as u64;
pub const MAX_FILES: usize = 8192;
pub const MAX_FILE_BYTES: u64 = 1024 * 1024 * 1024;
pub const MAX_TOTAL_BYTES: u64 = 4 * 1024 * 1024 * 1024;

/// Files every release must carry, because the installers start or install
/// them by these fixed names.
pub const REQUIRED_FILES: &[&str] = &[
    "bin/tilecastd",
    "bin/tilecastctl",
    "bin/tilecast-renderer-wpe",
    "bin/tilecast-web-renderer-wpe",
    "bin/tilecast-edge-migrate",
    "bin/tilecast-edge-update",
    "bin/tilecast-session-bridge",
    "lib/gstreamer-1.0/libgsttcmedia.so",
    "share/tilecast/renderer-web/index.html",
    "share/tilecast/selftest/fixture.json",
    SBOM_PATH,
    "packaging/sysusers.d/tilecast-edge.conf",
    "packaging/tmpfiles.d/tilecast-edge.conf",
    "packaging/udev/70-tilecast-display.rules",
    "packaging/modules-load.d/tilecast-edge.conf",
];

/// The path unit starts the session bridge while the daemon's socket exists.
pub const REQUIRED_USER_UNITS: &[&str] = &["tilecast-session-bridge.service", "tilecast-session-bridge.path"];
pub const USER_UNIT_ENABLED: &str = "tilecast-session-bridge.path";

/// The core lifecycle units. Additional units can be installed from a signed
/// manifest without making them mandatory in older releases.
pub const REQUIRED_UNITS: &[&str] = &[
    "tilecast-edge.service",
    "tilecast-renderer.service",
    "tilecast-web-renderer.service",
    "tilecast-edge-migrate.service",
    "tilecast-edge-migrate-recover.service",
    "tilecast-edge-selftest.service",
    "tilecast-renderer-selftest.service",
    "tilecast-renderer-probe.service",
    "tilecast-edge-compat.service",
    "tilecast-edge-import.service",
    "tilecast-edge-update.service",
    "tilecast-edge-update.socket",
];

pub const MAX_SYSTEM_FILE_BYTES: u64 = 256 * 1024;
pub const SYSTEM_UNITS_DIR: &str = "packaging/systemd";
pub const USER_UNITS_DIR: &str = "packaging/systemd-user";
pub(crate) const DESKTOP_UNITS_DIR: &str = "share/tilecast/desktop";
pub(crate) const DESKTOP_UNITS: &[&str] = &[
    "share/tilecast/desktop/tilecast-renderer.service",
    "share/tilecast/desktop/tilecast-renderer.socket",
    "share/tilecast/desktop/tilecast-wayland-connector.service",
];
pub(crate) const DESKTOP_PROBE_DIR: &str = "share/tilecast/desktop-probe";
pub(crate) const DESKTOP_PROBE_UNITS: &[&str] = &[
    "share/tilecast/desktop-probe/tilecast-renderer-wayland-probe.service",
    "share/tilecast/desktop-probe/tilecast-renderer-wayland-probe.socket",
];
pub(crate) const DESKTOP_CONNECTOR: &str = "bin/tilecast-wayland-connector";

fn valid_unit_name(name: &str) -> bool {
    let Some((stem, kind)) = name.rsplit_once('.') else { return false };
    let Some(suffix) = stem.strip_prefix("tilecast-") else { return false };
    !stem.starts_with("tilecast-edge-update-guard")
        && suffix
            .split('-')
            .all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit()))
        && matches!(kind, "service" | "socket" | "path" | "timer" | "target")
}

#[cfg(feature = "install")]
pub(crate) fn is_packaged_system_file(path: &str) -> bool {
    path.starts_with("packaging/") || is_desktop_unit_path(path)
}

fn is_desktop_unit_path(path: &str) -> bool {
    [DESKTOP_UNITS_DIR, DESKTOP_PROBE_DIR]
        .iter()
        .any(|dir| path.strip_prefix(dir).is_some_and(|rest| rest.is_empty() || rest.starts_with('/')))
}

fn validate_system_file(file: &ReleaseFile) -> Result<(), ReleaseError> {
    if is_desktop_unit_path(&file.path) {
        if !(DESKTOP_UNITS.contains(&file.path.as_str()) || DESKTOP_PROBE_UNITS.contains(&file.path.as_str()))
            || file.size > MAX_SYSTEM_FILE_BYTES
            || file.mode != "0644"
        {
            return Err(ReleaseError::Invalid("invalid packaged desktop unit"));
        }
        return Ok(());
    }
    let Some(path) = file.path.strip_prefix("packaging/") else {
        return if file.path == "packaging" { Err(ReleaseError::Invalid("invalid system file path")) } else { Ok(()) };
    };
    let valid = match path.split_once('/') {
        Some(
            (
                "systemd",
                "tilecast-renderer.socket"
                | "tilecast-renderer-wayland-probe.service"
                | "tilecast-renderer-wayland-probe.socket",
            )
            | ("systemd-user", "tilecast-wayland-connector.service"),
        ) => false,
        Some(("systemd" | "systemd-user", name)) => valid_unit_name(name),
        _ => matches!(
            path,
            "sysusers.d/tilecast-edge.conf"
                | "tmpfiles.d/tilecast-edge.conf"
                | "udev/70-tilecast-display.rules"
                | "modules-load.d/tilecast-edge.conf"
        ),
    };
    if !valid || file.size > MAX_SYSTEM_FILE_BYTES || file.mode != "0644" {
        return Err(ReleaseError::Invalid("invalid packaged system file"));
    }
    Ok(())
}

#[derive(Debug, thiserror::Error)]
pub enum ReleaseError {
    #[error("release I/O: {0}")]
    Io(#[from] std::io::Error),
    #[error("the release manifest is missing or too large")]
    MissingManifest,
    #[error("the release signature is missing or malformed")]
    MissingSignature,
    #[error("the release signature does not verify with the trusted key")]
    BadSignature,
    #[error("the trusted key override is not a root-owned, private Ed25519 key")]
    BadKey,
    #[error("the release manifest is invalid: {0}")]
    Invalid(&'static str),
    #[error("the desktop installation profile is invalid: {0}")]
    DesktopProfile(&'static str),
    #[error("this release is for {0}, not this machine")]
    WrongArchitecture(String),
    #[error("release file {0} is missing, linked or the wrong size")]
    FileUnavailable(String),
    #[error("release file {0} does not match its signed digest")]
    DigestMismatch(String),
    #[error("the installed release {0} does not match its signed manifest")]
    InstalledCorrupt(String),
    #[error("the release archive does not match its update envelope: {0}")]
    ArchiveMismatch(&'static str),
    #[error("the release archive is malformed: {0}")]
    ArchiveInvalid(&'static str),
    #[error("not enough free space: {0}")]
    InsufficientSpace(&'static str),
    #[error("release {0} is not installed")]
    NotInstalled(String),
}

impl ReleaseError {
    pub fn reason_code(&self) -> &'static str {
        match self {
            Self::Io(_) => "release_io_error",
            Self::MissingManifest => "release_manifest_missing",
            Self::MissingSignature => "release_signature_missing",
            Self::BadSignature => "release_signature_invalid",
            Self::BadKey => "release_key_invalid",
            Self::Invalid(_) => "release_manifest_invalid",
            Self::DesktopProfile(_) => "desktop_profile_invalid",
            Self::WrongArchitecture(_) => "release_wrong_architecture",
            Self::FileUnavailable(_) => "release_file_unavailable",
            Self::DigestMismatch(_) => "release_digest_mismatch",
            Self::InstalledCorrupt(_) => "installed_release_corrupt",
            Self::ArchiveMismatch(_) => "release_archive_mismatch",
            Self::ArchiveInvalid(_) => "release_archive_invalid",
            Self::InsufficientSpace(_) => "insufficient_disk",
            Self::NotInstalled(_) => "release_not_installed",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReleaseManifest {
    pub schema_version: u32,
    pub product: String,
    pub platform: String,
    pub arch: String,
    pub version_name: String,
    pub version_code: u64,
    /// Old releases omit the prerequisite so the fixed-list helper can
    /// accept a bootstrap release.
    #[serde(default)]
    pub minimum_updater_version: Option<String>,
    /// The WPE WebKit build that the release carries and was qualified with.
    pub wpe_webkit_version: String,
    /// The distribution whose system libraries the release was built against.
    pub base_distribution: String,
    pub files: Vec<ReleaseFile>,
}

impl ReleaseManifest {
    pub fn file(&self, path: &str) -> Option<&ReleaseFile> {
        self.files.iter().find(|file| file.path == path)
    }

    pub fn total_bytes(&self) -> u64 {
        self.files.iter().map(|file| file.size).fold(0u64, u64::saturating_add)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReleaseFile {
    pub path: String,
    pub sha256: String,
    pub size: u64,
    /// `0644` or `0755`.
    pub mode: String,
}

impl ReleaseFile {
    pub fn mode_bits(&self) -> u32 {
        if self.mode == "0755" { 0o755 } else { 0o644 }
    }
}

/// A manifest whose signature verified, with the digest of its bytes.
#[derive(Debug, Clone)]
pub struct VerifiedRelease {
    pub manifest: ReleaseManifest,
    pub manifest_sha256: String,
    pub manifest_bytes: Vec<u8>,
    pub signature_bytes: Vec<u8>,
}

/// Loads the trusted key: the root-owned override if it exists, otherwise
/// the compiled-in key.
pub fn trusted_key(override_file: &Path) -> Result<[u8; 32], ReleaseError> {
    let text = match edge_platform::fs::open_regular(override_file, 1024)? {
        None if !override_file.exists() => DEFAULT_PUBLIC_KEY.to_owned(),
        None => return Err(ReleaseError::BadKey),
        Some((mut file, _)) => {
            let metadata = file.metadata()?;
            if metadata.uid() != 0 || metadata.mode() & 0o022 != 0 {
                return Err(ReleaseError::BadKey);
            }
            let mut text = String::new();
            file.read_to_string(&mut text).map_err(|_| ReleaseError::BadKey)?;
            text
        }
    };
    decode_key(text.trim())
}

pub fn decode_key(text: &str) -> Result<[u8; 32], ReleaseError> {
    base64::engine::general_purpose::STANDARD
        .decode(text)
        .ok()
        .and_then(|bytes| <[u8; 32]>::try_from(bytes.as_slice()).ok())
        .ok_or(ReleaseError::BadKey)
}

/// Verifies the detached signature required by the pinned version policy.
pub fn verify_signature(bytes: &[u8], signature: &[u8], version_code: u64, key: &[u8; 32]) -> Result<(), ReleaseError> {
    player_release::verify(bytes, signature, version_code, key).map_err(|error| match error {
        player_release::SignatureError::InvalidPolicy => ReleaseError::BadKey,
        player_release::SignatureError::Malformed => ReleaseError::MissingSignature,
        player_release::SignatureError::Invalid => ReleaseError::BadSignature,
    })
}

/// Reads and verifies the manifest in `dir` with `key`.
pub fn verify_manifest(dir: &Path, key: &[u8; 32]) -> Result<VerifiedRelease, ReleaseError> {
    let manifest_bytes = edge_platform::fs::read_regular(&dir.join(MANIFEST_NAME), MAX_MANIFEST_BYTES)?
        .ok_or(ReleaseError::MissingManifest)?;
    let signature_bytes = edge_platform::fs::read_regular(&dir.join(SIGNATURE_NAME), MAX_SIGNATURE_BYTES)?
        .ok_or(ReleaseError::MissingSignature)?;
    verify_manifest_bytes(manifest_bytes, signature_bytes, key)
}

/// Parses the bounded manifest and verifies it before trusting its fields.
pub fn verify_manifest_bytes(
    manifest_bytes: Vec<u8>,
    signature_bytes: Vec<u8>,
    key: &[u8; 32],
) -> Result<VerifiedRelease, ReleaseError> {
    if manifest_bytes.len() as u64 > MAX_MANIFEST_BYTES {
        return Err(ReleaseError::MissingManifest);
    }
    if signature_bytes.len() as u64 > MAX_SIGNATURE_BYTES {
        return Err(ReleaseError::MissingSignature);
    }
    let manifest: ReleaseManifest =
        serde_json::from_slice(&manifest_bytes).map_err(|_| ReleaseError::Invalid("not a release manifest"))?;
    verify_signature(&manifest_bytes, &signature_bytes, manifest.version_code, key)?;
    validate(&manifest)?;
    let manifest_sha256 = hex(&Sha256::digest(&manifest_bytes));
    Ok(VerifiedRelease { manifest, manifest_sha256, manifest_bytes, signature_bytes })
}

fn validate(manifest: &ReleaseManifest) -> Result<(), ReleaseError> {
    if manifest.schema_version != 1 {
        return Err(ReleaseError::Invalid("unsupported schema version"));
    }
    if manifest.product != PRODUCT || manifest.platform != "linux" {
        return Err(ReleaseError::Invalid("not a Tilecast Edge release"));
    }
    if manifest.arch != std::env::consts::ARCH {
        return Err(ReleaseError::WrongArchitecture(manifest.arch.chars().take(32).collect()));
    }
    if !is_version_name(&manifest.version_name) || manifest.version_code == 0 {
        return Err(ReleaseError::Invalid("invalid version"));
    }
    validate_updater_floor(manifest.minimum_updater_version.as_deref(), manifest.version_code)?;
    if manifest.files.is_empty() || manifest.files.len() > MAX_FILES {
        return Err(ReleaseError::Invalid("file count out of range"));
    }
    let mut paths = BTreeSet::new();
    let mut total = 0u64;
    for file in &manifest.files {
        if !is_release_path(&file.path)
            || matches!(file.path.as_str(), MANIFEST_NAME | SIGNATURE_NAME)
            || !paths.insert(file.path.as_str())
        {
            return Err(ReleaseError::Invalid("invalid or duplicate path"));
        }
        if edge_protocol::Sha256Digest::parse(&file.sha256).is_err()
            || file.size > MAX_FILE_BYTES
            || !matches!(file.mode.as_str(), "0644" | "0755")
        {
            return Err(ReleaseError::Invalid("invalid file entry"));
        }
        validate_system_file(file)?;
        total = total.saturating_add(file.size);
    }
    if total > MAX_TOTAL_BYTES {
        return Err(ReleaseError::Invalid("release too large"));
    }
    // No file may also be a directory of another file.
    for path in &paths {
        let prefix = format!("{path}/");
        if paths.range(prefix.as_str()..).next().is_some_and(|next| next.starts_with(&prefix)) {
            return Err(ReleaseError::Invalid("a file is also a directory"));
        }
    }
    for required in REQUIRED_FILES {
        if !paths.contains(required) {
            return Err(ReleaseError::Invalid("a required file is missing"));
        }
    }
    for (directory, units) in [(SYSTEM_UNITS_DIR, REQUIRED_UNITS), (USER_UNITS_DIR, REQUIRED_USER_UNITS)] {
        for unit in units {
            if !paths.contains(format!("{directory}/{unit}").as_str()) {
                return Err(ReleaseError::Invalid("a required unit is missing"));
            }
        }
    }
    let has_probe = DESKTOP_PROBE_UNITS.iter().any(|path| paths.contains(path));
    if (has_probe || DESKTOP_UNITS.iter().any(|path| paths.contains(path)))
        && (!DESKTOP_UNITS.iter().all(|path| paths.contains(path))
            || !manifest.file(DESKTOP_CONNECTOR).is_some_and(|file| file.mode == "0755"))
    {
        return Err(ReleaseError::Invalid("desktop profile files are incomplete"));
    }
    if has_probe && !DESKTOP_PROBE_UNITS.iter().all(|path| paths.contains(path)) {
        return Err(ReleaseError::Invalid("desktop probe files are incomplete"));
    }
    Ok(())
}

/// `MAJOR.MINOR.PATCH` with an optional `-prerelease` of plain characters.
pub fn is_version_name(value: &str) -> bool {
    let (core, pre) = value.split_once('-').unwrap_or((value, ""));
    let numbers: Vec<&str> = core.split('.').collect();
    value.len() <= 64
        && numbers.len() == 3
        && numbers.iter().all(|n| !n.is_empty() && n.len() <= 9 && n.bytes().all(|b| b.is_ascii_digit()))
        && pre.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.')
        && (value.contains('-') == !pre.is_empty())
}

pub(crate) fn validate_updater_floor(minimum: Option<&str>, candidate_code: u64) -> Result<(), ReleaseError> {
    if minimum.is_some_and(|version| !version_code(version).is_some_and(|code| code > 0 && code < candidate_code)) {
        return Err(ReleaseError::Invalid("minimum updater version must be a valid older Edge version"));
    }
    Ok(())
}

/// Checks the source version against an already verified updater prerequisite.
pub fn updater_version_allowed(minimum: Option<&str>, current_code: Option<u64>) -> bool {
    match minimum {
        None => true,
        Some(version) => version_code(version).zip(current_code).is_some_and(|(required, current)| current >= required),
    }
}

/// The legacy code of the first coordinated release, 0.26.0. Every version
/// below it keeps its legacy code, so every version that shipped before the
/// unified release keeps working; every unified code is above every one.
pub const UNIFIED_CUTOVER_CORE_CODE: u64 = 26_000;
/// The largest update version code; it keeps every code inside the Android
/// `versionCode` range.
pub const MAXIMUM_VERSION_CODE: u64 = 2_100_000_000;

/// Splits a version name into its version code and the channel the name
/// implies, or `None` for an invalid name. Below the cutover the code is the
/// legacy `MAJOR * 1_000_000 + MINOR * 1_000 + PATCH`, the prerelease part
/// does not count, and no channel is implied. From the cutover on a name is
/// `X.Y.Z` (Stable) or `X.Y.Z-beta.N` (Beta, N from 1 to 98) and the code is
/// that core code times 100 plus a slot: N for a Beta, 99 for Stable. A Beta
/// therefore sorts below its own Stable and above the previous release.
fn parse_version(version_name: &str) -> Option<(u64, Option<&'static str>)> {
    if !is_version_name(version_name) {
        return None;
    }
    let (core, suffix) = match version_name.split_once('-') {
        Some((core, suffix)) => (core, Some(suffix)),
        None => (version_name, None),
    };
    let mut parts = core.split('.').map(|part| part.parse::<u64>().ok());
    let (major, minor, patch) = (parts.next()??, parts.next()??, parts.next()??);
    if minor >= 1_000 || patch >= 1_000 || major >= 1_000_000 {
        return None;
    }
    let core_code = major * 1_000_000 + minor * 1_000 + patch;
    if core_code < UNIFIED_CUTOVER_CORE_CODE {
        return Some((core_code, None));
    }
    let (slot, channel) = match suffix {
        None => (99, "stable"),
        Some(suffix) => {
            let number = suffix.strip_prefix("beta.")?;
            // 1 to 98 with no sign and no leading zero.
            if number.is_empty()
                || number.len() > 2
                || number.starts_with('0')
                || !number.bytes().all(|b| b.is_ascii_digit())
            {
                return None;
            }
            let number: u64 = number.parse().ok()?;
            if number > 98 {
                return None;
            }
            (number, "beta")
        }
    };
    let code = core_code * 100 + slot;
    (code <= MAXIMUM_VERSION_CODE).then_some((code, Some(channel)))
}

/// The monotonic version code of a version name: the one ordering the
/// server, Tilecast Edge, the Windows Player, the Android build, and the
/// release scripts share. `packages/player-contracts/fixtures/
/// release-versions.json` is the corpus each of them runs.
pub fn version_code(version_name: &str) -> Option<u64> {
    parse_version(version_name).map(|(code, _)| code)
}

/// The channel a version name implies: `stable` for `X.Y.Z` and `beta` for
/// `X.Y.Z-beta.N` from the cutover on, `None` below it.
pub fn version_channel(version_name: &str) -> Option<&'static str> {
    parse_version(version_name).and_then(|(_, channel)| channel)
}

/// A relative path of plain components.
pub fn is_release_path(value: &str) -> bool {
    let components: Vec<&str> = value.split('/').collect();
    value.len() <= 512
        && components.len() <= 12
        && components.iter().all(|c| {
            !c.is_empty()
                && c.len() <= 128
                && *c != "."
                && *c != ".."
                && c.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'+'))
        })
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::Signer;

    #[test]
    fn the_published_pem_is_the_compiled_in_key() {
        let pem = include_str!("../../../release/tilecast-update-key.pem");
        let body: String = pem.lines().filter(|line| !line.starts_with("-----")).collect();
        let der = base64::engine::general_purpose::STANDARD.decode(body).unwrap();
        assert_eq!(&der[..12], &[0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00]);
        assert_eq!(der[12..], decode_key(DEFAULT_PUBLIC_KEY).unwrap());
    }

    #[derive(serde::Deserialize)]
    struct VersionCorpus {
        codes: Vec<CorpusCode>,
        invalid: Vec<String>,
        ordered: Vec<String>,
        channels: Vec<CorpusChannel>,
        #[serde(rename = "cutoverCoreCode")]
        cutover_core_code: u64,
        #[serde(rename = "maximumCode")]
        maximum_code: u64,
    }
    #[derive(serde::Deserialize)]
    struct CorpusCode {
        name: String,
        code: u64,
    }
    #[derive(serde::Deserialize)]
    struct CorpusChannel {
        name: String,
        channel: Option<String>,
    }

    fn corpus() -> VersionCorpus {
        serde_json::from_str(include_str!("../../../../../packages/player-contracts/fixtures/release-versions.json"))
            .expect("the shared release version corpus parses")
    }

    #[test]
    fn version_codes_match_the_shared_corpus() {
        let corpus = corpus();
        assert_eq!(corpus.cutover_core_code, UNIFIED_CUTOVER_CORE_CODE);
        assert_eq!(corpus.maximum_code, MAXIMUM_VERSION_CODE);
        for case in &corpus.codes {
            assert_eq!(version_code(&case.name), Some(case.code), "{}", case.name);
        }
        for name in &corpus.invalid {
            assert_eq!(version_code(name), None, "{name:?} must be invalid");
        }
        for case in &corpus.channels {
            assert_eq!(version_channel(&case.name), case.channel.as_deref(), "{}", case.name);
        }
        let codes: Vec<u64> = corpus.ordered.iter().map(|name| version_code(name).expect("valid")).collect();
        assert!(codes.windows(2).all(|pair| pair[0] < pair[1]), "codes must strictly increase: {codes:?}");
    }

    #[test]
    fn names_codes_and_keys_are_checked() {
        for good in ["0.1.0", "10.20.30", "1.2.3-rc.1"] {
            assert!(is_version_name(good), "{good}");
        }
        for bad in ["1.2", "1.2.3-", "1.2.3/..", "v1.2.3", "1.2.3-rc_1"] {
            assert!(!is_version_name(bad), "{bad}");
        }
        assert_eq!(version_code("0.1.0"), Some(1_000));
        assert_eq!(version_code("0.2.3-rc.1"), Some(2_003), "a shipped preview keeps its legacy code");
        assert_eq!(version_code("1.2.3-rc.1"), None, "from the cutover on only Stable and Beta names exist");
        assert_eq!(version_code("1.2000.0"), None, "a part of 1000 or more would collide");
        assert!(is_release_path("share/tilecast/renderer-web/index.html"));
        for bad in ["/etc/passwd", "a/../b", "a//b", "./a", "a/b c"] {
            assert!(!is_release_path(bad), "{bad}");
        }
        assert!(decode_key(DEFAULT_PUBLIC_KEY).is_ok());
        assert!(decode_key("c2hvcnQ=").is_err());
        assert_eq!(trusted_key(Path::new("/nonexistent/key")).unwrap(), decode_key(DEFAULT_PUBLIC_KEY).unwrap());
        let dir = tempfile::tempdir().unwrap();
        let key = dir.path().join("key");
        std::fs::write(&key, DEFAULT_PUBLIC_KEY).unwrap();
        if rustix_is_root() {
            assert!(trusted_key(&key).is_ok());
        } else {
            assert!(matches!(trusted_key(&key), Err(ReleaseError::BadKey)));
        }
    }

    fn rustix_is_root() -> bool {
        std::fs::metadata("/proc/self").map(|m| m.uid() == 0).unwrap_or(false)
    }

    #[test]
    fn tampered_and_foreign_manifests_are_refused() {
        let root = tempfile::tempdir().unwrap();
        let signer = Signer::new();

        let foreign = root.path().join("foreign");
        Signer::new().write_release(&foreign, "0.2.2");
        assert!(matches!(verify_manifest(&foreign, &signer.public()), Err(ReleaseError::BadSignature)));

        let player = root.path().join("player");
        let mut manifest = signer.write_release(&player, "0.2.3");
        manifest["product"] = serde_json::json!("tilecast-player");
        signer.sign(&player, &serde_json::to_vec(&manifest).unwrap());
        assert!(matches!(verify_manifest(&player, &signer.public()), Err(ReleaseError::Invalid(_))));

        let escape = root.path().join("escape");
        let mut manifest = signer.write_release(&escape, "0.2.4");
        manifest["files"][0]["path"] = serde_json::json!("../../etc/passwd");
        signer.sign(&escape, &serde_json::to_vec(&manifest).unwrap());
        assert!(matches!(verify_manifest(&escape, &signer.public()), Err(ReleaseError::Invalid(_))));

        let shadow = root.path().join("shadow");
        let mut manifest = signer.write_release(&shadow, "0.2.5");
        manifest["files"][0]["path"] = serde_json::json!(MANIFEST_NAME);
        signer.sign(&shadow, &serde_json::to_vec(&manifest).unwrap());
        assert!(
            matches!(verify_manifest(&shadow, &signer.public()), Err(ReleaseError::Invalid(_))),
            "a listed file may not replace the manifest itself"
        );
    }

    #[test]
    fn system_files_must_be_flat_bounded_and_non_executable() {
        let file = |path: &str, size, mode: &str| ReleaseFile {
            path: path.into(),
            size,
            mode: mode.into(),
            sha256: "0".repeat(64),
        };
        for path in
            ["packaging/systemd/tilecast-airplay.service", "packaging/systemd-user/tilecast-session-bridge.path"]
                .into_iter()
                .chain(DESKTOP_UNITS.iter().chain(DESKTOP_PROBE_UNITS).copied())
        {
            assert!(validate_system_file(&file(path, MAX_SYSTEM_FILE_BYTES, "0644")).is_ok());
            assert!(validate_system_file(&file(path, MAX_SYSTEM_FILE_BYTES + 1, "0644")).is_err());
            assert!(validate_system_file(&file(path, 1, "0755")).is_err());
        }
        for path in [
            "packaging/systemd/tilecast-foo@.service",
            "packaging/systemd/tilecast-foo..service",
            "packaging/systemd/tilecast-.service",
            "packaging/systemd/tilecast-foo.mount",
            "packaging/systemd/tilecast-foo.service.d/override.conf",
            "packaging/sysusers.d/override.conf",
            "packaging/systemd/../tilecast-foo.service",
            "packaging/systemd/tilecast-renderer.socket",
            "packaging/systemd-user/tilecast-wayland-connector.service",
            "share/tilecast/desktop/tilecast-renderer.service.d/override.conf",
            "share/tilecast/desktop/tilecast-foo.service",
        ] {
            assert!(validate_system_file(&file(path, 1, "0644")).is_err(), "{path}");
        }
    }

    #[test]
    fn desktop_units_require_the_full_profile_and_executable_connector() {
        let root = tempfile::tempdir().unwrap();
        let signer = Signer::new();
        let mut manifest = signer.write_release(root.path(), "0.2.4");
        let mut add = |path: &str, mode: &str| {
            let files = manifest["files"].as_array_mut().unwrap();
            files.retain(|file| file["path"] != path);
            files.push(serde_json::json!({"path": path, "size": 1, "mode": mode, "sha256": "0".repeat(64)}));
            signer.sign(root.path(), &serde_json::to_vec(&manifest).unwrap());
            verify_manifest(root.path(), &signer.public())
        };
        for path in DESKTOP_UNITS {
            assert!(matches!(add(path, "0644"), Err(ReleaseError::Invalid("desktop profile files are incomplete"))));
        }
        assert!(matches!(
            add(DESKTOP_CONNECTOR, "0644"),
            Err(ReleaseError::Invalid("desktop profile files are incomplete"))
        ));
        assert!(add(DESKTOP_CONNECTOR, "0755").is_ok());
        assert!(matches!(
            add(DESKTOP_PROBE_UNITS[0], "0644"),
            Err(ReleaseError::Invalid("desktop probe files are incomplete"))
        ));
        assert!(add(DESKTOP_PROBE_UNITS[1], "0644").is_ok());
    }

    fn shipped_unit(name: &str) -> String {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../packaging/systemd").join(name);
        std::fs::read_to_string(&path).unwrap_or_else(|error| panic!("read {}: {error}", path.display()))
    }

    #[test]
    fn player_units_never_latch_into_failed_state() {
        // A latched unit is a dark screen until a site visit (same rule as
        // the legacy player unit). Every always-on player unit opts out of
        // start-rate limiting.
        for unit in ["tilecast-edge.service", "tilecast-renderer.service", "tilecast-web-renderer.service"] {
            let body = shipped_unit(unit);
            assert!(
                body.lines().any(|line| line.trim() == "StartLimitIntervalSec=0"),
                "{unit} must set StartLimitIntervalSec=0"
            );
        }
    }

    #[test]
    fn renderer_keeps_its_device_groups() {
        // Unmuted video soundtracks need ALSA access, like the web helper's
        // unmuted pages.
        let body = shipped_unit("tilecast-renderer.service");
        let groups = body.lines().find_map(|line| line.trim().strip_prefix("SupplementaryGroups=")).unwrap_or_default();
        for group in ["video", "render", "input", "audio", "tilecast-web"] {
            assert!(groups.split_whitespace().any(|g| g == group), "renderer unit must keep the {group} group");
        }
    }
}
