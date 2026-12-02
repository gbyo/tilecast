//! Signed Tilecast Edge releases. The verification and the installer live in
//! the `edge-release` crate, which `tilecast-edge-update` (M10) shares; the
//! migrator's `install` is `edge_release::install::install`: stage the
//! unpacked tree, or a verified archive, then activate it.

pub use edge_release::install::{InstallOutcome, Layout, activate, install, stage_from_dir, verify_installed};
pub use edge_release::manifest::{ReleaseError, trusted_key};

#[cfg(target_os = "linux")]
pub fn install_archive(
    archive: &std::path::Path,
    envelope: &std::path::Path,
    signature: &std::path::Path,
    layout: &Layout,
) -> Result<(InstallOutcome, edge_release::VerifiedRelease), ReleaseError> {
    use std::io::Read as _;
    use std::os::unix::fs::MetadataExt as _;

    use edge_release::envelope::{MAX_ARTIFACT_BYTES, MAX_ENVELOPE_BYTES, verify_envelope};
    use edge_release::manifest::MAX_SIGNATURE_BYTES;

    let open = |path: &std::path::Path, max| {
        let Some((file, _)) = edge_platform::fs::open_regular_no_links(path, max)? else {
            return Err(ReleaseError::Invalid("missing or oversized bootstrap file"));
        };
        let metadata = file.metadata()?;
        if metadata.uid() != 0 || metadata.mode() & 0o022 != 0 {
            return Err(ReleaseError::Invalid("bootstrap files must be owned by root and writable only by root"));
        }
        Ok(file)
    };
    let mut raw = Vec::new();
    open(envelope, MAX_ENVELOPE_BYTES as u64)?.take(MAX_ENVELOPE_BYTES as u64 + 1).read_to_end(&mut raw)?;
    let mut sig = Vec::new();
    open(signature, MAX_SIGNATURE_BYTES)?.take(MAX_SIGNATURE_BYTES + 1).read_to_end(&mut sig)?;
    let key = layout.key()?;
    let verified = verify_envelope(&raw, &sig, &key)?;
    if verified.envelope.channel != "stable" {
        return Err(ReleaseError::Invalid("bootstrap requires a Stable Edge release"));
    }
    let mut archive = open(archive, MAX_ARTIFACT_BYTES)?;
    edge_release::install::install_archive(&mut archive, &verified, layout, &key)
}
