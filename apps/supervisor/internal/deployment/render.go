package deployment

import (
	"context"
	_ "embed"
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
	return document, nil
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
	environment := types.Mapping{
		"TILECAST_PROJECT":        desired.ProjectName,
		"TILECAST_SERVER_IMAGE":   desired.Images.Server,
		"TILECAST_POSTGRES_IMAGE": desired.Images.Postgres,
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
	}
	project.Services[ServiceServer] = server
	if desired.Platform != "" {
		postgres := project.Services[ServicePostgres]
		postgres.Platform = desired.Platform
		project.Services[ServicePostgres] = postgres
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
}
