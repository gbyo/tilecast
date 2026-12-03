//! Installing signed releases: the one installer that `tilecast-edge-migrate`
//! (M7) and `tilecast-edge-update` (M10) share.
//!
//! The operations are separate so that an update can prepare a release long
//! before it runs it:
//!
//! * **stage**: verify and install a complete, immutable release under
//!   `/opt/tilecast-edge/<version>/`, built in `<version>.staging` and
//!   renamed into place. Nothing that runs changes.
//! * **activate**: verify the staged tree again, install its system files
//!   (units, sysusers, tmpfiles, udev, modules-load, user units) and point
//!   `current` at it with one `rename(2)`.
//!
//! Files come from an unpacked directory (the operator's first installation)
//! or from a signed archive ([`crate::archive`]). Either way, only the files
//! that the signed manifest names are installed; each one is hashed while it
//! is written and must match its signed size, digest and mode. Paths come
//! only from the signed manifest and are checked before use. An installed
//! version directory is never overwritten and never changed.

use std::collections::BTreeSet;
use std::fs::{File, Permissions};
use std::io::{Read, Write as _};
use std::os::unix::fs::{DirBuilderExt as _, MetadataExt as _, OpenOptionsExt as _, PermissionsExt as _};
use std::path::{Component, Path, PathBuf};

use sha2::{Digest as _, Sha256};

use crate::desktop::{
    CONNECTOR_UNIT, DesktopProfile, PROBE_SOCKET, PROBE_UNIT, RENDERER_UNIT, SOCKET_OWNER_DROP_INS, SOCKET_UNIT,
};
use crate::manifest::{
    DESKTOP_PROBE_DIR, DESKTOP_PROBE_UNITS, DESKTOP_UNITS, DESKTOP_UNITS_DIR, KEY_OVERRIDE_FILE, MANIFEST_NAME,
    MAX_FILES, REQUIRED_UNITS, REQUIRED_USER_UNITS, ReleaseError, ReleaseFile, SIGNATURE_NAME, SYSTEM_UNITS_DIR,
    USER_UNIT_ENABLED, USER_UNITS_DIR, VerifiedRelease, hex, is_packaged_system_file, is_version_name, trusted_key,
    verify_manifest,
};

/// Space kept free on the install filesystem after a release is staged.
pub const INSTALL_RESERVE_BYTES: u64 = 64 * 1024 * 1024;

/// Where a release installs. Production uses [`Layout::system`]; tests use
/// temporary directories.
#[derive(Debug, Clone)]
pub struct Layout {
    pub install_root: PathBuf,
    pub unit_dir: PathBuf,
    pub sysusers_dir: PathBuf,
    pub tmpfiles_dir: PathBuf,
    pub udev_rules_dir: PathBuf,
    pub modules_load_dir: PathBuf,
    /// Units for every user manager (`systemctl --global` scope).
    pub user_unit_dir: PathBuf,
    pub key_override: PathBuf,
    pub desktop_config: PathBuf,
}

impl Layout {
    pub fn system() -> Self {
        Self {
            install_root: PathBuf::from("/opt/tilecast-edge"),
            unit_dir: PathBuf::from("/etc/systemd/system"),
            sysusers_dir: PathBuf::from("/usr/lib/sysusers.d"),
            tmpfiles_dir: PathBuf::from("/usr/lib/tmpfiles.d"),
            udev_rules_dir: PathBuf::from("/usr/lib/udev/rules.d"),
            modules_load_dir: PathBuf::from("/usr/lib/modules-load.d"),
            user_unit_dir: PathBuf::from("/etc/systemd/user"),
            key_override: PathBuf::from(KEY_OVERRIDE_FILE),
            desktop_config: PathBuf::from(edge_platform::paths::DESKTOP_PROFILE_FILE),
        }
    }

    pub fn current(&self) -> PathBuf {
        self.install_root.join("current")
    }

    /// The directory of a version. `version` must be a valid version name;
    /// callers check it with [`is_version_name`] first.
    pub fn version_dir(&self, version: &str) -> PathBuf {
        self.install_root.join(version)
    }

    pub fn key(&self) -> Result<[u8; 32], ReleaseError> {
        trusted_key(&self.key_override)
    }

    pub fn desktop_profile(&self) -> Result<Option<DesktopProfile>, ReleaseError> {
        let profile = DesktopProfile::read(&self.desktop_config)?;
        if let Some(profile) = &profile {
            let expected = profile.socket_owner_drop_in();
            for drop_in in SOCKET_OWNER_DROP_INS {
                let path = self.unit_dir.join(drop_in);
                if drop_in.starts_with(PROBE_SOCKET)
                    && matches!(path.symlink_metadata(), Err(error) if error.kind() == std::io::ErrorKind::NotFound)
                    && matches!(self.unit_dir.join(PROBE_SOCKET).symlink_metadata(), Err(error) if error.kind() == std::io::ErrorKind::NotFound)
                {
                    continue;
                }
                let (file, _) = edge_platform::fs::open_regular_no_links(&path, expected.len() as u64)?
                    .ok_or(ReleaseError::DesktopProfile("desktop socket UID drop-in is missing or invalid"))?;
                let metadata = file.metadata()?;
                let mut bytes = Vec::new();
                file.take(expected.len() as u64 + 1).read_to_end(&mut bytes)?;
                if metadata.uid() != 0 || metadata.mode() & 0o022 != 0 || bytes != expected.as_bytes() {
                    return Err(ReleaseError::DesktopProfile(
                        "desktop socket UID drop-in is inconsistent with the profile",
                    ));
                }
            }
        } else {
            // A missing desktop configuration must never turn a provisioned
            // screen into a DRM installation during an update or recovery.
            for unit in [SOCKET_UNIT, PROBE_SOCKET] {
                match self.unit_dir.join(unit).symlink_metadata() {
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                    Err(error) => return Err(error.into()),
                    Ok(_) => {
                        return Err(ReleaseError::DesktopProfile(
                            "desktop socket is installed but its profile is missing",
                        ));
                    }
                }
            }
        }
        Ok(profile)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StageOutcome {
    Staged { version: String },
    AlreadyStaged { version: String },
}

impl StageOutcome {
    pub fn version(&self) -> &str {
        match self {
            Self::Staged { version } | Self::AlreadyStaged { version } => version,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InstallOutcome {
    Installed { version: String, previous: Option<String> },
    AlreadyInstalled { version: String },
}

/// M7's operator installation: stage from an unpacked directory, then
/// activate. Units stay disabled; the migrator enables them.
pub fn install(source: &Path, layout: &Layout) -> Result<(InstallOutcome, VerifiedRelease), ReleaseError> {
    install_with_key(source, layout, &layout.key()?)
}

pub fn install_with_key(
    source: &Path,
    layout: &Layout,
    key: &[u8; 32],
) -> Result<(InstallOutcome, VerifiedRelease), ReleaseError> {
    let previous = current_version(layout);
    let (staged, release) = stage_from_dir(source, layout, key)?;
    activate_install(layout, key, previous, staged, release)
}

/// Install an already downloaded archive with the same verified staging and
/// activation used by an unpacked installation. The open file must be private
/// to the caller for the duration of both verification and extraction.
pub fn install_archive(
    archive: &mut File,
    envelope: &crate::envelope::VerifiedEnvelope,
    layout: &Layout,
    key: &[u8; 32],
) -> Result<(InstallOutcome, VerifiedRelease), ReleaseError> {
    let previous = current_version(layout);
    let (staged, release) = crate::archive::stage_from_archive(archive, envelope, layout, key)?;
    activate_install(layout, key, previous, staged, release)
}

fn activate_install(
    layout: &Layout,
    key: &[u8; 32],
    previous: Option<String>,
    staged: StageOutcome,
    release: VerifiedRelease,
) -> Result<(InstallOutcome, VerifiedRelease), ReleaseError> {
    activate(layout, staged.version(), key)?;
    let outcome = match staged {
        StageOutcome::Staged { version } => InstallOutcome::Installed { version, previous },
        StageOutcome::AlreadyStaged { version } => InstallOutcome::AlreadyInstalled { version },
    };
    Ok((outcome, release))
}

/// Stages the verified release in `source` (an unpacked release tree).
pub fn stage_from_dir(
    source: &Path,
    layout: &Layout,
    key: &[u8; 32],
) -> Result<(StageOutcome, VerifiedRelease), ReleaseError> {
    let release = verify_manifest(source, key)?;
    let source = source.canonicalize()?;
    let outcome = stage_with(&release, layout, key, |staging| {
        for file in &release.manifest.files {
            let path = source.join(&file.path);
            let input = if is_packaged_system_file(&file.path) {
                edge_platform::fs::open_regular_no_links(&path, file.size)?
            } else {
                edge_platform::fs::open_regular(&path, file.size)?
            };
            let Some((input, size)) = input else {
                return Err(ReleaseError::FileUnavailable(file.path.clone()));
            };
            if size != file.size {
                return Err(ReleaseError::FileUnavailable(file.path.clone()));
            }
            write_verified(input, staging, file)?;
        }
        Ok(())
    })?;
    Ok((outcome, release))
}

/// The shared staging step: an installed version is verified and left
/// alone; otherwise `fill` writes the files into a fresh staging directory,
/// which is completed, synced and renamed into place.
pub(crate) fn stage_with(
    release: &VerifiedRelease,
    layout: &Layout,
    key: &[u8; 32],
    fill: impl FnOnce(&Path) -> Result<(), ReleaseError>,
) -> Result<StageOutcome, ReleaseError> {
    let version = release.manifest.version_name.clone();
    std::fs::DirBuilder::new().recursive(true).mode(0o755).create(&layout.install_root)?;
    std::fs::set_permissions(&layout.install_root, std::fs::Permissions::from_mode(0o755))?;
    let target = layout.version_dir(&version);
    if std::fs::symlink_metadata(&target).is_ok() {
        // Never overwrite an installed version; an identical one is a no-op.
        let installed = verify_installed(&target, key).map_err(|_| ReleaseError::InstalledCorrupt(version.clone()))?;
        if installed.manifest_sha256 != release.manifest_sha256 {
            return Err(ReleaseError::InstalledCorrupt(version));
        }
        return Ok(StageOutcome::AlreadyStaged { version });
    }
    if free_bytes(&layout.install_root)? < release.manifest.total_bytes().saturating_add(INSTALL_RESERVE_BYTES) {
        return Err(ReleaseError::InsufficientSpace("install root"));
    }
    let staging = layout.install_root.join(format!("{version}.staging"));
    if std::fs::symlink_metadata(&staging).is_ok() {
        std::fs::remove_dir_all(&staging)?;
    }
    std::fs::DirBuilder::new().mode(0o755).create(&staging)?;
    let filled = fill(&staging).and_then(|()| {
        write_file(&staging, MANIFEST_NAME, &release.manifest_bytes, 0o644)?;
        write_file(&staging, SIGNATURE_NAME, &release.signature_bytes, 0o644)?;
        // Directories are 0755 whatever the installer's umask was: the
        // tilecast account runs these binaries and reads the runtime.
        open_tree(&staging)?;
        sync_tree(&staging)?;
        Ok(())
    });
    if let Err(error) = filled {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(error);
    }
    std::fs::rename(&staging, &target)?;
    sync_dir(&layout.install_root)?;
    Ok(StageOutcome::Staged { version })
}

/// Makes an installed, verified release current: its system files, then the
/// `current` link. Idempotent. Does not start, stop or reload anything.
pub fn activate(layout: &Layout, version: &str, key: &[u8; 32]) -> Result<VerifiedRelease, ReleaseError> {
    if !is_version_name(version) {
        return Err(ReleaseError::Invalid("invalid version"));
    }
    let dir = layout.version_dir(version);
    if std::fs::symlink_metadata(&dir).is_err() {
        return Err(ReleaseError::NotInstalled(version.to_owned()));
    }
    let release = verify_installed(&dir, key)?;
    // An operator install can replace a legacy Tilecast unit such as
    // Networkd. Remote activation checks for local conflicts first.
    install_system_files(layout, &release)?;
    switch_current(layout, version)?;
    Ok(release)
}

/// Copies one signed file into `root`, hashing the bytes as they are written.
fn write_verified(mut input: impl Read, root: &Path, file: &ReleaseFile) -> Result<(), ReleaseError> {
    let destination = root.join(&file.path);
    if let Some(parent) = destination.parent() {
        std::fs::DirBuilder::new().recursive(true).mode(0o755).create(parent)?;
    }
    let mut output = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(file.mode_bits())
        .custom_flags(rustix::fs::OFlags::NOFOLLOW.bits() as i32)
        .open(&destination)?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 1024 * 1024];
    let mut written = 0u64;
    loop {
        let read = input.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        written += read as u64;
        if written > file.size {
            return Err(ReleaseError::FileUnavailable(file.path.clone()));
        }
        hasher.update(&buffer[..read]);
        output.write_all(&buffer[..read])?;
    }
    if written != file.size || hex(&hasher.finalize()) != file.sha256 {
        return Err(ReleaseError::DigestMismatch(file.path.clone()));
    }
    // The umask never loosens or tightens the signed mode.
    output.set_permissions(std::fs::Permissions::from_mode(file.mode_bits()))?;
    output.sync_all()?;
    Ok(())
}

pub(crate) fn write_archive_file(input: impl Read, root: &Path, file: &ReleaseFile) -> Result<(), ReleaseError> {
    write_verified(input, root, file)
}

fn write_file(dir: &Path, name: &str, bytes: &[u8], mode: u32) -> std::io::Result<()> {
    write_atomic(dir, name, bytes, mode)
}

/// Writes `name` in `dir` with `mode`: temporary file, sync, rename,
/// directory sync.
pub fn write_atomic(dir: &Path, name: &str, bytes: &[u8], mode: u32) -> std::io::Result<()> {
    let temporary = dir.join(format!(".{name}.tmp"));
    let _ = std::fs::remove_file(&temporary);
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(mode)
        .custom_flags(rustix::fs::OFlags::NOFOLLOW.bits() as i32)
        .open(&temporary)?;
    file.write_all(bytes)?;
    file.set_permissions(std::fs::Permissions::from_mode(mode))?;
    file.sync_all()?;
    drop(file);
    std::fs::rename(&temporary, dir.join(name))?;
    sync_dir(dir)
}

pub fn sync_dir(dir: &Path) -> std::io::Result<()> {
    std::fs::File::open(dir)?.sync_all()
}

fn hash_file(path: &Path, expected_size: u64) -> Result<Option<String>, ReleaseError> {
    let Some((mut input, size)) = edge_platform::fs::open_regular(path, expected_size)? else { return Ok(None) };
    if size != expected_size {
        return Ok(None);
    }
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 1024 * 1024];
    loop {
        let read = input.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(Some(hex(&hasher.finalize())))
}

fn open_tree(root: &Path) -> std::io::Result<()> {
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755))?;
        for entry in std::fs::read_dir(&dir)? {
            let entry = entry?;
            if entry.file_type()?.is_dir() {
                stack.push(entry.path());
            }
        }
    }
    Ok(())
}

fn sync_tree(root: &Path) -> std::io::Result<()> {
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for entry in std::fs::read_dir(&dir)? {
            let entry = entry?;
            if entry.file_type()?.is_dir() {
                stack.push(entry.path());
            }
        }
        sync_dir(&dir)?;
    }
    Ok(())
}

/// Points `current` at `version` with one `rename(2)`.
pub fn switch_current(layout: &Layout, version: &str) -> std::io::Result<()> {
    let link = layout.current();
    if std::fs::read_link(&link).ok().as_deref() == Some(Path::new(version)) {
        return Ok(());
    }
    let temporary = layout.install_root.join(".current.tmp");
    let _ = std::fs::remove_file(&temporary);
    std::os::unix::fs::symlink(version, &temporary)?;
    std::fs::rename(&temporary, &link)?;
    sync_dir(&layout.install_root)
}

/// The version `current` names, if it names a valid version name.
pub fn current_version(layout: &Layout) -> Option<String> {
    let target = std::fs::read_link(layout.current()).ok()?;
    let name = target.to_str()?;
    is_version_name(name).then(|| name.to_owned())
}

fn system_files<'a>(
    layout: &'a Layout,
    release: &'a VerifiedRelease,
    desktop: bool,
) -> impl Iterator<Item = (&'a ReleaseFile, &'a Path, &'a str)> {
    release.manifest.files.iter().filter_map(move |file| {
        let (source, name) = file.path.rsplit_once('/')?;
        let destination = match (source, name) {
            (SYSTEM_UNITS_DIR, RENDERER_UNIT) if desktop => return None,
            (DESKTOP_UNITS_DIR, RENDERER_UNIT | SOCKET_UNIT) if desktop => &layout.unit_dir,
            (DESKTOP_PROBE_DIR, PROBE_UNIT | PROBE_SOCKET) if desktop => &layout.unit_dir,
            (DESKTOP_UNITS_DIR, CONNECTOR_UNIT) if desktop => &layout.user_unit_dir,
            (SYSTEM_UNITS_DIR, _) => &layout.unit_dir,
            (USER_UNITS_DIR, _) => &layout.user_unit_dir,
            ("packaging/sysusers.d", "tilecast-edge.conf") => &layout.sysusers_dir,
            ("packaging/tmpfiles.d", "tilecast-edge.conf") => &layout.tmpfiles_dir,
            ("packaging/udev", "70-tilecast-display.rules") => &layout.udev_rules_dir,
            ("packaging/modules-load.d", "tilecast-edge.conf") => &layout.modules_load_dir,
            _ => return None,
        };
        Some((file, destination.as_path(), name))
    })
}

fn require_profile_files(desktop: bool, release: &VerifiedRelease) -> Result<(), ReleaseError> {
    if desktop && DESKTOP_UNITS.iter().any(|path| release.manifest.file(path).is_none()) {
        return Err(ReleaseError::DesktopProfile("the release does not carry the selected desktop profile"));
    }
    Ok(())
}

fn require_probe_files(release: &VerifiedRelease) -> Result<(), ReleaseError> {
    require_profile_files(true, release)?;
    if DESKTOP_PROBE_UNITS.iter().any(|path| release.manifest.file(path).is_none()) {
        return Err(ReleaseError::DesktopProfile("the release does not carry the desktop preflight probe"));
    }
    Ok(())
}

fn matches_system_file(path: &Path, file: &ReleaseFile) -> Result<bool, ReleaseError> {
    let Some(bytes) = edge_platform::fs::read_regular(path, file.size)? else { return Ok(false) };
    Ok(bytes.len() as u64 == file.size && hex(&Sha256::digest(&bytes)) == file.sha256)
}

/// Verifies the prepared desktop profile and the fixed preflight units
/// before the migrator asks the system manager to run either of them.
pub fn verify_desktop_probe(layout: &Layout) -> Result<DesktopProfile, ReleaseError> {
    let profile = layout
        .desktop_profile()?
        .ok_or(ReleaseError::DesktopProfile("select a local desktop profile before running the preflight"))?;
    let version = current_version(layout).ok_or(ReleaseError::DesktopProfile("no active signed release"))?;
    let release = verify_installed(&layout.version_dir(&version), &layout.key()?)?;
    require_probe_files(&release)?;
    for (dir, name) in [
        (&layout.unit_dir, PROBE_UNIT),
        (&layout.unit_dir, PROBE_SOCKET),
        (&layout.unit_dir, RENDERER_UNIT),
        (&layout.unit_dir, SOCKET_UNIT),
        (&layout.user_unit_dir, CONNECTOR_UNIT),
    ] {
        let source = if matches!(name, PROBE_UNIT | PROBE_SOCKET) { DESKTOP_PROBE_DIR } else { DESKTOP_UNITS_DIR };
        let path = format!("{source}/{name}");
        let file = release.manifest.file(&path).ok_or(ReleaseError::FileUnavailable(path))?;
        let destination = dir.join(name);
        let metadata = destination.symlink_metadata()?;
        if !metadata.is_file()
            || metadata.uid() != 0
            || metadata.mode() & 0o7777 != 0o644
            || !matches_system_file(&destination, file)?
        {
            return Err(ReleaseError::DesktopProfile("a preflight unit differs from the signed release"));
        }
    }
    let path = layout.user_unit_dir.join(format!("{CONNECTOR_UNIT}.d/10-tilecast-desktop-user.conf"));
    let expected = format!("[Unit]\nConditionUser={}\n", profile.uid());
    let (file, _) = edge_platform::fs::open_regular_no_links(&path, expected.len() as u64)?
        .ok_or(ReleaseError::DesktopProfile("desktop connector UID drop-in is missing or invalid"))?;
    let metadata = file.metadata()?;
    let mut bytes = Vec::new();
    file.take(expected.len() as u64 + 1).read_to_end(&mut bytes)?;
    if metadata.uid() != 0 || metadata.mode() & 0o7777 != 0o644 || bytes != expected.as_bytes() {
        return Err(ReleaseError::DesktopProfile("desktop connector UID drop-in is inconsistent with the profile"));
    }
    let wants = layout.user_unit_dir.join("graphical-session.target.wants");
    let link = wants.join(CONNECTOR_UNIT);
    let metadata = link.symlink_metadata()?;
    if !metadata.file_type().is_symlink()
        || metadata.uid() != 0
        || std::fs::read_link(&link)? != Path::new("..").join(CONNECTOR_UNIT)
    {
        return Err(ReleaseError::DesktopProfile("desktop connector autostart link is inconsistent with the profile"));
    }
    Ok(profile)
}

/// Prepares a desktop profile on an installed release. The migrator first
/// checks that the player is disabled and holds the local migration lock.
pub fn prepare_desktop_profile(layout: &Layout, selected: &DesktopProfile) -> Result<(), ReleaseError> {
    if layout.desktop_profile()?.is_some_and(|profile| profile != *selected) {
        return Err(ReleaseError::DesktopProfile("a different desktop account or seat was already selected"));
    }
    let version = current_version(layout).ok_or(ReleaseError::DesktopProfile("no active signed release"))?;
    let release = verify_installed(&layout.version_dir(&version), &layout.key()?)?;
    require_probe_files(&release)?;
    let desktop_units = || {
        system_files(layout, &release, true).filter(|(file, _, _)| {
            DESKTOP_UNITS.contains(&file.path.as_str()) || DESKTOP_PROBE_UNITS.contains(&file.path.as_str())
        })
    };
    for (file, dir, name) in desktop_units() {
        let path = dir.join(name);
        match path.symlink_metadata() {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error.into()),
            Ok(_) if matches_system_file(&path, file)? => continue,
            Ok(_) => {}
        }
        if name == RENDERER_UNIT
            && let Some(direct) = release.manifest.file("packaging/systemd/tilecast-renderer.service")
            && matches_system_file(&path, direct)?
        {
            continue;
        }
        return Err(ReleaseError::DesktopProfile("a desktop unit conflicts with an installed file"));
    }
    ensure_profile_directory(&layout.unit_dir)?;
    ensure_public_profile_directory(&layout.user_unit_dir)?;
    let config_dir = layout.desktop_config.parent().ok_or(ReleaseError::DesktopProfile("invalid profile path"))?;
    ensure_profile_directory(config_dir)?;
    for path in SOCKET_OWNER_DROP_INS {
        let (dir, name) = path.split_once('/').ok_or(ReleaseError::DesktopProfile("invalid socket drop-in path"))?;
        let dir = layout.unit_dir.join(dir);
        ensure_profile_directory(&dir)?;
        write_profile_file(&dir, name, selected.socket_owner_drop_in().as_bytes(), 0o644)?;
    }
    let config_name = layout
        .desktop_config
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or(ReleaseError::DesktopProfile("invalid profile path"))?;
    write_profile_file(config_dir, config_name, selected.config().as_bytes(), 0o600)?;
    let version_dir = layout.version_dir(&version);
    for (file, dir, name) in desktop_units() {
        install_system_file(&version_dir, file, dir, name)?;
    }
    // Global user-manager configuration, restricted to the selected UID.
    // Do not write into an untrusted user's home or enable lingering for them.
    // The signed connector's socket conditions make this inert after rollback.
    let connector_drop_in = layout.user_unit_dir.join(format!("{CONNECTOR_UNIT}.d"));
    ensure_public_profile_directory(&connector_drop_in)?;
    write_profile_file(
        &connector_drop_in,
        "10-tilecast-desktop-user.conf",
        format!("[Unit]\nConditionUser={}\n", selected.uid()).as_bytes(),
        0o644,
    )?;
    let wants = layout.user_unit_dir.join("graphical-session.target.wants");
    ensure_public_profile_directory(&wants)?;
    let link = wants.join(CONNECTOR_UNIT);
    let target = Path::new("..").join(CONNECTOR_UNIT);
    match link.symlink_metadata() {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            std::os::unix::fs::symlink(&target, &link)?;
            sync_dir(&wants)?;
        }
        Err(error) => return Err(error.into()),
        Ok(metadata)
            if metadata.file_type().is_symlink() && metadata.uid() == 0 && std::fs::read_link(&link)? == target => {}
        Ok(_) => {
            return Err(ReleaseError::DesktopProfile("a local connector autostart file conflicts with the profile"));
        }
    }
    Ok(())
}

fn ensure_profile_directory(path: &Path) -> Result<(), ReleaseError> {
    match std::fs::DirBuilder::new().mode(0o755).create(path) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error.into()),
    }
    let metadata = path.symlink_metadata()?;
    if !metadata.is_dir() || metadata.uid() != 0 || metadata.mode() & 0o022 != 0 {
        return Err(ReleaseError::DesktopProfile("a desktop profile directory is not root-owned and protected"));
    }
    Ok(())
}

// A Server bootstrap deliberately runs with umask 0077. User managers
// must still be able to traverse and read the root-owned unit directories.
fn ensure_public_profile_directory(path: &Path) -> Result<(), ReleaseError> {
    ensure_profile_directory(path)?;
    let metadata = path.symlink_metadata()?;
    if metadata.mode() & 0o055 != 0o055 {
        std::fs::set_permissions(path, Permissions::from_mode(0o755))?;
        sync_dir(path)?;
    }
    Ok(())
}

fn write_profile_file(dir: &Path, name: &str, bytes: &[u8], mode: u32) -> Result<(), ReleaseError> {
    let path = dir.join(name);
    match path.symlink_metadata() {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => write_atomic(dir, name, bytes, mode)?,
        Err(error) => return Err(error.into()),
        Ok(metadata) => {
            if !metadata.is_file()
                || metadata.uid() != 0
                || metadata.nlink() != 1
                || metadata.mode() & 0o7777 != mode
                || edge_platform::fs::read_regular(&path, bytes.len() as u64)?.as_deref() != Some(bytes)
            {
                return Err(ReleaseError::DesktopProfile("a local profile file conflicts with the selection"));
            }
        }
    }
    Ok(())
}

/// A new release unit must not replace an unrelated local unit or mask.
pub fn check_new_unit_destinations(
    layout: &Layout,
    release: &VerifiedRelease,
    previous: &VerifiedRelease,
) -> Result<(), ReleaseError> {
    let desktop = layout.desktop_profile()?.is_some();
    require_profile_files(desktop, previous)?;
    require_profile_files(desktop, release)?;
    for (file, dir, name) in system_files(layout, release, desktop) {
        let required = if dir == layout.unit_dir {
            REQUIRED_UNITS
        } else if dir == layout.user_unit_dir {
            REQUIRED_USER_UNITS
        } else {
            continue;
        };
        if required.contains(&name) || previous.manifest.file(&file.path).is_some() {
            continue;
        }
        let path = dir.join(name);
        match std::fs::symlink_metadata(&path) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
            Ok(_) if matches_system_file(&path, file)? => {}
            Ok(_) => return Err(ReleaseError::Invalid("new packaged unit conflicts with an installed file")),
        }
    }
    Ok(())
}

/// Copies system files named by the verified manifest. Rechecks the bytes
/// that actually go to the fixed system directories.
pub fn install_system_files(layout: &Layout, release: &VerifiedRelease) -> Result<(), ReleaseError> {
    let desktop = layout.desktop_profile()?.is_some();
    require_profile_files(desktop, release)?;
    let release_dir = layout.version_dir(&release.manifest.version_name);
    for (file, dir, name) in system_files(layout, release, desktop) {
        if matches!(name, PROBE_UNIT | PROBE_SOCKET) && !layout.unit_dir.join(SOCKET_OWNER_DROP_INS[1]).is_file() {
            // Older development profiles never prepared a probe. Only the
            // explicit preparation operation may provision its ownership.
            continue;
        }
        install_system_file(&release_dir, file, dir, name)?;
    }
    enable_user_unit(layout)?;
    Ok(())
}

fn install_system_file(version_dir: &Path, file: &ReleaseFile, dir: &Path, name: &str) -> Result<(), ReleaseError> {
    let bytes = edge_platform::fs::read_regular(&version_dir.join(&file.path), file.size)?
        .ok_or_else(|| ReleaseError::FileUnavailable(file.path.clone()))?;
    if bytes.len() as u64 != file.size || hex(&Sha256::digest(&bytes)) != file.sha256 {
        return Err(ReleaseError::DigestMismatch(file.path.clone()));
    }
    std::fs::DirBuilder::new().recursive(true).mode(0o755).create(dir)?;
    write_atomic(dir, name, &bytes, 0o644)?;
    Ok(())
}

fn obsolete_units<'a>(
    layout: &'a Layout,
    outgoing: &'a VerifiedRelease,
    incoming: &'a VerifiedRelease,
) -> Result<impl Iterator<Item = (&'a ReleaseFile, &'a Path, &'a str)>, ReleaseError> {
    let desktop = layout.desktop_profile()?.is_some();
    require_profile_files(desktop, outgoing)?;
    require_profile_files(desktop, incoming)?;
    Ok(system_files(layout, outgoing, desktop).filter(|(file, dir, _)| {
        (*dir == layout.unit_dir || *dir == layout.user_unit_dir) && incoming.manifest.file(&file.path).is_none()
    }))
}

/// Returns obsolete system units the helper installed and can stop. Stop
/// activation sources first so they cannot restart an outgoing service.
pub fn obsolete_system_units<'a>(
    layout: &'a Layout,
    outgoing: &'a VerifiedRelease,
    incoming: &'a VerifiedRelease,
) -> Result<Vec<&'a str>, ReleaseError> {
    let mut names = Vec::new();
    for (file, dir, name) in obsolete_units(layout, outgoing, incoming)? {
        if dir == layout.unit_dir && matches_system_file(&dir.join(name), file)? {
            names.push(name);
        }
    }
    names.sort_unstable_by_key(|name| name.ends_with(".service"));
    Ok(names)
}

/// Remove only unchanged outgoing release files. A local replacement or
/// symlink is left alone, and retries tolerate files already removed.
pub fn remove_obsolete_units(
    layout: &Layout,
    outgoing: &VerifiedRelease,
    incoming: &VerifiedRelease,
) -> Result<(), ReleaseError> {
    for (file, dir, name) in obsolete_units(layout, outgoing, incoming)? {
        let path = dir.join(name);
        if matches_system_file(&path, file)? {
            std::fs::remove_file(path)?;
            sync_dir(dir)?;
        }
    }
    Ok(())
}

/// What `systemctl --global enable` does for the bridge's path unit: a
/// relative link in `default.target.wants`. The unit's `ConditionUser=`
/// keeps it out of every session but the tilecast account's.
fn enable_user_unit(layout: &Layout) -> std::io::Result<()> {
    let wants = layout.user_unit_dir.join("default.target.wants");
    std::fs::DirBuilder::new().recursive(true).mode(0o755).create(&wants)?;
    let link = wants.join(USER_UNIT_ENABLED);
    let target = Path::new("..").join(USER_UNIT_ENABLED);
    if std::fs::read_link(&link).ok().as_deref() == Some(target.as_path()) {
        return Ok(());
    }
    let temporary = wants.join(format!(".{USER_UNIT_ENABLED}.tmp"));
    let _ = std::fs::remove_file(&temporary);
    std::os::unix::fs::symlink(&target, &temporary)?;
    std::fs::rename(&temporary, &link)?;
    sync_dir(&wants)
}

/// Verifies an installed release tree: the signature, every file's size,
/// digest and mode, and that nothing else is in the tree.
pub fn verify_installed(dir: &Path, key: &[u8; 32]) -> Result<VerifiedRelease, ReleaseError> {
    if !std::fs::symlink_metadata(dir)?.is_dir() {
        return Err(ReleaseError::Invalid("the installed release is not a directory"));
    }
    let release = verify_manifest(dir, key)?;
    let corrupt = || ReleaseError::InstalledCorrupt(release.manifest.version_name.clone());
    if dir.file_name().and_then(|n| n.to_str()) != Some(release.manifest.version_name.as_str()) {
        return Err(corrupt());
    }
    let mut expected: BTreeSet<PathBuf> = [MANIFEST_NAME, SIGNATURE_NAME].iter().map(PathBuf::from).collect();
    expected.extend(release.manifest.files.iter().map(|file| PathBuf::from(&file.path)));
    // Anything extra, including a link, means the tree was changed.
    let mut stack = vec![dir.to_path_buf()];
    let mut entries = 0usize;
    while let Some(current) = stack.pop() {
        for entry in std::fs::read_dir(&current)? {
            let entry = entry?;
            entries += 1;
            if entries > MAX_FILES * 4 {
                return Err(corrupt());
            }
            let kind = entry.file_type()?;
            let relative = entry.path().strip_prefix(dir).map(Path::to_path_buf).map_err(|_| corrupt())?;
            if kind.is_dir() {
                stack.push(entry.path());
            } else if !kind.is_file()
                || !expected.contains(&relative)
                || relative.components().any(|c| !matches!(c, Component::Normal(_)))
            {
                return Err(corrupt());
            }
        }
    }
    for file in &release.manifest.files {
        let path = dir.join(&file.path);
        if hash_file(&path, file.size)?.as_deref() != Some(file.sha256.as_str()) {
            return Err(corrupt());
        }
        let mode = std::fs::symlink_metadata(&path)?.permissions().mode() & 0o7777;
        if mode != file.mode_bits() {
            return Err(corrupt());
        }
    }
    Ok(release)
}

/// Installed version directories, by name. Staging and removal leftovers,
/// `current` and anything that is not a version name are not versions.
pub fn installed_versions(layout: &Layout) -> std::io::Result<Vec<String>> {
    let mut versions = Vec::new();
    let entries = match std::fs::read_dir(&layout.install_root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(versions),
        Err(error) => return Err(error),
    };
    for entry in entries {
        let entry = entry?;
        if !entry.file_type()?.is_dir() {
            continue;
        }
        if let Some(name) = entry.file_name().to_str()
            && is_version_name(name)
        {
            versions.push(name.to_owned());
        }
    }
    versions.sort_by_key(|name| std::cmp::Reverse(crate::manifest::version_code(name).unwrap_or(0)));
    Ok(versions)
}

/// Removes an installed version. It is renamed out of the version namespace
/// first, so a crash never leaves a partial tree under a version name.
pub fn remove_version(layout: &Layout, version: &str) -> std::io::Result<()> {
    if !is_version_name(version) || current_version(layout).as_deref() == Some(version) {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "not a removable version"));
    }
    let dir = layout.version_dir(version);
    let doomed = layout.install_root.join(format!(".{version}.removing"));
    match std::fs::rename(&dir, &doomed) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    }
    sync_dir(&layout.install_root)?;
    std::fs::remove_dir_all(&doomed)?;
    sync_dir(&layout.install_root)
}

/// Removes interrupted staging and removal directories.
pub fn remove_leftovers(layout: &Layout) -> std::io::Result<usize> {
    let mut removed = 0;
    let entries = match std::fs::read_dir(&layout.install_root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(0),
        Err(error) => return Err(error),
    };
    for entry in entries {
        let entry = entry?;
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else { continue };
        let leftover = name
            .strip_suffix(".staging")
            .or_else(|| name.strip_prefix('.').and_then(|n| n.strip_suffix(".removing")))
            .is_some_and(is_version_name);
        if leftover && entry.file_type()?.is_dir() {
            std::fs::remove_dir_all(entry.path())?;
            removed += 1;
        }
    }
    if removed > 0 {
        sync_dir(&layout.install_root)?;
    }
    Ok(removed)
}

/// Free bytes for an unprivileged writer on the filesystem of `path`.
pub fn free_bytes(path: &Path) -> std::io::Result<u64> {
    let stat = rustix::fs::statvfs(path).map_err(std::io::Error::from)?;
    Ok(stat.f_bavail.saturating_mul(stat.f_frsize))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::desktop::CONFIG_NAME;
    use crate::testing::{Signer, layout, rehash, write_desktop_units};

    #[test]
    fn an_operator_install_replaces_the_legacy_networkd_unit() {
        let root = tempfile::tempdir().unwrap();
        let signer = Signer::new();
        let source = root.path().join("unpacked");
        signer.write_release(&source, "0.2.0");
        let unit = "tilecast-networkd.service";
        let packaged = b"[Service]\nExecStart=/opt/tilecast-edge/current/bin/tilecast-networkd\n";
        std::fs::write(source.join("packaging/systemd").join(unit), packaged).unwrap();
        signer.sign(&source, &serde_json::to_vec(&rehash(&source)).unwrap());
        let layout = layout(root.path());
        std::fs::create_dir(&layout.unit_dir).unwrap();
        let target = layout.unit_dir.join(unit);
        std::fs::write(&target, b"[Service]\nExecStart=/usr/local/bin/tilecast-networkd\n").unwrap();

        install_with_key(&source, &layout, &signer.public()).unwrap();
        assert_eq!(std::fs::read(target).unwrap(), packaged);
    }

    fn write_desktop_release(signer: &Signer, source: &Path, version: &str) {
        signer.write_release(source, version);
        write_desktop_units(source, version);
        signer.sign(source, &serde_json::to_vec(&rehash(source)).unwrap());
    }

    #[test]
    fn desktop_profile_files_stay_staged_on_a_direct_display_install() {
        let root = tempfile::tempdir().unwrap();
        let signer = Signer::new();
        let source = root.path().join("release");
        let version = "0.2.0";
        write_desktop_release(&signer, &source, version);

        let layout = layout(root.path());
        let (_, release) = install_with_key(&source, &layout, &signer.public()).unwrap();
        assert_eq!(
            std::fs::read(layout.unit_dir.join("tilecast-renderer.service")).unwrap(),
            std::fs::read(source.join("packaging/systemd/tilecast-renderer.service")).unwrap()
        );
        assert!(!layout.unit_dir.join("tilecast-renderer.socket").exists());
        assert!(!layout.user_unit_dir.join("tilecast-wayland-connector.service").exists());
        for path in DESKTOP_UNITS.iter().chain(DESKTOP_PROBE_UNITS) {
            assert!(layout.version_dir(version).join(path).is_file(), "{path}");
        }

        require_profile_files(true, &release).unwrap();
        let selected: Vec<_> = system_files(&layout, &release, true).collect();
        assert_eq!(selected.iter().filter(|(_, _, name)| *name == RENDERER_UNIT).count(), 1);
        for (file, dir, name) in selected.iter().filter(|(file, _, _)| {
            DESKTOP_UNITS.contains(&file.path.as_str()) || DESKTOP_PROBE_UNITS.contains(&file.path.as_str())
        }) {
            let source = if matches!(*name, PROBE_UNIT | PROBE_SOCKET) { DESKTOP_PROBE_DIR } else { DESKTOP_UNITS_DIR };
            assert_eq!(file.path, format!("{source}/{name}"));
            assert_eq!(*dir, if *name == CONNECTOR_UNIT { &layout.user_unit_dir } else { &layout.unit_dir });
        }
    }

    #[test]
    fn a_root_selected_profile_installs_and_rolls_back_only_the_signed_desktop_units() {
        let root = tempfile::tempdir().unwrap();
        let directory = root.path().canonicalize().unwrap();
        if std::fs::metadata(&directory).unwrap().uid() != 0 {
            // Run the positive configuration path as root in the Linux CI container.
            return;
        }
        let signer = Signer::new();
        let layout = layout(&directory);
        write_file(&directory, CONFIG_NAME, b"TILECAST_DESKTOP_UID=1001\nTILECAST_DESKTOP_SEAT=seat0\n", 0o600)
            .unwrap();
        for path in SOCKET_OWNER_DROP_INS {
            let (drop_in, name) = path.rsplit_once('/').unwrap();
            let drop_in = layout.unit_dir.join(drop_in);
            std::fs::create_dir_all(&drop_in).unwrap();
            write_file(&drop_in, name, b"[Socket]\nSocketUser=1002\n", 0o644).unwrap();
            assert!(matches!(layout.desktop_profile(), Err(ReleaseError::DesktopProfile(_))));
            write_file(&drop_in, name, b"[Socket]\nSocketUser=1001\n", 0o644).unwrap();
        }

        let desktop = directory.join("desktop");
        for version in ["0.2.1", "0.2.2"] {
            let source = desktop.join(version);
            write_desktop_release(&signer, &source, version);
            install_with_key(&source, &layout, &signer.public()).unwrap();
        }
        assert_eq!(current_version(&layout).as_deref(), Some("0.2.2"));

        let older = directory.join("direct");
        signer.write_release(&older, "0.2.0");
        let (_, direct) = stage_from_dir(&older, &layout, &signer.public()).unwrap();
        let accepted = verify_installed(&layout.version_dir("0.2.2"), &signer.public()).unwrap();
        assert!(matches!(
            check_new_unit_destinations(&layout, &direct, &accepted),
            Err(ReleaseError::DesktopProfile(_))
        ));
        assert!(matches!(activate(&layout, "0.2.0", &signer.public()), Err(ReleaseError::DesktopProfile(_))));
        assert_eq!(current_version(&layout).as_deref(), Some("0.2.2"));
        activate(&layout, "0.2.1", &signer.public()).unwrap();
        assert_eq!(current_version(&layout).as_deref(), Some("0.2.1"));
        let signed_release = desktop.join("0.2.1");
        for (dir, name) in [
            (&layout.unit_dir, RENDERER_UNIT),
            (&layout.unit_dir, SOCKET_UNIT),
            (&layout.user_unit_dir, CONNECTOR_UNIT),
            (&layout.unit_dir, PROBE_UNIT),
            (&layout.unit_dir, PROBE_SOCKET),
        ] {
            let source = if matches!(name, PROBE_UNIT | PROBE_SOCKET) { DESKTOP_PROBE_DIR } else { DESKTOP_UNITS_DIR };
            assert_eq!(
                std::fs::read(dir.join(name)).unwrap(),
                std::fs::read(signed_release.join(source).join(name)).unwrap()
            );
        }
        write_file(&directory, "no-key-override", signer.public_base64().as_bytes(), 0o600).unwrap();
        // Simulate private directories left by a bootstrap with umask 0077.
        for dir in [
            layout.user_unit_dir.clone(),
            layout.user_unit_dir.join(format!("{CONNECTOR_UNIT}.d")),
            layout.user_unit_dir.join("graphical-session.target.wants"),
        ] {
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::set_permissions(&dir, Permissions::from_mode(0o700)).unwrap();
        }
        prepare_desktop_profile(&layout, &DesktopProfile::new(1001, "seat0".into()).unwrap()).unwrap();
        for dir in [
            layout.user_unit_dir.clone(),
            layout.user_unit_dir.join(format!("{CONNECTOR_UNIT}.d")),
            layout.user_unit_dir.join("graphical-session.target.wants"),
        ] {
            assert_eq!(dir.symlink_metadata().unwrap().mode() & 0o777, 0o755);
        }
        assert_eq!(
            std::fs::read_link(layout.user_unit_dir.join(format!("graphical-session.target.wants/{CONNECTOR_UNIT}")))
                .unwrap(),
            Path::new("..").join(CONNECTOR_UNIT)
        );
        verify_desktop_probe(&layout).unwrap();
        let connector_dir = layout.user_unit_dir.join(format!("{CONNECTOR_UNIT}.d"));
        write_file(&connector_dir, "10-tilecast-desktop-user.conf", b"[Unit]\nConditionUser=1002\n", 0o644).unwrap();
        assert!(matches!(verify_desktop_probe(&layout), Err(ReleaseError::DesktopProfile(_))));
        write_file(&connector_dir, "10-tilecast-desktop-user.conf", b"[Unit]\nConditionUser=1001\n", 0o644).unwrap();
        verify_desktop_probe(&layout).unwrap();
        write_file(&layout.unit_dir, PROBE_SOCKET, b"[Socket]\n# local change\n", 0o644).unwrap();
        assert!(matches!(verify_desktop_probe(&layout), Err(ReleaseError::DesktopProfile(_))));
    }

    #[test]
    fn a_desktop_installation_refuses_an_older_profile_and_missing_configuration() {
        let root = tempfile::tempdir().unwrap();
        let signer = Signer::new();
        let source = root.path().join("older-release");
        signer.write_release(&source, "0.2.0");
        let layout = layout(root.path());
        let (_, release) = install_with_key(&source, &layout, &signer.public()).unwrap();
        assert!(matches!(require_profile_files(true, &release), Err(ReleaseError::DesktopProfile(_))));
        write_file(&layout.unit_dir, SOCKET_UNIT, b"[Socket]\n", 0o644).unwrap();
        assert!(matches!(install_system_files(&layout, &release), Err(ReleaseError::DesktopProfile(_))));
    }

    #[test]
    fn a_signed_release_installs_once_and_switches_current() {
        let root = tempfile::tempdir().unwrap();
        let signer = Signer::new();
        let source = root.path().join("unpacked");
        signer.write_release(&source, "0.2.0");
        let layout = layout(root.path());

        let (outcome, _) = install_with_key(&source, &layout, &signer.public()).unwrap();
        assert_eq!(outcome, InstallOutcome::Installed { version: "0.2.0".into(), previous: None });
        assert_eq!(std::fs::read_link(layout.current()).unwrap(), PathBuf::from("0.2.0"));
        let installed = layout.install_root.join("0.2.0");
        verify_installed(&installed, &signer.public()).unwrap();
        let mode = std::fs::metadata(installed.join("bin/tilecastd")).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o755);
        assert!(layout.unit_dir.join("tilecast-edge.service").exists());
        assert!(layout.unit_dir.join("tilecast-edge-update.socket").exists());
        assert!(layout.sysusers_dir.join("tilecast-edge.conf").exists());
        assert!(layout.udev_rules_dir.join("70-tilecast-display.rules").exists());
        assert!(layout.modules_load_dir.join("tilecast-edge.conf").exists());
        assert!(layout.user_unit_dir.join("tilecast-session-bridge.service").exists());
        assert_eq!(
            std::fs::read_link(layout.user_unit_dir.join("default.target.wants/tilecast-session-bridge.path")).unwrap(),
            PathBuf::from("../tilecast-session-bridge.path"),
        );
        assert!(!layout.install_root.join("0.2.0.staging").exists());

        let (again, _) = install_with_key(&source, &layout, &signer.public()).unwrap();
        assert_eq!(again, InstallOutcome::AlreadyInstalled { version: "0.2.0".into() });

        std::fs::write(installed.join("share/extra"), b"x").unwrap();
        assert!(matches!(verify_installed(&installed, &signer.public()), Err(ReleaseError::InstalledCorrupt(_))));
        assert!(matches!(install_with_key(&source, &layout, &signer.public()), Err(ReleaseError::InstalledCorrupt(_))));
    }

    #[test]
    fn staging_never_touches_what_runs() {
        let root = tempfile::tempdir().unwrap();
        let signer = Signer::new();
        let layout = layout(root.path());
        let first = root.path().join("first");
        signer.write_release(&first, "0.1.0");
        install_with_key(&first, &layout, &signer.public()).unwrap();
        let units_before = std::fs::read(layout.unit_dir.join("tilecast-edge.service")).unwrap();

        let second = root.path().join("second");
        signer.write_release(&second, "0.2.0");
        std::fs::write(second.join("packaging/systemd/tilecast-edge.service"), b"[Unit]\n# 0.2.0\n").unwrap();
        let manifest = crate::testing::rehash(&second);
        signer.sign(&second, &serde_json::to_vec_pretty(&manifest).unwrap());
        let (outcome, _) = stage_from_dir(&second, &layout, &signer.public()).unwrap();
        assert_eq!(outcome, StageOutcome::Staged { version: "0.2.0".into() });
        assert_eq!(current_version(&layout).as_deref(), Some("0.1.0"), "staging does not activate");
        assert_eq!(std::fs::read(layout.unit_dir.join("tilecast-edge.service")).unwrap(), units_before);

        activate(&layout, "0.2.0", &signer.public()).unwrap();
        assert_eq!(current_version(&layout).as_deref(), Some("0.2.0"));
        assert_eq!(std::fs::read(layout.unit_dir.join("tilecast-edge.service")).unwrap(), b"[Unit]\n# 0.2.0\n");
        // Back again: activation is how a rollback restores the previous system files.
        activate(&layout, "0.1.0", &signer.public()).unwrap();
        assert_eq!(std::fs::read(layout.unit_dir.join("tilecast-edge.service")).unwrap(), units_before);
        assert_eq!(installed_versions(&layout).unwrap(), vec!["0.2.0".to_owned(), "0.1.0".to_owned()]);

        assert!(remove_version(&layout, "0.1.0").is_err(), "current is never removed");
        remove_version(&layout, "0.2.0").unwrap();
        assert_eq!(installed_versions(&layout).unwrap(), vec!["0.1.0".to_owned()]);
        assert!(matches!(activate(&layout, "0.2.0", &signer.public()), Err(ReleaseError::NotInstalled(_))));
    }

    #[test]
    fn tampered_releases_are_refused_before_anything_is_written() {
        let root = tempfile::tempdir().unwrap();
        let signer = Signer::new();
        let layout = layout(root.path());

        let source = root.path().join("tampered");
        signer.write_release(&source, "0.2.0");
        std::fs::write(source.join("bin/tilecastd"), b"bin/tilecastd 0.2.X").unwrap();
        assert!(matches!(install_with_key(&source, &layout, &signer.public()), Err(ReleaseError::DigestMismatch(_))));
        assert!(std::fs::read_link(layout.current()).is_err(), "current never points at a partial release");
        assert!(!layout.install_root.join("0.2.0").exists());
        assert!(!layout.install_root.join("0.2.0.staging").exists(), "a failed stage leaves nothing");

        let source = root.path().join("linked");
        signer.write_release(&source, "0.2.1");
        let elsewhere = root.path().join("elsewhere");
        std::fs::rename(source.join("bin/tilecastctl"), &elsewhere).unwrap();
        std::os::unix::fs::symlink(&elsewhere, source.join("bin/tilecastctl")).unwrap();
        assert!(matches!(install_with_key(&source, &layout, &signer.public()), Err(ReleaseError::FileUnavailable(_))));
    }

    #[test]
    fn leftovers_of_interrupted_staging_and_removal_are_cleared() {
        let root = tempfile::tempdir().unwrap();
        let layout = layout(root.path());
        std::fs::create_dir_all(layout.install_root.join("0.3.0.staging/bin")).unwrap();
        std::fs::create_dir_all(layout.install_root.join(".0.1.0.removing")).unwrap();
        std::fs::create_dir_all(layout.install_root.join("keep.staging")).unwrap();
        assert_eq!(remove_leftovers(&layout).unwrap(), 2);
        assert!(layout.install_root.join("keep.staging").exists(), "only version-named leftovers");
        assert!(installed_versions(&layout).unwrap().is_empty());
    }
}
