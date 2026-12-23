package pipeline

import (
	"github.com/tilecast/tilecast/apps/server/internal/extensions/services"
	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
)

// ServiceOperationReview is one registry operation Studio may name inside a
// service grant. It is display metadata only; invocation checks the
// registry token itself.
type ServiceOperationReview struct {
	Name        string `json:"name"`
	Title       string `json:"title"`
	Description string `json:"description"`
	Mutating    bool   `json:"mutating"`
	// Contexts are studio, background, and system: where the operation may
	// run. Background and system calls run without a signed-in person.
	Contexts []string `json:"contexts"`
}

// ServiceGrantReview is one requested Tilecast service with resolved
// registry metadata. Studio renders this detail instead of decoding the
// raw capability token.
type ServiceGrantReview struct {
	ID          string                   `json:"id"`
	Version     int                      `json:"version"`
	Name        string                   `json:"name"`
	Description string                   `json:"description"`
	Category    string                   `json:"category"`
	Contexts    []string                 `json:"contexts"`
	Operations  []ServiceOperationReview `json:"operations"`
}

// CapabilityReview mirrors the manifest's bounded capability requests
// for installation review: every grant the package asks for, shown
// before anything is installed. The update check reuses the review, so
// capability changes surface on updates the same way.
type CapabilityReview struct {
	Network *struct {
		Hosts []string `json:"hosts"`
	} `json:"network,omitempty"`
	Background *struct {
		Jobs []struct {
			ID              string `json:"id"`
			IntervalMinutes int    `json:"intervalMinutes"`
		} `json:"jobs"`
	} `json:"background,omitempty"`
	Realtime *packagemanifest.RealtimeCapability `json:"realtime,omitempty"`
	Storage  bool                                `json:"storage,omitempty"`
	StudioUI *struct {
		Entry string `json:"entry"`
	} `json:"studioUI,omitempty"`
	Services []ServiceGrantReview `json:"services,omitempty"`
	// Connections are the hosts a version 5 package may reach through
	// http.fetch@1, with the host-injected secrets of its settings.
	Connections []ConnectionReview `json:"connections,omitempty"`
}

// ConnectionReview is one connection declaration with its effective
// bounds.
type ConnectionReview struct {
	ID               string   `json:"id"`
	Title            string   `json:"title"`
	Description      string   `json:"description,omitempty"`
	Hosts            []string `json:"hosts"`
	Methods          []string `json:"methods"`
	MaxResponseBytes int      `json:"maxResponseBytes"`
	TimeoutSeconds   int      `json:"timeoutSeconds"`
}

// ReviewCapabilities resolves what a package manifest requests into what a
// person reviews. It answers nil for a package that requests nothing.
func ReviewCapabilities(manifest packagemanifest.Manifest) (*CapabilityReview, error) {
	caps := manifest.Capabilities
	if caps == nil {
		return nil, nil
	}
	review := &CapabilityReview{}
	if caps.Network != nil {
		review.Network = &struct {
			Hosts []string `json:"hosts"`
		}{Hosts: append([]string{}, caps.Network.Hosts...)}
	}
	if caps.Background != nil {
		background := &struct {
			Jobs []struct {
				ID              string `json:"id"`
				IntervalMinutes int    `json:"intervalMinutes"`
			} `json:"jobs"`
		}{}
		for _, job := range caps.Background.Jobs {
			background.Jobs = append(background.Jobs, struct {
				ID              string `json:"id"`
				IntervalMinutes int    `json:"intervalMinutes"`
			}{ID: job.ID, IntervalMinutes: job.IntervalMinutes})
		}
		review.Background = background
	}
	if caps.Storage != nil && *caps.Storage {
		review.Storage = true
	}
	if caps.Realtime != nil {
		review.Realtime = &packagemanifest.RealtimeCapability{Jobs: append([]packagemanifest.RealtimeJob{}, caps.Realtime.Jobs...)}
	}
	if caps.StudioUI != nil {
		review.StudioUI = &struct {
			Entry string `json:"entry"`
		}{Entry: caps.StudioUI.Entry}
	}
	for _, connection := range caps.Connections {
		review.Connections = append(review.Connections, ConnectionReview{
			ID: connection.ID, Title: connection.Title, Description: connection.Description,
			Hosts: append([]string{}, connection.Hosts...), Methods: append([]string{}, connection.Methods...),
			MaxResponseBytes: connection.ResponseLimit(), TimeoutSeconds: connection.Timeout(),
		})
	}
	if len(caps.Services) > 0 {
		details, err := services.Details(caps.Services)
		if err != nil {
			return nil, err
		}
		for _, detail := range details {
			grant := ServiceGrantReview{
				ID:          detail.ID,
				Version:     detail.Version,
				Name:        detail.Name,
				Description: detail.Description,
				Category:    detail.Category,
				Contexts:    detail.Contexts,
				Operations:  make([]ServiceOperationReview, 0, len(detail.Operations)),
			}
			for _, operation := range detail.Operations {
				grant.Operations = append(grant.Operations, ServiceOperationReview{
					Name:        operation.Name,
					Title:       operation.Title,
					Description: operation.Description,
					Mutating:    operation.Mutating,
					Contexts:    operation.Contexts,
				})
			}
			review.Services = append(review.Services, grant)
		}
	}
	return review, nil
}
