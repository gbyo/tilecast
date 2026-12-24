package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// The Planning Center client. Every request goes through http.fetch@1 on the
// list's oauth2 connection: the host adds the bearer token, and this code
// never sees it. It only reads.

// The API versions every request names, checked against Planning Center's API
// reference on 2026-12-23. A new version is a deliberate change with its own
// tests.
const (
	CalendarVersion = "2022-07-07"
	ServicesVersion = "2018-11-01"
)

// Read bounds. The API returns at most 100 resources a page. Lists are in
// start order, so a read that stops at the bound leaves out the latest ones.
const (
	perPage         = 100
	maxPages        = 5
	maxServiceTypes = 20
)

// apiError is an answer other than 200.
type apiError struct{ Status int }

func (e *apiError) Error() string { return fmt.Sprintf("planning center: status %d", e.Status) }

type fetcher interface {
	Fetch(ctx context.Context, request plugin.HTTPRequest) (plugin.HTTPResponse, error)
}

// reference names another resource of a JSON:API document.
type reference struct {
	Type string `json:"type"`
	ID   string `json:"id"`
}

// references is a relationship: one resource, several, or null.
type references []reference

func (r *references) UnmarshalJSON(raw []byte) error {
	var relationship struct {
		Data json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(raw, &relationship); err != nil {
		return err
	}
	data := strings.TrimSpace(string(relationship.Data))
	switch {
	case data == "" || data == "null":
		return nil
	case data[0] == '[':
		return json.Unmarshal(relationship.Data, (*[]reference)(r))
	}
	var one reference
	if err := json.Unmarshal(relationship.Data, &one); err != nil {
		return err
	}
	*r = references{one}
	return nil
}

type resource struct {
	reference
	Attributes struct {
		// EventInstance.
		Name            string `json:"name"`
		StartsAt        string `json:"starts_at"`
		EndsAt          string `json:"ends_at"`
		PublishedStarts string `json:"published_starts_at"`
		PublishedEnds   string `json:"published_ends_at"`
		AllDay          bool   `json:"all_day_event"`
		Location        string `json:"location"`
		ChurchCenterURL string `json:"church_center_url"`
		// Event.
		Summary        string `json:"summary"`
		ApprovalStatus string `json:"approval_status"`
		ChurchCenter   bool   `json:"visible_in_church_center"`
		// Plan and PlanTime.
		Title       string `json:"title"`
		SeriesTitle string `json:"series_title"`
		TimeType    string `json:"time_type"`
		// ServiceType.
		ArchivedAt string `json:"archived_at"`
		DeletedAt  string `json:"deleted_at"`
	} `json:"attributes"`
	Relationships map[string]references `json:"relationships"`
}

type page struct {
	Data     []resource `json:"data"`
	Included []resource `json:"included"`
	Meta     struct {
		Next *struct {
			Offset int `json:"offset"`
		} `json:"next"`
	} `json:"meta"`
}

// document is a whole list, with the included resources by reference.
type document struct {
	Data     []resource
	Included map[reference]resource
}

// read reads a list page by page.
func read(ctx context.Context, client fetcher, connection uuid.UUID, path, version string, query url.Values) (document, error) {
	result := document{Included: map[reference]resource{}}
	query.Set("per_page", strconv.Itoa(perPage))
	for range maxPages {
		response, err := client.Fetch(ctx, plugin.HTTPRequest{Connection: connection, Method: http.MethodGet, URL: path + "?" + query.Encode(),
			Headers: []plugin.HTTPHeader{{Name: "X-PCO-API-Version", Value: version}, {Name: "User-Agent", Value: "Tilecast (https://tilecast.org)"},
				{Name: "Accept", Value: "application/json"}}})
		if err != nil {
			return document{}, err
		}
		if response.Status != http.StatusOK {
			return document{}, &apiError{Status: response.Status}
		}
		var body page
		if err := json.Unmarshal(response.Body, &body); err != nil {
			return document{}, fmt.Errorf("planning center: decode %s: %w", path, err)
		}
		result.Data = append(result.Data, body.Data...)
		for _, item := range body.Included {
			result.Included[item.reference] = item
		}
		if body.Meta.Next == nil || body.Meta.Next.Offset <= 0 {
			break
		}
		query.Set("offset", strconv.Itoa(body.Meta.Next.Offset))
	}
	return result, nil
}

// span is a start and an end. An end that is missing or early becomes the
// start, so the event still has its place.
func span(starts, ends string) (time.Time, time.Time, bool) {
	start, err := time.Parse(time.RFC3339, starts)
	if err != nil {
		return time.Time{}, time.Time{}, false
	}
	end, err := time.Parse(time.RFC3339, ends)
	if err != nil || end.Before(start) {
		end = start
	}
	return start, end, true
}
