package updates

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/avast/apkparser"
	"github.com/avast/apkverifier"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/releasesignature"
)

const (
	MaxReleaseSignatureBytes = releasesignature.MaxSignatureBytes
	ApplicationID            = "org.tilecast.player"
	SupportedMinSDK          = 23
	CurrentVersionCode       = 5

	PlatformAndroid = "android"
	PlatformLinux   = "linux"
	PlatformWindows = "windows"

	// Player release families. The platform names the operating system; the
	// family names the player that installs the artifact. Linux has two: the
	// Electron Linux Player (an AppImage) and Tilecast Edge (a signed release
	// archive). Windows has one: the Windows Player (a signed MSIX package).
	// A deployment reaches only screens of its release's family.
	FamilyAndroid       = "android"
	FamilyElectronLinux = "electron-linux"
	FamilyEdge          = "edge"
	FamilyWindows       = "windows"

	AndroidArtifactName = "tilecast-player.apk"
	LinuxArtifactName   = "tilecast-player.AppImage"

	// EdgeProduct is the product of a Tilecast Edge update envelope
	// (apps/edge/crates/edge-release/src/envelope.rs).
	EdgeProduct = "tilecast-edge"
	// EdgeManifestName and its signature are the names of an uploaded Edge
	// envelope; a GitHub release carries one per architecture,
	// tilecast-edge-update-<arch>.json.
	EdgeManifestName       = "tilecast-edge-update.json"
	EdgeMaxArtifactBytes   = 4 << 30
	edgeMaxReleaseNotes    = 4000
	edgeGitHubManifestHead = "tilecast-edge-update-"

	// WindowsProduct is the product of a Windows Player update envelope. It
	// is the same schema-1 signed manifest as an Edge envelope, binding the
	// MSIX package name, size, and SHA-256; the package itself carries the
	// signed Windows publisher identity.
	WindowsProduct = "tilecast-windows"
	// WindowsManifestName and its signature are the names of an uploaded
	// Windows envelope; a GitHub release carries one per architecture,
	// tilecast-windows-update-<arch>.json.
	WindowsManifestName       = "tilecast-windows-update.json"
	WindowsMaxArtifactBytes   = 4 << 30
	windowsGitHubManifestHead = "tilecast-windows-update-"

	// Linux releases are versioned independently of Android and there is no shipped
	// baseline yet, so any positive Linux version code is acceptable.
	LinuxBaselineVersionCode = 0
)

var digestPattern = regexp.MustCompile(`^[a-f0-9]{64}$`)

// edgeVersionPattern mirrors edge_release::manifest::is_version_name. Windows
// version names share the shape. A core part has no leading zero, so 0.026.0
// cannot take the version code of 0.26.0.
var edgeVersionPattern = regexp.MustCompile(`^(?:0|[1-9][0-9]{0,8})\.(?:0|[1-9][0-9]{0,8})\.(?:0|[1-9][0-9]{0,8})(-[0-9A-Za-z.]+)?$`)

// EnvelopeArchitectures are the architectures an architecture-specific release
// (Tilecast Edge, Windows Player) is built for, in `uname -m` spelling.
var EnvelopeArchitectures = map[string]bool{"x86_64": true, "aarch64": true}

// EdgeVersionCode is the version code of an Edge version name.
func EdgeVersionCode(name string) (int64, bool) {
	return VersionCode(name)
}

// WindowsVersionCode is the version code of a Windows Player version name. It
// shares the Edge scheme; the MSIX package version is a separate deterministic
// mapping applied by the Windows release build.
func WindowsVersionCode(name string) (int64, bool) {
	return VersionCode(name)
}

// EdgeArtifactName is the archive name of an Edge release.
func EdgeArtifactName(versionName, arch string) string {
	return "tilecast-edge-" + versionName + "-" + arch + ".tar.zst"
}

// WindowsArtifactName is the MSIX package name of a Windows Player release.
func WindowsArtifactName(versionName, arch string) string {
	return "tilecast-windows-" + versionName + "-" + arch + ".msix"
}

// ArchitectureRequired reports whether a release family is built per CPU
// architecture. Android and Electron Linux releases are architecture-neutral;
// Edge and Windows releases name one architecture.
func ArchitectureRequired(family string) bool {
	return family == FamilyEdge || family == FamilyWindows
}

// ScreenMatchesRelease is the single screen/release compatibility rule: the
// families must be equal, and for an architecture-specific release the screen
// must have reported the same architecture. An unknown screen architecture is
// never assumed to match. Studio does not duplicate this rule; the server
// applies it when it resolves deployment targets.
func ScreenMatchesRelease(releaseFamily, releaseArchitecture, screenFamily, screenArchitecture string) bool {
	if releaseFamily != screenFamily {
		return false
	}
	return !ArchitectureRequired(releaseFamily) || (releaseArchitecture != "" && screenArchitecture == releaseArchitecture)
}

// Manifest describes a signed player release. Android (APK) and Linux (AppImage)
// releases share the common fields; the platform-specific fields are mutually
// exclusive and selected by Platform. Android manifests predate the platform
// field and omit it, so an empty Platform normalizes to android.
type Manifest struct {
	SchemaVersion int    `json:"schemaVersion"`
	Product       string `json:"product"`
	Platform      string `json:"platform,omitempty"`
	VersionCode   int64  `json:"versionCode"`
	VersionName   string `json:"versionName"`
	Channel       string `json:"channel"`
	ReleaseNotes  string `json:"releaseNotes"`

	// Android (APK) fields.
	ApplicationID            string `json:"applicationId,omitempty"`
	MinimumSDK               int    `json:"minimumSdk,omitempty"`
	APKAssetName             string `json:"apkAssetName,omitempty"`
	APKSizeBytes             int64  `json:"apkSizeBytes,omitempty"`
	APKSHA256                string `json:"apkSha256,omitempty"`
	SigningCertificateSHA256 string `json:"signingCertificateSha256,omitempty"`

	// Linux (AppImage and Edge archive) and Windows (MSIX) fields.
	ArtifactAssetName string `json:"artifactAssetName,omitempty"`
	ArtifactSizeBytes int64  `json:"artifactSizeBytes,omitempty"`
	ArtifactSHA256    string `json:"artifactSha256,omitempty"`

	// Envelope fields. PlayerFamily is "edge" or "windows"; Arch names the
	// release architecture. The remaining three bind an Edge archive to the
	// signed release manifest inside it; a Windows envelope leaves them empty.
	PlayerFamily          string  `json:"playerFamily,omitempty"`
	Arch                  string  `json:"arch,omitempty"`
	ReleaseManifestSHA256 string  `json:"releaseManifestSha256,omitempty"`
	SBOMSHA256            string  `json:"sbomSha256,omitempty"`
	StateSchemaVersion    int     `json:"stateSchemaVersion,omitempty"`
	MinimumUpdaterVersion *string `json:"minimumUpdaterVersion,omitempty"`
}

// NormalizedFamily returns the release family: the signed playerFamily, or
// for manifests that predate it, the family the platform always meant.
func (m Manifest) NormalizedFamily() string {
	if m.PlayerFamily != "" {
		return m.PlayerFamily
	}
	switch m.NormalizedPlatform() {
	case PlatformLinux:
		return FamilyElectronLinux
	case PlatformWindows:
		return FamilyWindows
	default:
		return FamilyAndroid
	}
}

// Architecture is the release's architecture, or "" for a family whose
// artifact is not architecture-specific.
func (m Manifest) Architecture() string {
	if ArchitectureRequired(m.NormalizedFamily()) {
		return m.Arch
	}
	return ""
}

// NormalizedPlatform returns the platform, defaulting an empty value (legacy
// Android manifests) to android.
func (m Manifest) NormalizedPlatform() string {
	if m.Platform == "" {
		return PlatformAndroid
	}
	return m.Platform
}

// AssetName returns the release artifact filename for the manifest's platform.
// Only Android uses the APK fields; every other platform uses the artifact
// fields.
func (m Manifest) AssetName() string {
	if m.NormalizedPlatform() == PlatformAndroid {
		return m.APKAssetName
	}
	return m.ArtifactAssetName
}

// ArtifactSize returns the release artifact byte size for the manifest's platform.
func (m Manifest) ArtifactSize() int64 {
	if m.NormalizedPlatform() == PlatformAndroid {
		return m.APKSizeBytes
	}
	return m.ArtifactSizeBytes
}

// ArtifactHash returns the lowercased artifact SHA-256 for the manifest's platform.
func (m Manifest) ArtifactHash() string {
	if m.NormalizedPlatform() == PlatformAndroid {
		return strings.ToLower(m.APKSHA256)
	}
	return strings.ToLower(m.ArtifactSHA256)
}

// artifactSuffix maps a release family to the cache-file extension used on disk.
func artifactSuffix(family string) string {
	switch family {
	case FamilyEdge:
		return ".tar.zst"
	case FamilyWindows:
		return ".msix"
	case FamilyElectronLinux:
		return ".appimage"
	default:
		return ".apk"
	}
}

// ArtifactFileName is the generated on-disk name for a release artifact.
func ArtifactFileName(id uuid.UUID, family string) string {
	return id.String() + artifactSuffix(family)
}

// baselineVersionCode is the highest version code considered "already shipped"
// for a family; a valid release must be strictly newer than it.
func baselineVersionCode(family string) int64 {
	if family == FamilyAndroid {
		return CurrentVersionCode
	}
	return LinuxBaselineVersionCode
}

// manifestStateSchema is the Edge state schema to persist, or SQL NULL.
func manifestStateSchema(m Manifest) any {
	if m.NormalizedFamily() == FamilyEdge {
		return m.StateSchemaVersion
	}
	return nil
}

// manifestApplicationID / manifestMinimumSDK return the value to persist,
// yielding SQL NULL for releases which have no APK metadata (every platform
// but Android).
func manifestApplicationID(m Manifest) any {
	if m.NormalizedPlatform() == PlatformAndroid {
		return m.ApplicationID
	}
	return nil
}

func manifestMinimumSDK(m Manifest) any {
	if m.NormalizedPlatform() == PlatformAndroid {
		return m.MinimumSDK
	}
	return nil
}

type Config struct {
	Root                  string
	TrustedPublicKey      string
	MLDSAPolicy           string
	MaxAPKBytes           int64
	GitHubClientID        string
	GitHubTokenConfigured bool
}

type Service struct {
	db       *pgxpool.Pool
	provider Provider
	root     string
	key      ed25519.PublicKey
	policy   releasesignature.Policy
	maxAPK   int64
	github   *githubAuthorization
	// Serialize artifact replacement with Purge's post-commit file removal.
	uploadMu sync.Mutex
}

type ImportedRelease struct {
	ID                 uuid.UUID
	Manifest           Manifest
	Source             string
	CacheStatus        string
	VerificationStatus string
	Duplicate          bool
}

func (s *Service) ManifestKeyConfigured() bool {
	return len(s.key) == ed25519.PublicKeySize || s.policy.Configured()
}
func (s *Service) MaximumUploadBytes() int64 { return s.maxAPK + (256 << 10) }
func (s *Service) MaximumAPKBytes() int64    { return s.maxAPK }

func NewService(db *pgxpool.Pool, provider Provider, cfg Config) (*Service, error) {
	if err := os.MkdirAll(cfg.Root, 0o750); err != nil {
		return nil, fmt.Errorf("create update cache: %w", err)
	}
	var key ed25519.PublicKey
	if strings.TrimSpace(cfg.TrustedPublicKey) != "" {
		decoded, err := base64.StdEncoding.DecodeString(strings.TrimSpace(cfg.TrustedPublicKey))
		if err != nil || len(decoded) != ed25519.PublicKeySize {
			return nil, errors.New("TILECAST_UPDATE_MANIFEST_PUBLIC_KEY must be a base64 Ed25519 public key")
		}
		key = ed25519.PublicKey(decoded)
	}
	github, err := newGitHubAuthorization(provider, cfg.Root, cfg.GitHubClientID, cfg.GitHubTokenConfigured)
	if err != nil {
		return nil, err
	}
	policy, err := releasesignature.ConfiguredPolicy(cfg.MLDSAPolicy)
	if err != nil {
		return nil, fmt.Errorf("TILECAST_PLAYER_RELEASE_ML_DSA_POLICY: %w", err)
	}
	return &Service{db: db, provider: provider, root: cfg.Root, key: key, policy: policy, maxAPK: cfg.MaxAPKBytes, github: github}, nil
}

func ParseAndVerifyManifest(raw, signature []byte, key ed25519.PublicKey) (Manifest, error) {
	return parseAndVerifyManifest(raw, signature, key, releasesignature.Policy{})
}

func (s *Service) VerifyManifest(raw, signature []byte) (Manifest, error) {
	return parseAndVerifyManifest(raw, signature, s.key, s.policy)
}

// BootstrapReleaseKey is the same pinned policy used by release discovery.
func (s *Service) BootstrapReleaseKey() (int64, string, error) {
	return s.policy.BootstrapKey()
}

// nativeSigningBridge is the one pinned bridge that teaches the native
// updater to verify ML-DSA-65. Android and legacy Electron use other paths.
func (s *Service) nativeSigningBridge(family string) int64 {
	if s == nil || (family != FamilyEdge && family != FamilyWindows) {
		return 0
	}
	return s.policy.LegacyCutoff()
}

// RequiredNativeBridge returns the minimum updater version code for a
// post-quantum native release. Historical releases have no new prerequisite.
func (s *Service) RequiredNativeBridge(family string, code int64) int64 {
	bridge := s.nativeSigningBridge(family)
	if code > bridge {
		return bridge
	}
	return 0
}

func (s *Service) RequiresPostQuantum(code int64) bool { return s.policy.RequiresPostQuantum(code) }

func parseAndVerifyManifest(raw, signature []byte, key ed25519.PublicKey, policy releasesignature.Policy) (Manifest, error) {
	if len(raw) == 0 || len(raw) > 128<<10 {
		return Manifest{}, errors.New("missing or oversized update manifest")
	}
	var manifest Manifest
	decoder := json.NewDecoder(strings.NewReader(string(raw)))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&manifest); err != nil {
		return Manifest{}, errors.New("invalid update manifest")
	}
	if decoder.Decode(&struct{}{}) != io.EOF {
		return Manifest{}, errors.New("update manifest must contain one JSON object")
	}
	if err := policy.Verify(raw, signature, manifest.VersionCode, key); err != nil {
		return Manifest{}, err
	}
	if manifest.SchemaVersion != 1 || manifest.VersionName == "" {
		return Manifest{}, errors.New("update manifest metadata is invalid")
	}
	if manifest.Channel != "stable" && manifest.Channel != "beta" {
		return Manifest{}, errors.New("update channel is invalid")
	}
	if manifest.MinimumUpdaterVersion != nil && manifest.NormalizedFamily() != FamilyEdge {
		return Manifest{}, errors.New("minimum updater version is only supported for Edge releases")
	}
	switch manifest.NormalizedFamily() {
	case FamilyEdge:
		if err := validateEdgeManifest(manifest); err != nil {
			return Manifest{}, err
		}
		return manifest, nil
	case FamilyWindows:
		if err := validateWindowsManifest(manifest); err != nil {
			return Manifest{}, err
		}
		return manifest, nil
	}
	// Electron and Android manifests carry none of the envelope fields, and an
	// explicit family must agree with the platform.
	if manifest.Product != "tilecast-player" || manifest.Arch != "" || manifest.ReleaseManifestSHA256 != "" || manifest.SBOMSHA256 != "" || manifest.StateSchemaVersion != 0 {
		return Manifest{}, errors.New("update manifest metadata is invalid")
	}
	if manifest.PlayerFamily != "" && manifest.PlayerFamily != map[string]string{PlatformLinux: FamilyElectronLinux, PlatformAndroid: FamilyAndroid, PlatformWindows: FamilyWindows}[manifest.NormalizedPlatform()] {
		return Manifest{}, errors.New("update manifest player family does not match its platform")
	}
	switch manifest.NormalizedPlatform() {
	case PlatformLinux:
		// Linux manifests carry no APK-specific fields.
		if manifest.ApplicationID != "" || manifest.MinimumSDK != 0 || manifest.APKAssetName != "" || manifest.APKSizeBytes != 0 || manifest.APKSHA256 != "" || manifest.SigningCertificateSHA256 != "" {
			return Manifest{}, errors.New("linux update manifest must not carry android fields")
		}
		if manifest.ArtifactAssetName != LinuxArtifactName || manifest.ArtifactSizeBytes <= 0 || !digestPattern.MatchString(strings.ToLower(manifest.ArtifactSHA256)) || manifest.VersionCode <= LinuxBaselineVersionCode {
			return Manifest{}, errors.New("update manifest metadata is invalid or not newer than this Tilecast Player baseline")
		}
	case PlatformWindows:
		// A Windows release is always an envelope; reaching here means the
		// family did not select the envelope branch.
		return Manifest{}, errors.New("windows update manifest must be a signed Windows Player envelope")
	default:
		// Android manifests carry no Linux artifact fields.
		if manifest.ArtifactAssetName != "" || manifest.ArtifactSizeBytes != 0 || manifest.ArtifactSHA256 != "" {
			return Manifest{}, errors.New("android update manifest must not carry linux fields")
		}
		if manifest.ApplicationID != ApplicationID || manifest.VersionCode <= CurrentVersionCode || manifest.APKAssetName != AndroidArtifactName || manifest.APKSizeBytes <= 0 || !digestPattern.MatchString(strings.ToLower(manifest.APKSHA256)) || !digestPattern.MatchString(strings.ToLower(manifest.SigningCertificateSHA256)) {
			return Manifest{}, errors.New("update manifest metadata is invalid or not newer than this Tilecast Player baseline")
		}
		if manifest.MinimumSDK < SupportedMinSDK || manifest.MinimumSDK > 35 {
			return Manifest{}, errors.New("update minimum SDK is unsupported")
		}
		// Android releases before the unified release carry any increasing
		// versionCode. From the cutover on, the code and channel follow the
		// shared ordering so a Beta can update to the next Beta or Stable.
		if !validateVersionIdentity(manifest) {
			return Manifest{}, errors.New("update version name, version code, and channel do not agree")
		}
	}
	return manifest, nil
}

// validateEdgeManifest applies the Tilecast Edge envelope rules, the same ones
// the screen and its update helper apply (edge_release::envelope).
func validateEdgeManifest(m Manifest) error {
	if m.Product != EdgeProduct || m.NormalizedPlatform() != PlatformLinux {
		return errors.New("edge update envelope is not a Tilecast Edge update")
	}
	if m.ApplicationID != "" || m.MinimumSDK != 0 || m.APKAssetName != "" || m.APKSizeBytes != 0 || m.APKSHA256 != "" || m.SigningCertificateSHA256 != "" {
		return errors.New("edge update envelope must not carry android fields")
	}
	if !EnvelopeArchitectures[m.Arch] {
		return errors.New("edge update envelope architecture is invalid")
	}
	code, ok := EdgeVersionCode(m.VersionName)
	if !ok || code != m.VersionCode || m.VersionCode <= LinuxBaselineVersionCode || !validateVersionIdentity(m) {
		return errors.New("edge update envelope version is invalid")
	}
	if len(m.ReleaseNotes) > edgeMaxReleaseNotes {
		return errors.New("edge update envelope release notes are too long")
	}
	if m.ArtifactAssetName != EdgeArtifactName(m.VersionName, m.Arch) || m.ArtifactSizeBytes <= 0 || m.ArtifactSizeBytes > EdgeMaxArtifactBytes {
		return errors.New("edge update envelope artifact is invalid")
	}
	if !digestPattern.MatchString(m.ArtifactSHA256) || !digestPattern.MatchString(m.ReleaseManifestSHA256) || !digestPattern.MatchString(m.SBOMSHA256) {
		return errors.New("edge update envelope digests are invalid")
	}
	if m.StateSchemaVersion <= 0 {
		return errors.New("edge update envelope state schema version is invalid")
	}
	if m.MinimumUpdaterVersion != nil {
		minimum, ok := EdgeVersionCode(*m.MinimumUpdaterVersion)
		if !ok || minimum <= 0 || minimum >= code {
			return errors.New("edge update envelope minimum updater version must be an older Edge version")
		}
	}
	return nil
}

// validateWindowsManifest applies the Windows Player envelope rules: the same
// schema-1 signed manifest as an Edge envelope, binding the MSIX package
// name, size, and SHA-256. The Edge-only fields that bind an archive to the
// release manifest inside it must be absent; the package itself carries the
// signed Windows publisher identity.
func validateWindowsManifest(m Manifest) error {
	if m.Product != WindowsProduct || m.NormalizedPlatform() != PlatformWindows {
		return errors.New("windows update envelope is not a Windows Player update")
	}
	if m.ApplicationID != "" || m.MinimumSDK != 0 || m.APKAssetName != "" || m.APKSizeBytes != 0 || m.APKSHA256 != "" || m.SigningCertificateSHA256 != "" {
		return errors.New("windows update envelope must not carry android fields")
	}
	if !EnvelopeArchitectures[m.Arch] {
		return errors.New("windows update envelope architecture is invalid")
	}
	code, ok := WindowsVersionCode(m.VersionName)
	if !ok || code != m.VersionCode || m.VersionCode <= LinuxBaselineVersionCode || !validateVersionIdentity(m) {
		return errors.New("windows update envelope version is invalid")
	}
	if len(m.ReleaseNotes) > edgeMaxReleaseNotes {
		return errors.New("windows update envelope release notes are too long")
	}
	if m.ArtifactAssetName != WindowsArtifactName(m.VersionName, m.Arch) || m.ArtifactSizeBytes <= 0 || m.ArtifactSizeBytes > WindowsMaxArtifactBytes {
		return errors.New("windows update envelope artifact is invalid")
	}
	if !digestPattern.MatchString(m.ArtifactSHA256) {
		return errors.New("windows update envelope digest is invalid")
	}
	if m.ReleaseManifestSHA256 != "" || m.SBOMSHA256 != "" || m.StateSchemaVersion != 0 {
		return errors.New("windows update envelope must not carry edge release-manifest fields")
	}
	return nil
}

// ImportUpload verifies a locally uploaded release with the same manifest and
// artifact checks used for GitHub releases (plus APK package/signing-certificate
// checks for Android). The caller owns artifactPath and may remove it after this
// method returns.
func (s *Service) ImportUpload(ctx context.Context, artifactPath, artifactName string, raw, signature []byte, importedBy *uuid.UUID) (ImportedRelease, error) {
	manifest, err := s.VerifyManifest(raw, signature)
	if err != nil {
		return ImportedRelease{}, err
	}
	if artifactName != manifest.AssetName() {
		return ImportedRelease{}, errors.New("the uploaded artifact is not the one the signed manifest names")
	}
	platform := manifest.NormalizedPlatform()
	family := manifest.NormalizedFamily()
	architecture := manifest.Architecture()
	artifactSize := manifest.ArtifactSize()
	artifactHash := manifest.ArtifactHash()
	if artifactSize > s.maxAPK {
		return ImportedRelease{}, errors.New("release artifact exceeds the configured player update size limit")
	}
	info, err := os.Stat(artifactPath)
	if err != nil || !info.Mode().IsRegular() || info.Size() != artifactSize {
		return ImportedRelease{}, errors.New("release artifact size does not match the signed manifest")
	}

	id := uuid.New()
	suffix := artifactSuffix(family)
	part := filepath.Join(s.root, id.String()+suffix+".part")
	final := filepath.Join(s.root, id.String()+suffix)
	input, err := os.Open(artifactPath)
	if err != nil {
		return ImportedRelease{}, errors.New("uploaded release artifact could not be read")
	}
	output, err := os.OpenFile(part, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o640)
	if err != nil {
		input.Close()
		return ImportedRelease{}, err
	}
	hash := sha256.New()
	written, copyErr := io.Copy(io.MultiWriter(output, hash), io.LimitReader(input, s.maxAPK+1))
	inputErr := input.Close()
	syncErr := output.Sync()
	closeErr := output.Close()
	if copyErr != nil || inputErr != nil || syncErr != nil || closeErr != nil || written != artifactSize || hex.EncodeToString(hash.Sum(nil)) != artifactHash {
		_ = os.Remove(part)
		return ImportedRelease{}, errors.New("release artifact size or SHA-256 verification failed")
	}
	if platform == PlatformAndroid {
		if err := verifyAPK(part, manifest); err != nil {
			_ = os.Remove(part)
			return ImportedRelease{}, err
		}
	}

	defer os.Remove(part) //nolint:errcheck
	s.uploadMu.Lock()
	defer s.uploadMu.Unlock()
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return ImportedRelease{}, err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	var existingID uuid.UUID
	var existingHash, existingCert, existingVerification, existingCache, existingSource string
	var existingRaw []byte
	var existingSignature string
	err = tx.QueryRow(ctx, `SELECT id,apk_sha256,signing_certificate_sha256,verification_status,cache_status,source,manifest_bytes,manifest_signature FROM player_releases WHERE player_family=$1 AND architecture=$2 AND version_code=$3 FOR UPDATE`, family, architecture, manifest.VersionCode).Scan(&existingID, &existingHash, &existingCert, &existingVerification, &existingCache, &existingSource, &existingRaw, &existingSignature)
	if err == nil {
		if existingHash == artifactHash && existingCert == strings.ToLower(manifest.SigningCertificateSHA256) && existingVerification == "verified" && existingCache == "cached" {
			return ImportedRelease{ID: existingID, Manifest: manifest, Source: existingSource, CacheStatus: existingCache, VerificationStatus: existingVerification, Duplicate: true}, nil
		}
		// A restored direct upload has no provider URL. Recover only the
		// original signed release and keep its ID for existing deployments.
		// Pre-release-family Android and Linux rows stored only JSONB and
		// the original detached signature. A freshly verified signature
		// matching that signature proves the original bytes in that case.
		legacyManifest := existingRaw == nil && (family == FamilyAndroid || family == FamilyElectronLinux)
		if existingSource == "upload" && existingCache == "missing" && existingVerification == "verified_manifest" &&
			existingHash == artifactHash && existingCert == strings.ToLower(manifest.SigningCertificateSHA256) &&
			(legacyManifest || bytes.Equal(existingRaw, raw)) && existingSignature == strings.TrimSpace(string(signature)) {
			if _, err := tx.Exec(ctx, `UPDATE player_releases SET cache_status='cached',cache_downloaded_bytes=$2,verification_status='verified',verification_error=NULL,manifest_bytes=$3,updated_at=now() WHERE id=$1`, existingID, written, raw); err != nil {
				return ImportedRelease{}, err
			}
			if err := os.Rename(part, filepath.Join(s.root, ArtifactFileName(existingID, family))); err != nil {
				return ImportedRelease{}, err
			}
			if err := tx.Commit(ctx); err != nil {
				return ImportedRelease{}, err
			}
			return ImportedRelease{ID: existingID, Manifest: manifest, Source: existingSource, CacheStatus: "cached", VerificationStatus: "verified"}, nil
		}
		return ImportedRelease{}, errors.New("this version code already exists with different or invalid release data")
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		_ = os.Remove(part)
		return ImportedRelease{}, err
	}
	if err := tx.Rollback(ctx); err != nil {
		return ImportedRelease{}, err
	}
	var latestVersion int64
	if err := s.db.QueryRow(ctx, `SELECT COALESCE(max(version_code),$1) FROM player_releases WHERE player_family=$2 AND architecture=$3`, baselineVersionCode(family), family, architecture).Scan(&latestVersion); err != nil {
		_ = os.Remove(part)
		return ImportedRelease{}, err
	}
	// A fleet may need the classical bridge after a newer signed release was
	// imported. The exact verified bridge is the only historical upload
	// exception; the existing per-version conflict and rollout checks remain.
	if manifest.VersionCode <= latestVersion && manifest.VersionCode != s.nativeSigningBridge(family) {
		_ = os.Remove(part)
		return ImportedRelease{}, errors.New("player release version code must be newer than every imported release")
	}
	if err := os.Rename(part, final); err != nil {
		_ = os.Remove(part)
		return ImportedRelease{}, err
	}
	_, err = s.db.Exec(ctx, `INSERT INTO player_releases(id,platform,player_family,architecture,channel,version_code,version_name,application_id,minimum_sdk,release_notes,published_at,apk_name,apk_size,apk_sha256,signing_certificate_sha256,manifest,manifest_bytes,manifest_signature,state_schema_version,cache_status,verification_status,source,imported_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),$11,$12,$13,$14,$15::jsonb,$16,$17,$18,'cached','verified','upload',$19)`, id, platform, family, architecture, manifest.Channel, manifest.VersionCode, manifest.VersionName, manifestApplicationID(manifest), manifestMinimumSDK(manifest), manifest.ReleaseNotes, manifest.AssetName(), artifactSize, artifactHash, strings.ToLower(manifest.SigningCertificateSHA256), string(raw), raw, strings.TrimSpace(string(signature)), manifestStateSchema(manifest), importedBy)
	if err != nil {
		_ = os.Remove(final)
		return ImportedRelease{}, err
	}
	return ImportedRelease{ID: id, Manifest: manifest, Source: "upload", CacheStatus: "cached", VerificationStatus: "verified"}, nil
}

// rejectedPrefix starts the recorded status of a check that read the release
// list but rejected an asset in it. It tells a rejection from a failure.
const rejectedPrefix = "Rejected release asset: "

func (s *Service) Check(ctx context.Context) error {
	var etag string
	var previousFailed bool
	trustPolicy := s.policy.VerificationIdentity(s.key)
	// A rejection is not a failed check: the release list was read, and a
	// rejected asset stays rejected until the release list or trust policy
	// changes. A previous provider failure also invalidates the ETag.
	_ = s.db.QueryRow(ctx, `SELECT CASE WHEN trust_policy=$2 THEN COALESCE(etag,'') ELSE '' END,safe_error IS NOT NULL AND safe_error NOT LIKE $1 FROM update_provider_state WHERE provider='github'`, rejectedPrefix+"%", trustPolicy).Scan(&etag, &previousFailed)
	if previousFailed {
		etag = ""
	}
	result, err := s.provider.Releases(ctx, etag)
	if err != nil {
		_, _ = s.db.Exec(ctx, `INSERT INTO update_provider_state(provider,last_checked_at,safe_error,updated_at)VALUES('github',now(),$1,now()) ON CONFLICT(provider) DO UPDATE SET last_checked_at=now(),safe_error=$1,updated_at=now()`, safeError(err))
		return err
	}
	if result.NotModified {
		if etag == "" {
			return errors.New("GitHub returned an unchanged listing without a saved ETag")
		}
		// An unchanged release list leaves a recorded rejection in place.
		// Do not clear an error from a concurrent check.
		_, err := s.db.Exec(ctx, `UPDATE update_provider_state SET last_checked_at=now(),updated_at=now() WHERE provider='github' AND etag=$1 AND trust_policy=$2`, etag, trustPolicy)
		return err
	}
	// The stored document is the releases that carry player assets, not the
	// whole repository history: Server images and WPE prebuilds are releases
	// too, and a deep history must not bloat this row.
	playerReleases := make([]ProviderRelease, 0, len(result.Releases))
	for _, release := range result.Releases {
		if len(releaseSpecs(release.Assets)) > 0 {
			playerReleases = append(playerReleases, release)
		}
	}
	encoded, err := json.Marshal(playerReleases)
	if err != nil {
		return fmt.Errorf("encode GitHub release response: %w", err)
	}
	var imported int
	var problems []error
	transient := false
	for _, release := range playerReleases {
		if err := ctx.Err(); err != nil {
			return err
		}
		count, releaseProblems := s.importRelease(ctx, release)
		imported += count
		for _, problem := range releaseProblems {
			slog.Warn("GitHub release asset rejected", "tag", release.Tag, "error", problem)
			var retry transientError
			transient = transient || errors.As(problem, &retry)
			problems = append(problems, fmt.Errorf("%s: %w", release.Tag, problem))
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	// Publish the ETag and verification identity together with the final
	// outcome, only after imports finish. An interrupted check cannot mark
	// an unprocessed listing as verified, even if its context is canceled.
	// Permanent rejections keep the ETag; transient failures force a retry.
	var recorded *string
	if len(problems) > 0 {
		message := safeError(problems[0])
		if transient {
			trustPolicy = ""
		} else {
			message = safeError(fmt.Errorf("%s%w", rejectedPrefix, problems[0]))
		}
		recorded = &message
	}
	if _, err = s.db.Exec(ctx, `INSERT INTO update_provider_state(provider,etag,last_checked_at,rate_limit_reset_at,response,safe_error,trust_policy,updated_at)VALUES('github',$1,now(),$2,$3::jsonb,$4,NULLIF($5,''),now()) ON CONFLICT(provider) DO UPDATE SET etag=$1,last_checked_at=now(),rate_limit_reset_at=$2,response=$3::jsonb,safe_error=$4,trust_policy=NULLIF($5,''),updated_at=now()`, result.ETag, result.RateReset, string(encoded), recorded, trustPolicy); err != nil {
		return fmt.Errorf("store GitHub release response: %w", err)
	}
	if len(problems) > 0 && imported == 0 {
		return problems[0]
	}
	return nil
}

func (s *Service) Cache(ctx context.Context, releaseID uuid.UUID) error {
	var platform, family, assetURL, expectedHash, expectedCert string
	var expectedSize, code int64
	var raw []byte
	var signature string
	if err := s.db.QueryRow(ctx, `SELECT platform,player_family,apk_download_url,apk_size,apk_sha256,signing_certificate_sha256,version_code,manifest_bytes,manifest_signature FROM player_releases WHERE id=$1 AND verification_status<>'failed'`, releaseID).Scan(&platform, &family, &assetURL, &expectedSize, &expectedHash, &expectedCert, &code, &raw, &signature); err != nil {
		return errors.New("verified player release was not found")
	}
	if s.RequiresPostQuantum(code) {
		manifest, err := s.VerifyManifest(raw, []byte(signature))
		if err != nil || manifest.VersionCode != code || manifest.NormalizedPlatform() != platform || manifest.NormalizedFamily() != family ||
			manifest.ArtifactSize() != expectedSize || manifest.ArtifactHash() != expectedHash || !strings.EqualFold(manifest.SigningCertificateSHA256, expectedCert) {
			return errors.New("cached release metadata does not match a verified update manifest")
		}
	}
	response, err := s.provider.Open(ctx, assetURL)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != 200 || response.ContentLength > s.maxAPK {
		return errors.New("release artifact download was rejected")
	}
	suffix := artifactSuffix(family)
	part := filepath.Join(s.root, releaseID.String()+suffix+".part")
	final := filepath.Join(s.root, releaseID.String()+suffix)
	file, err := os.OpenFile(part, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o640)
	if err != nil {
		return err
	}
	hash := sha256.New()
	progress := &cacheProgressWriter{
		ctx:      ctx,
		db:       s.db,
		release:  releaseID,
		lastSave: time.Now(),
	}
	written, copyErr := io.Copy(io.MultiWriter(file, hash, progress), io.LimitReader(response.Body, s.maxAPK+1))
	progress.flush()
	syncErr := file.Sync()
	closeErr := file.Close()
	var pathErr *os.PathError
	if syncErr != nil || closeErr != nil || errors.As(copyErr, &pathErr) {
		_ = os.Remove(part)
		return errors.New("release artifact could not be saved; check server storage")
	}
	if copyErr != nil {
		_ = os.Remove(part)
		return errors.New("release artifact download interrupted; retry the download")
	}
	if written != expectedSize {
		_ = os.Remove(part)
		return fmt.Errorf("release artifact size verification failed: received %d of %d bytes", written, expectedSize)
	}
	if hex.EncodeToString(hash.Sum(nil)) != expectedHash {
		_ = os.Remove(part)
		return errors.New("release artifact SHA-256 verification failed")
	}
	if platform == PlatformAndroid {
		var expectedApplication string
		var expectedVersion int64
		var expectedMinSDK int
		_ = s.db.QueryRow(ctx, `SELECT application_id,version_code,minimum_sdk FROM player_releases WHERE id=$1`, releaseID).Scan(&expectedApplication, &expectedVersion, &expectedMinSDK)
		if err := verifyAPK(part, Manifest{ApplicationID: expectedApplication, VersionCode: expectedVersion, MinimumSDK: expectedMinSDK, SigningCertificateSHA256: expectedCert}); err != nil {
			_ = os.Remove(part)
			return err
		}
	}
	if err := os.Rename(part, final); err != nil {
		return err
	}
	_, err = s.db.Exec(ctx, `UPDATE player_releases SET cache_status='cached',cache_downloaded_bytes=$2,verification_status='verified',verification_error=NULL,updated_at=now() WHERE id=$1`, releaseID, written)
	return err
}

// cacheProgressWriter records coarse download progress so the dashboard can
// show movement without making the download depend on a database write for
// every network read.
type cacheProgressWriter struct {
	ctx        context.Context
	db         *pgxpool.Pool
	release    uuid.UUID
	downloaded int64
	lastSaved  int64
	lastSave   time.Time
}

func (w *cacheProgressWriter) Write(p []byte) (int, error) {
	w.downloaded += int64(len(p))
	if w.downloaded-w.lastSaved >= 256<<10 || time.Since(w.lastSave) >= 250*time.Millisecond {
		w.flush()
	}
	return len(p), nil
}

func (w *cacheProgressWriter) flush() {
	if w.downloaded == w.lastSaved {
		return
	}
	_, _ = w.db.Exec(w.ctx, `UPDATE player_releases SET cache_downloaded_bytes=$2,updated_at=now() WHERE id=$1 AND cache_status='downloading'`, w.release, w.downloaded)
	w.lastSaved = w.downloaded
	w.lastSave = time.Now()
}

func verifyAPK(path string, manifest Manifest) error {
	verification, err := apkverifier.Verify(path, nil)
	if err != nil {
		return errors.New("APK signing verification failed")
	}
	cert, _ := apkverifier.PickBestApkCert(verification.SignerCerts)
	if cert == nil || strings.ToLower(strings.ReplaceAll(cert.Sha256, ":", "")) != strings.ToLower(manifest.SigningCertificateSHA256) {
		return errors.New("APK signing certificate does not match the signed manifest")
	}
	application, version, minimumSDK, metadataErr := apkMetadata(path)
	if metadataErr != nil || application != manifest.ApplicationID || version != manifest.VersionCode || minimumSDK != manifest.MinimumSDK {
		return errors.New("APK package metadata does not match the signed manifest")
	}
	return nil
}

func apkMetadata(path string) (string, int64, int, error) {
	var output bytes.Buffer
	zipErr, _, manifestErr := apkparser.ParseApk(path, xml.NewEncoder(&output))
	if zipErr != nil || manifestErr != nil {
		return "", 0, 0, errors.New("APK manifest could not be parsed")
	}
	decoder := xml.NewDecoder(bytes.NewReader(output.Bytes()))
	var application string
	var version int64
	var minimumSDK int
	for {
		token, err := decoder.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return "", 0, 0, err
		}
		start, ok := token.(xml.StartElement)
		if !ok {
			continue
		}
		for _, attribute := range start.Attr {
			if start.Name.Local == "manifest" && attribute.Name.Local == "package" {
				application = attribute.Value
			}
			if start.Name.Local == "manifest" && attribute.Name.Local == "versionCode" {
				version, _ = strconv.ParseInt(attribute.Value, 10, 64)
			}
			if start.Name.Local == "uses-sdk" && attribute.Name.Local == "minSdkVersion" {
				minimumSDK, _ = strconv.Atoi(attribute.Value)
			}
		}
	}
	if application == "" || version <= 0 || minimumSDK <= 0 {
		return "", 0, 0, errors.New("APK manifest metadata is incomplete")
	}
	return application, version, minimumSDK, nil
}

// ArtifactPath resolves the cached, verified release artifact on disk, returning
// its path, byte size, SHA-256, and release family.
func (s *Service) ArtifactPath(ctx context.Context, releaseID uuid.UUID) (string, int64, string, string, error) {
	var size, code int64
	var hash, status, family string
	var raw []byte
	var signature string
	if err := s.db.QueryRow(ctx, `SELECT player_family,apk_size,apk_sha256,verification_status,version_code,manifest_bytes,manifest_signature FROM player_releases WHERE id=$1`, releaseID).Scan(&family, &size, &hash, &status, &code, &raw, &signature); err != nil || status != "verified" {
		return "", 0, "", "", errors.New("verified cached release was not found")
	}
	if s.RequiresPostQuantum(code) {
		manifest, err := s.VerifyManifest(raw, []byte(signature))
		if err != nil || manifest.VersionCode != code || manifest.NormalizedFamily() != family || manifest.ArtifactSize() != size || manifest.ArtifactHash() != hash {
			return "", 0, "", "", errors.New("cached release metadata does not match a verified update manifest")
		}
	}
	return filepath.Join(s.root, ArtifactFileName(releaseID, family)), size, hash, family, nil
}

// ErrReleaseInUse reports that an active deployment still needs the artifact.
var ErrReleaseInUse = errors.New("player release is in use")

// Purge frees a release's cached artifacts from disk. The release record itself
// is deleted only when no deployment references it; deployment history keeps a
// foreign key on the release, so a deployed release instead drops back to an
// uncached state that a later download can restore. The returned flag reports
// whether the record was removed.
func (s *Service) Purge(ctx context.Context, releaseID uuid.UUID) (bool, error) {
	s.uploadMu.Lock()
	defer s.uploadMu.Unlock()
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	// Lock the release before the reference check. A deployment that is being
	// created holds a share lock on it until that deployment commits, so the
	// check below sees the deployment and this purge keeps the artifact.
	if _, err := tx.Exec(ctx, `SELECT 1 FROM player_releases WHERE id=$1 FOR UPDATE`, releaseID); err != nil {
		return false, err
	}
	// Check again under the release lock, shared by creation and retry.
	var active bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM update_deployments WHERE release_id=$1 AND status IN ('pending','active','paused'))`, releaseID).Scan(&active); err != nil {
		return false, err
	}
	if active {
		return false, ErrReleaseInUse
	}
	var referenced bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM update_deployments WHERE release_id=$1)`, releaseID).Scan(&referenced); err != nil {
		return false, err
	}
	if referenced {
		// A cached artifact is what makes verification complete, so a release
		// that loses its file falls back to the manifest-only verification it
		// held before the download.
		if _, err := tx.Exec(ctx, `UPDATE player_releases SET cache_status='missing',verification_status=CASE WHEN verification_status='verified' THEN 'verified_manifest' ELSE verification_status END,verification_error=NULL,updated_at=now() WHERE id=$1`, releaseID); err != nil {
			return false, err
		}
	} else if _, err := tx.Exec(ctx, `DELETE FROM player_releases WHERE id=$1`, releaseID); err != nil {
		return false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return false, err
	}
	s.removeArtifacts(releaseID)
	return !referenced, nil
}

// Cleanup removes releases that nothing needs any more: older than the
// retention period, not used by a deployment, and superseded. The newest
// release of each player family, architecture, and channel is never removed
// for age alone. A coordinated release can carry a platform forward unchanged
// from an earlier release, so the newest build of a platform may be months
// older than the release that lists it.
func (s *Service) Cleanup(ctx context.Context, retentionDays int) {
	rows, err := s.db.Query(ctx, `DELETE FROM player_releases pr WHERE pr.updated_at<now()-make_interval(days=>$1) AND NOT EXISTS(SELECT 1 FROM update_deployments d WHERE d.release_id=pr.id) AND EXISTS(SELECT 1 FROM player_releases newer WHERE newer.player_family=pr.player_family AND newer.architecture=pr.architecture AND newer.channel=pr.channel AND newer.version_code>pr.version_code) RETURNING id`, retentionDays)
	if err != nil {
		return
	}
	purged := []uuid.UUID{}
	for rows.Next() {
		var id uuid.UUID
		if rows.Scan(&id) == nil {
			purged = append(purged, id)
		}
	}
	rows.Close()
	for _, id := range purged {
		s.removeArtifacts(id)
	}
}

// removeArtifacts deletes every cached and partial artifact a release can own.
// The platform is not consulted: the release row may already be gone, and the
// unused suffixes simply do not exist.
func (s *Service) removeArtifacts(releaseID uuid.UUID) {
	for _, suffix := range []string{".apk", ".apk.part", ".appimage", ".appimage.part", ".tar.zst", ".tar.zst.part", ".msix", ".msix.part"} {
		_ = os.Remove(filepath.Join(s.root, releaseID.String()+suffix))
	}
}

func safeError(err error) string {
	message := err.Error()
	if len(message) > 240 {
		message = message[:240]
	}
	return message
}

// InstallableRelease is the newest Linux build an unpaired machine can be
// provisioned with: verified, and already cached on this server so the install
// never depends on the signage network reaching GitHub.
type InstallableRelease struct {
	ID          uuid.UUID
	VersionName string
	VersionCode int64
	SizeBytes   int64
	SHA256      string
	Path        string
}

// LatestInstallableLinux returns the newest stable, verified, cached Linux
// release. Stable only: a provisioning run is not the place to hand a new
// signage box a beta. It reports an error when the operator has not cached one
// yet, which the installer surfaces as an instruction rather than a failure.
func (s *Service) LatestInstallableLinux(ctx context.Context) (InstallableRelease, error) {
	var release InstallableRelease
	err := s.db.QueryRow(ctx, `SELECT id,version_name,version_code,apk_size,apk_sha256 FROM player_releases
		WHERE player_family=$1 AND channel='stable' AND verification_status='verified' AND cache_status='cached'
		ORDER BY version_code DESC LIMIT 1`, FamilyElectronLinux).
		Scan(&release.ID, &release.VersionName, &release.VersionCode, &release.SizeBytes, &release.SHA256)
	if err != nil {
		return InstallableRelease{}, errors.New("no cached, verified Linux release is available")
	}
	release.Path = filepath.Join(s.root, release.ID.String()+artifactSuffix(FamilyElectronLinux))
	return release, nil
}

// SetupRelease describes a cached, verified stable release available for a
// local installation. The ID pins a download to the exact selected artifact.
type SetupRelease struct {
	ID           uuid.UUID `json:"id"`
	Family       string    `json:"playerFamily"`
	Architecture string    `json:"architecture"`
	VersionName  string    `json:"versionName"`
	SizeBytes    int64     `json:"sizeBytes"`
	SHA256       string    `json:"sha256"`
	Path         string    `json:"-"`
}

const setupReleaseFilter = `channel='stable' AND verification_status='verified' AND cache_status='cached'
    AND (player_family='android' OR (player_family = 'windows' AND architecture IN ('x86_64','aarch64')))`

func (s *Service) SetupReleases(ctx context.Context) ([]SetupRelease, error) {
	rows, err := s.db.Query(ctx, `SELECT id,player_family,architecture,version_name,apk_size,apk_sha256 FROM player_releases
        WHERE `+setupReleaseFilter+` ORDER BY player_family,architecture,version_code DESC,id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	releases := []SetupRelease{}
	seen := map[[2]string]bool{}
	for rows.Next() {
		var release SetupRelease
		if err := rows.Scan(&release.ID, &release.Family, &release.Architecture, &release.VersionName, &release.SizeBytes, &release.SHA256); err != nil {
			return nil, err
		}
		key := [2]string{release.Family, release.Architecture}
		if seen[key] {
			continue
		}
		release.Path = filepath.Join(s.root, release.ID.String()+artifactSuffix(release.Family))
		// A cache row without its artifact is not a usable installation.
		if info, err := os.Stat(release.Path); err == nil && info.Mode().IsRegular() && info.Size() == release.SizeBytes {
			releases = append(releases, release)
			seen[key] = true
		}
	}
	return releases, rows.Err()
}

func (s *Service) SetupRelease(ctx context.Context, id uuid.UUID) (SetupRelease, error) {
	var release SetupRelease
	err := s.db.QueryRow(ctx, `SELECT id,player_family,architecture,version_name,apk_size,apk_sha256 FROM player_releases
        WHERE id=$1 AND `+setupReleaseFilter, id).
		Scan(&release.ID, &release.Family, &release.Architecture, &release.VersionName, &release.SizeBytes, &release.SHA256)
	if err != nil {
		return SetupRelease{}, err
	}
	release.Path = filepath.Join(s.root, release.ID.String()+artifactSuffix(release.Family))
	return release, nil
}
