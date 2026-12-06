//! The root-owned profile shared by the system unit installer and renderer.
//!
//! This is a fixed two-line file read by systemd as an EnvironmentFile. The
//! only accepted values are a decimal UID and a plain logind seat name.

use std::io::Read as _;
use std::os::unix::fs::MetadataExt as _;
use std::path::Path;

use crate::manifest::ReleaseError;

pub const CONFIG_NAME: &str = "desktop-session.conf";
pub const RENDERER_UNIT: &str = "tilecast-renderer.service";
pub const SOCKET_UNIT: &str = "tilecast-renderer.socket";
pub const CONNECTOR_UNIT: &str = "tilecast-wayland-connector.service";
pub const PROBE_UNIT: &str = "tilecast-renderer-wayland-probe.service";
pub const PROBE_SOCKET: &str = "tilecast-renderer-wayland-probe.socket";
pub const SOCKET_OWNER_DROP_INS: [&str; 2] = [
    "tilecast-renderer.socket.d/10-tilecast-desktop-owner.conf",
    "tilecast-renderer-wayland-probe.socket.d/10-tilecast-desktop-owner.conf",
];
const CONFIG_MAX_BYTES: u64 = 128;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DesktopProfile {
    uid: u32,
    seat: String,
}

impl DesktopProfile {
    pub fn new(uid: u32, seat: String) -> Result<Self, ReleaseError> {
        if uid == 0
            || uid == u32::MAX
            || seat.len() > 32
            || !seat.starts_with("seat")
            || !seat.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        {
            return Err(ReleaseError::DesktopProfile("invalid desktop UID or seat"));
        }
        Ok(Self { uid, seat })
    }

    pub fn uid(&self) -> u32 {
        self.uid
    }

    pub(crate) fn config(&self) -> String {
        format!("TILECAST_DESKTOP_UID={}\nTILECAST_DESKTOP_SEAT={}\n", self.uid, self.seat)
    }

    pub fn socket_owner_drop_in(&self) -> String {
        format!("[Socket]\nSocketUser={}\n", self.uid)
    }

    fn parse(bytes: &str) -> Result<Self, ReleaseError> {
        let invalid = || ReleaseError::DesktopProfile("invalid desktop profile format");
        let (uid, seat) = bytes.strip_suffix('\n').and_then(|text| text.split_once('\n')).ok_or_else(invalid)?;
        let uid = uid.strip_prefix("TILECAST_DESKTOP_UID=").ok_or_else(invalid)?;
        let seat = seat.strip_prefix("TILECAST_DESKTOP_SEAT=").ok_or_else(invalid)?;
        let parsed_uid: u32 = uid.parse().map_err(|_| invalid())?;
        if parsed_uid.to_string() != uid {
            return Err(invalid());
        }
        Self::new(parsed_uid, seat.to_owned())
    }

    pub fn read(path: &Path) -> Result<Option<Self>, ReleaseError> {
        Self::read_owned(path, 0)
    }

    fn read_owned(path: &Path, owner: u32) -> Result<Option<Self>, ReleaseError> {
        match std::fs::symlink_metadata(path) {
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.into()),
        }
        let (file, _) = edge_platform::fs::open_regular_no_links(path, CONFIG_MAX_BYTES)?
            .ok_or(ReleaseError::DesktopProfile("desktop profile must be a bounded regular file without links"))?;
        let metadata = file.metadata()?;
        if metadata.uid() != owner || metadata.mode() & 0o7777 != 0o600 || metadata.nlink() != 1 {
            return Err(ReleaseError::DesktopProfile("desktop profile must be root-owned with mode 0600"));
        }
        let mut text = String::new();
        file.take(CONFIG_MAX_BYTES + 1).read_to_string(&mut text)?;
        if text.len() as u64 > CONFIG_MAX_BYTES {
            return Err(ReleaseError::DesktopProfile("desktop profile exceeds the size limit"));
        }
        Self::parse(&text).map(Some)
    }
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt as _;

    use super::*;
    use crate::install::write_atomic;

    #[test]
    fn config_contains_only_a_decimal_uid_and_a_logind_seat() {
        let profile = DesktopProfile::new(1001, "seat-signage".into()).unwrap();
        assert_eq!(DesktopProfile::parse(&profile.config()).unwrap(), profile);
        assert!(DesktopProfile::new(0, "seat0".into()).is_err());
        assert!(DesktopProfile::new(1001, "seat/%i".into()).is_err());
        assert!(DesktopProfile::parse("TILECAST_DESKTOP_UID=+1001\nTILECAST_DESKTOP_SEAT=seat0\n").is_err());
        assert!(DesktopProfile::parse(&format!("{}LD_PRELOAD=host.so\n", profile.config())).is_err());
    }

    #[test]
    fn config_refuses_links_unexpected_owners_and_write_access() {
        let root = tempfile::tempdir().unwrap();
        let directory = root.path().canonicalize().unwrap();
        let owner = std::fs::metadata(&directory).unwrap().uid();
        let profile = DesktopProfile::new(1001, "seat0".into()).unwrap();
        let path = directory.join(CONFIG_NAME);
        assert_eq!(DesktopProfile::read_owned(&path, owner).unwrap(), None);
        write_atomic(&directory, CONFIG_NAME, profile.config().as_bytes(), 0o600).unwrap();
        assert_eq!(DesktopProfile::read_owned(&path, owner).unwrap(), Some(profile));
        assert!(DesktopProfile::read_owned(&path, owner ^ 1).is_err());
        let link = directory.join("link.conf");
        std::os::unix::fs::symlink(&path, &link).unwrap();
        assert!(DesktopProfile::read_owned(&link, owner).is_err());
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o620)).unwrap();
        assert!(DesktopProfile::read_owned(&path, owner).is_err());
    }
}
