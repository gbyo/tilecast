package deployment

import (
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"time"

	"github.com/compose-spec/compose-go/v2/loader"
	"github.com/compose-spec/compose-go/v2/types"
	"github.com/docker/compose/v5/pkg/api"

	"github.com/tilecast/tilecast/apps/supervisor/internal/setupcode"
)

//go:embed managed-compose.yml
var managedTemplate []byte

// TemplateName is the file name that Compose reports for the template.
const TemplateName = "tilecast-managed.yml"

// Secrets is the secret content that Render places in the project. Each
// value comes from the protected secret store and lives only in memory.
type Secrets struct {
	PostgresPassword       string
	PresentationNetworkKey string
	// SetupCode is the setup code document: a hash and an expiry.
	SetupCode []byte
	// ServerCredential is the token of the Server on the Server socket.
	ServerCredential string
	// SMTPPassword is the mail relay password. It is set exactly when the
	// desired email settings say a password is in use.
	SMTPPassword string
	// TunnelToken is the Cloudflare Tunnel connector token. It is set
	// exactly when the network settings use Cloudflare Tunnel.
	TunnelToken string
}

func (s Secrets) validate() (setupcode.Document, error) {
	if len(s.PostgresPassword) < 32 {
		return setupcode.Document{}, errors.New("postgres password is missing or too short")
	}
	if len(s.PresentationNetworkKey) != 64 {
		return setupcode.Document{}, errors.New("presentation network key must be 64 hexadecimal characters")
	}
	document, err := setupcode.Parse(s.SetupCode)
	if err != nil {
		return setupcode.Document{}, err
	}
	if len(s.ServerCredential) != 64 {
		return setupcode.Document{}, errors.New("server credential must be 64 hexadecimal characters")
	}
	return document, nil
}

// ServerSocketTarget is where the Server sees the Supervisor socket
// directory.
const ServerSocketTarget = "/run/tilecast-supervisor"

// ServerSecretsLabel changes when the Server credential, mail password,
// or Presentation Network key changes. Compose does not compare secret content, so this label
// makes it recreate the Server with the new files. The value is a
// truncated hash that includes the 256-bit credential, so it reveals
// nothing about either secret.
const ServerSecretsLabel = "org.tilecast.server-secrets"

func serverSecretsFingerprint(secrets Secrets) string {
	sum := sha256.Sum256([]byte("tilecast-server-secrets-v2\x00" + secrets.ServerCredential + "\x00" + secrets.PresentationNetworkKey + "\x00" + secrets.SMTPPassword))
	return hex.EncodeToString(sum[:8])
}

// SetupCodeLabel records when the current setup code was issued. Compose
// does not compare secret content, so a new code changes this label and
// the Server container is recreated with the new secret file.
const SetupCodeLabel = "org.tilecast.setup-code-issued"

// Render produces the Compose project for a desired state. The working
// directory is used only for relative paths that Compose resolves; the
// template has none that reach the host file system.
func Render(ctx context.Context, desired DesiredState, secrets Secrets, policy Policy, workingDir string) (*types.Project, error) {
	return render(ctx, desired, &secrets, policy, workingDir)
}

// RenderLifecycle renders the same restricted project without loading secret
// values. Only stop and restart operations may use this model; Compose Start
// injects secrets again even when the containers already exist.
func RenderLifecycle(ctx context.Context, desired DesiredState, policy Policy, workingDir string) (*types.Project, error) {
	return render(ctx, desired, nil, policy, workingDir)
}

func render(ctx context.Context, desired DesiredState, secrets *Secrets, policy Policy, workingDir string) (*types.Project, error) {
	if err := policy.ValidateDesired(desired); err != nil {
		return nil, err
	}
	var setupCode setupcode.Document
	if secrets != nil {
		var err error
		setupCode, err = secrets.validate()
		if err != nil {
			return nil, fmt.Errorf("%w: %v", ErrInvalid, err)
		}
	}
	// The optional services need a well-formed image while the template
	// loads. A service that the network settings do not use is removed
	// from the project before the policy check.
	proxyImage, tunnelImage := desired.Images.Proxy, desired.Images.Tunnel
	if proxyImage == "" {
		proxyImage = desired.Images.Postgres
	}
	if tunnelImage == "" {
		tunnelImage = desired.Images.Postgres
	}
	environment := types.Mapping{
		"TILECAST_PROJECT":        desired.ProjectName,
		"TILECAST_SERVER_IMAGE":   desired.Images.Server,
		"TILECAST_POSTGRES_IMAGE": desired.Images.Postgres,
		"TILECAST_PROXY_IMAGE":    proxyImage,
		"TILECAST_TUNNEL_IMAGE":   tunnelImage,
		"TILECAST_PUBLIC_URL":     desired.PublicURL,
		"TILECAST_COOKIE_SECURE":  strconv.FormatBool(desired.CookieSecure()),
	}
	details := types.ConfigDetails{
		WorkingDir:  workingDir,
		ConfigFiles: []types.ConfigFile{{Filename: TemplateName, Content: managedTemplate}},
		Environment: environment,
	}
	project, err := loader.LoadWithContext(ctx, details, func(options *loader.Options) {
		options.SetProjectName(desired.ProjectName, true)
		// The template is a single trusted document. Nothing may pull in a
		// second file, a remote resource, or an extended service.
		options.SkipInclude = true
		options.SkipExtends = true
		options.ResourceLoaders = nil
		options.Profiles = nil
	})
	if err != nil {
		return nil, fmt.Errorf("load managed template: %w", err)
	}

	server, ok := project.Services[ServiceServer]
	if !ok {
		return nil, errors.New("managed template has no server service")
	}
	server.Ports = nil
	for _, binding := range desired.Bindings {
		server.Ports = append(server.Ports, types.ServicePortConfig{
			Mode:      "ingress",
			HostIP:    binding.Address,
			Target:    ServerPort,
			Published: strconv.Itoa(binding.Port),
			Protocol:  "tcp",
		})
	}
	if desired.Platform != "" {
		server.Platform = desired.Platform
	}
	if secrets != nil {
		server.Labels = server.Labels.Add(SetupCodeLabel, setupCode.IssuedAt.UTC().Format(time.RFC3339Nano))
		server.Labels = server.Labels.Add(ServerSecretsLabel, serverSecretsFingerprint(*secrets))
	}
	if policy.ServerSocketDir != "" {
		// The one bind mount of the project: the fixed Server socket
		// directory, read-only. Its path comes from the Supervisor build
		// and options, never from the desired state or a request.
		server.Volumes = append(server.Volumes, types.ServiceVolumeConfig{
			Type:     types.VolumeTypeBind,
			Source:   policy.ServerSocketDir,
			Target:   ServerSocketTarget,
			ReadOnly: true,
			Bind:     &types.ServiceVolumeBind{CreateHostPath: true},
		})
	}
	if desired.Maintenance != "" {
		value := desired.Maintenance
		server.Environment["TILECAST_MAINTENANCE_MODE"] = &value
	}
	// Carried settings are typed values added after loading, so no value
	// is ever interpolated.
	for name, value := range desired.Settings {
		server.Environment[name] = &value
	}
	if err := applyEmail(&server, project, desired.Email, secrets); err != nil {
		return nil, err
	}
	project.Services[ServiceServer] = server
	if err := applyNetwork(project, desired, secrets, policy); err != nil {
		return nil, err
	}
	if desired.Platform != "" {
		for name, service := range project.Services {
			if name != ServiceServer {
				service.Platform = desired.Platform
				project.Services[name] = service
			}
		}
	}

	// Compose copies environment-sourced secrets into the container and
	// applies the uid, gid, and mode of the reference. Compose 5.8 also
	// bind-mounts content-sourced secrets, so content is not used.
	project.Environment = types.Mapping{}
	if secrets != nil {
		databaseURL := (&url.URL{
			Scheme:   "postgres",
			User:     url.UserPassword("tilecast", secrets.PostgresPassword),
			Host:     "postgres:5432",
			Path:     "/tilecast",
			RawQuery: "sslmode=disable",
		}).String()
		project.Environment = types.Mapping{
			secretVariables["postgres_password"]:        secrets.PostgresPassword,
			secretVariables["database_url"]:             databaseURL,
			secretVariables["presentation_network_key"]: secrets.PresentationNetworkKey,
			secretVariables["setup_code"]:               string(secrets.SetupCode),
			secretVariables["supervisor_token"]:         secrets.ServerCredential,
		}
		if desired.Email != nil && desired.Email.PasswordSet {
			project.Environment[secretVariables["smtp_password"]] = secrets.SMTPPassword
		}
		if usesTunnel(desired) {
			project.Environment[secretVariables["tunnel_token"]] = secrets.TunnelToken
		}
	}

	// The Compose SDK loader labels every service with its project and
	// service. Compose finds its own containers by these labels.
	for name, service := range project.Services {
		service.CustomLabels = map[string]string{
			api.ProjectLabel:     project.Name,
			api.ServiceLabel:     name,
			api.VersionLabel:     api.ComposeVersion,
			api.WorkingDirLabel:  project.WorkingDir,
			api.ConfigFilesLabel: TemplateName,
			api.OneoffLabel:      "False",
		}
		project.Services[name] = service
	}

	if err := checkProject(project, desired, policy, secrets != nil); err != nil {
		return nil, err
	}
	if secrets == nil {
		// Compose 5.8 injects environment-sourced secrets even on Start.
		// Existing containers retain the files copied during Apply. Do not
		// ask Compose to inject them again on a lifecycle-only operation.
		for name, service := range project.Services {
			service.Secrets = nil
			project.Services[name] = service
		}
		project.Secrets = nil
	}
	return project, nil
}

// secretVariables names the in-memory variable of each secret.
var secretVariables = map[string]string{
	"postgres_password":        "TILECAST_SECRET_POSTGRES_PASSWORD",
	"database_url":             "TILECAST_SECRET_DATABASE_URL",
	"presentation_network_key": "TILECAST_SECRET_PRESENTATION_NETWORK_KEY",
	"setup_code":               "TILECAST_SECRET_SETUP_CODE",
	"supervisor_token":         "TILECAST_SECRET_SUPERVISOR_TOKEN",
	"smtp_password":            "TILECAST_SECRET_SMTP_PASSWORD",
	"tunnel_token":             "TILECAST_SECRET_TUNNEL_TOKEN",
}

// applyEmail sets the mail relay variables of the Server as typed values,
// never through interpolation, and keeps the mail password secret only
// when one is in use.
func applyEmail(server *types.ServiceConfig, project *types.Project, email *EmailSettings, secrets *Secrets) error {
	usePassword := email != nil && email.PasswordSet
	if usePassword && secrets != nil && secrets.SMTPPassword == "" {
		return fmt.Errorf("%w: the mail password secret is missing", ErrInvalid)
	}
	if !usePassword {
		delete(project.Secrets, "smtp_password")
		kept := server.Secrets[:0]
		for _, secret := range server.Secrets {
			if secret.Source != "smtp_password" {
				kept = append(kept, secret)
			}
		}
		server.Secrets = kept
	}
	if email == nil {
		return nil
	}
	set := func(key, value string) { server.Environment[key] = &value }
	set("TILECAST_SMTP_HOST", email.Host)
	set("TILECAST_SMTP_PORT", strconv.Itoa(email.Port))
	set("TILECAST_SMTP_TLS", email.TLS)
	set("TILECAST_SMTP_ALLOW_INSECURE", strconv.FormatBool(email.AllowInsecure))
	set("TILECAST_SMTP_ALLOW_PLAINTEXT_AUTH", strconv.FormatBool(email.AllowPlaintextAuth))
	if email.Username != "" {
		set("TILECAST_SMTP_USERNAME", email.Username)
	}
	if usePassword {
		set("TILECAST_SMTP_PASSWORD_FILE", "/run/secrets/smtp_password")
	}
	return nil
}
