//! Shared release versions and detached release signatures. The authenticated
//! release code selects a single algorithm. The signature contents never
//! select or weaken the pinned policy.

pub mod version;

use std::sync::LazyLock;

use aws_lc_rs::signature::{ED25519, ML_DSA_65, UnparsedPublicKey};
use base64::{Engine as _, engine::general_purpose::STANDARD};

pub const MAX_SIGNATURE_BYTES: usize = 4608;
const ALGORITHM: &str = "ML-DSA-65";
const PUBLIC_KEY_BYTES: usize = 1952;
const OFFICIAL_POLICY: &str = include_str!("../../../apps/server/internal/releasesignature/player-release-policy.txt");

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SignatureError {
    InvalidPolicy,
    Malformed,
    Invalid,
}

#[derive(Debug, Default)]
pub struct Policy(Option<(u64, Vec<u8>)>);

impl Policy {
    pub fn parse(value: &str) -> Result<Self, SignatureError> {
        if value.is_empty() {
            return Ok(Self::default());
        }
        let (algorithm, rest) = value.trim().split_once(':').ok_or(SignatureError::InvalidPolicy)?;
        let (last, key) = rest.split_once(':').ok_or(SignatureError::InvalidPolicy)?;
        let last_legacy: u64 = last.parse().map_err(|_| SignatureError::InvalidPolicy)?;
        if algorithm != ALGORITHM || !(1..2_100_000_000).contains(&last_legacy) || last_legacy.to_string() != last {
            return Err(SignatureError::InvalidPolicy);
        }
        let key = STANDARD.decode(key).map_err(|_| SignatureError::InvalidPolicy)?;
        if key.len() != PUBLIC_KEY_BYTES {
            return Err(SignatureError::InvalidPolicy);
        }
        Ok(Self(Some((last_legacy, key))))
    }

    pub fn verify(
        &self,
        bytes: &[u8],
        signature: &[u8],
        version_code: u64,
        legacy_key: &[u8; 32],
    ) -> Result<(), SignatureError> {
        if signature.is_empty() || signature.len() > MAX_SIGNATURE_BYTES {
            return Err(SignatureError::Malformed);
        }
        let signature = std::str::from_utf8(signature).map_err(|_| SignatureError::Malformed)?.trim();
        if let Some((last, key)) = &self.0
            && version_code > *last
        {
            let (algorithm, encoded) = signature.split_once(':').ok_or(SignatureError::Malformed)?;
            if algorithm != ALGORITHM {
                return Err(SignatureError::Malformed);
            }
            let signature = STANDARD.decode(encoded).map_err(|_| SignatureError::Malformed)?;
            return UnparsedPublicKey::new(&ML_DSA_65, key)
                .verify(bytes, &signature)
                .map_err(|_| SignatureError::Invalid);
        }
        let signature = STANDARD.decode(signature).map_err(|_| SignatureError::Malformed)?;
        UnparsedPublicKey::new(&ED25519, legacy_key).verify(bytes, &signature).map_err(|_| SignatureError::Invalid)
    }
}

pub fn verify(bytes: &[u8], signature: &[u8], version_code: u64, legacy_key: &[u8; 32]) -> Result<(), SignatureError> {
    static POLICY: LazyLock<Result<Policy, SignatureError>> = LazyLock::new(|| {
        let official = OFFICIAL_POLICY.trim();
        let custom = option_env!("TILECAST_PLAYER_RELEASE_ML_DSA_POLICY").unwrap_or_default();
        if official.is_empty() {
            return Policy::parse(custom);
        }
        if !custom.is_empty() && custom.trim() != official {
            return Err(SignatureError::InvalidPolicy);
        }
        Policy::parse(official)
    });
    POLICY.as_ref().map_err(|error| *error)?.verify(bytes, signature, version_code, legacy_key)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn go_signatures_and_the_classical_bridge_follow_the_pinned_policy() {
        let fixture: serde_json::Value =
            serde_json::from_str(include_str!("../../../packages/player-contracts/fixtures/release-ml-dsa-65.json"))
                .expect("release fixture JSON");
        let text = |key: &str| fixture[key].as_str().expect("fixture string");
        let bridge_code = fixture["bridgeCode"].as_u64().expect("bridge version code");
        let version_code = fixture["versionCode"].as_u64().expect("release version code");
        let policy = Policy::parse(&format!("ML-DSA-65:{bridge_code}:{}", text("publicKey"))).expect("fixture policy");
        let legacy = STANDARD
            .decode(text("ed25519PublicKey"))
            .expect("legacy public key encoding")
            .try_into()
            .expect("legacy public key size");
        let message = text("message").as_bytes();
        let signature = text("signature").as_bytes();
        assert!(policy.verify(message, signature, version_code, &legacy).is_ok());
        assert!(
            policy.verify(text("bridge").as_bytes(), text("bridgeSignature").as_bytes(), bridge_code, &legacy).is_ok()
        );

        let wrong_key = STANDARD.encode([1; PUBLIC_KEY_BYTES]);
        let wrong_policy =
            Policy::parse(&format!("ML-DSA-65:{bridge_code}:{wrong_key}")).expect("wrong-key test policy");
        assert!(wrong_policy.verify(message, signature, version_code, &legacy).is_err());
        assert!(policy.verify(b"tampered", signature, version_code, &legacy).is_err());
        assert!(policy.verify(message, signature, bridge_code, &legacy).is_err());
        for bad in [b"".as_slice(), b"ML-DSA-65:!", b"ML-DSA-44:AAAA", text("wrongAlgorithmSignature").as_bytes()] {
            assert!(policy.verify(message, bad, version_code, &legacy).is_err());
        }
    }
}
